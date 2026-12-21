"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { recordActionResult } from "@/lib/activity-log";
import { busyDatabaseMessage, failFastOnLocks } from "@/lib/db-locks";
import {
  applyVariantPriceChange,
  applyVariantPriceChangesBulk,
  initialPriceRows,
  recordInitialPrices,
} from "@/lib/price-changes";
import {
  categoryNameFromArticleCode,
  displayNameFromCode,
} from "@/lib/parsers/article-meta";
import { prisma } from "@/lib/prisma";
import { authorize } from "@/lib/rbac";
import { normalizeVariantAttr } from "@/lib/validations/products";
import {
  importPricesSchema,
  type ImportPricesInput,
} from "@/lib/validations/import-prices";

export type ImportPricesResult = {
  success: boolean;
  error?: string;
  updated?: number;
  created?: number;
  skipped?: string[];
};

type CodeMatch = {
  product: { id: string; code: string | null; name: string };
  variantIds: string[];
  /** Matched on the product code (not a variant SKU). */
  byProductCode: boolean;
};

/**
 * Resolves price-sheet codes in two queries, case-insensitively. A product
 * code wins (all its active variants); otherwise a variant SKU. Returns a map
 * keyed by the lower-cased, trimmed code.
 */
async function findMatchesByCodes(codes: string[]) {
  const keys = Array.from(
    new Set(codes.map((code) => code.trim().toLowerCase()).filter(Boolean)),
  );
  const result = new Map<string, CodeMatch>();
  if (keys.length === 0) return result;

  const products = await prisma.product.findMany({
    where: { isActive: true, code: { in: keys, mode: "insensitive" } },
    select: {
      id: true,
      code: true,
      name: true,
      variants: { where: { isActive: true }, select: { id: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  for (const { variants, ...product } of products) {
    const key = product.code?.toLowerCase();
    if (key && !result.has(key)) {
      result.set(key, {
        product,
        variantIds: variants.map((v) => v.id),
        byProductCode: true,
      });
    }
  }

  const remaining = keys.filter((key) => !result.has(key));
  if (remaining.length === 0) return result;

  const bySku = await prisma.productVariant.findMany({
    where: { isActive: true, sku: { in: remaining, mode: "insensitive" } },
    select: {
      id: true,
      sku: true,
      product: { select: { id: true, code: true, name: true } },
    },
  });
  for (const variant of bySku) {
    const key = variant.sku.toLowerCase();
    const match = result.get(key);
    if (match) match.variantIds.push(variant.id);
    else {
      result.set(key, {
        product: variant.product,
        variantIds: [variant.id],
        byProductCode: false,
      });
    }
  }
  return result;
}

/** Category ids by name for new products, creating missing ones in one go. */
async function categoryIdsFor(tx: Prisma.TransactionClient, names: string[]) {
  const wanted = Array.from(new Set(names));
  const ids = new Map<string, string>();
  if (wanted.length === 0) return ids;

  const existing = await tx.productCategory.findMany({
    where: { name: { in: wanted }, isActive: true },
    select: { id: true, name: true },
  });
  for (const c of existing) ids.set(c.name, c.id);

  const missing = wanted.filter((name) => !ids.has(name));
  if (missing.length > 0) {
    const created = await tx.productCategory.createManyAndReturn({
      data: missing.map((name) => ({ name, isActive: true })),
      select: { id: true, name: true },
    });
    for (const c of created) ids.set(c.name, c.id);
  }
  return ids;
}

/**
 * Bulk-update buying / selling prices from a shop price sheet (e.g. fiker waga.xlsx).
 * When createMissing is true, unknown codes become products (one default variant).
 * Admin only.
 */
export async function importProductPrices(
  input: ImportPricesInput,
): Promise<ImportPricesResult> {
  const auth = await authorize("pricing.manage");
  if (!auth.ok) {
    return recordActionResult(
      { success: false, error: "Only HQ can change prices." },
      { action: "IMPORT", entityType: "Variant", title: "Price import" },
    );
  }
  const session = auth.session;

  const parsed = importPricesSchema.safeParse(input);
  if (!parsed.success) {
    return recordActionResult(
      { success: false, error: parsed.error.issues[0]?.message },
      { action: "IMPORT", entityType: "Variant", title: "Price import" },
    );
  }

  const skipped: string[] = [];
  let updated = 0;
  let created = 0;
  const createMissing = parsed.data.createMissing === true;

  try {
    // Look every code up before the transaction, in two queries.
    const matches = await findMatchesByCodes(
      parsed.data.lines.map((line) => line.code),
    );

    // The transaction runs a fixed number of statements for existing
    // products, whatever the sheet size; one round trip per line would run
    // past the time limit on a remote database.
    await prisma.$transaction(
      async (tx) => {
        await failFastOnLocks(tx);
        const priceChanges: Parameters<
          typeof applyVariantPriceChangesBulk
        >[1]["changes"] = [];
        const renames = new Map<string, string>();
        type PriceLine = { sellingPrice: number | null; buyingPrice: number | null };
        const newProducts = new Map<
          string,
          { code: string; name: string; buy: number; sell: number; later: PriceLine[] }
        >();

        for (const line of parsed.data.lines) {
          if (line.buyingPrice == null && line.sellingPrice == null) {
            skipped.push(line.code);
            continue;
          }

          const key = line.code.trim().toLowerCase();
          const match = matches.get(key);

          if (match && match.variantIds.length === 0) {
            // A product with no active variant gets one (rare, so one at a time).
            const matchedProduct = match.product;
            const buy = line.buyingPrice ?? 0;
            const sell = line.sellingPrice ?? buy;
            const size = normalizeVariantAttr(null);
            const color = normalizeVariantAttr(null);
            const skuBase = (matchedProduct.code ?? line.code).trim().toUpperCase();
            let sku = skuBase;
            const skuTaken = await tx.productVariant.findUnique({
              where: { sku },
            });
            if (skuTaken) sku = `${skuBase}-${Date.now().toString(36)}`;

            const createdVariant = await tx.productVariant.create({
              data: {
                productId: matchedProduct.id,
                size,
                color,
                sku,
                buyingPrice: new Prisma.Decimal(buy),
                sellingPrice: new Prisma.Decimal(sell),
                totalCostCached: new Prisma.Decimal(buy),
                isActive: true,
              },
            });
            await recordInitialPrices(tx, {
              variantId: createdVariant.id,
              sellingPrice: sell,
              buyingPrice: buy,
              changedById: session.user.id,
              source: "bulk_import",
            });
            // Later lines with this code change the new variant's price.
            match.variantIds = [createdVariant.id];
            created += 1;
            updated += 1;
            continue;
          }

          if (match) {
            for (const variantId of match.variantIds) {
              priceChanges.push({
                variantId,
                sellingPrice: line.sellingPrice ?? null,
                buyingPrice: line.buyingPrice ?? null,
                setCostCache: true,
              });
              updated += 1;
            }
            const name = line.name?.trim();
            const { product } = match;
            if (
              name &&
              match.byProductCode &&
              !renames.has(product.id) &&
              (!product.name || product.name === product.code)
            ) {
              renames.set(product.id, name);
            }
            continue;
          }

          if (!createMissing) {
            skipped.push(line.code);
            continue;
          }

          const planned = newProducts.get(key);
          if (planned) {
            // Same new code again: a price change on the product just created.
            planned.later.push({
              sellingPrice: line.sellingPrice ?? null,
              buyingPrice: line.buyingPrice ?? null,
            });
            updated += 1;
            continue;
          }
          const code = line.code.trim();
          const buy = line.buyingPrice ?? 0;
          newProducts.set(key, {
            code,
            name: displayNameFromCode(code, line.name),
            buy,
            sell: line.sellingPrice ?? buy,
            later: [],
          });
          created += 1;
          updated += 1;
        }

        if (updated === 0 && created === 0) {
          throw new Error(
            skipped.length
              ? `No matching products for: ${skipped.slice(0, 8).join(", ")}. Enable “Create missing products”.`
              : "Nothing to update.",
          );
        }

        if (newProducts.size > 0) {
          const list = Array.from(newProducts.values());
          const categoryIds = await categoryIdsFor(
            tx,
            list.map((p) => categoryNameFromArticleCode(p.code)),
          );
          const agg = await tx.product.aggregate({ _max: { productNo: true } });
          let productNo = agg._max.productNo ?? 0;
          const size = normalizeVariantAttr(null);
          const color = normalizeVariantAttr(null);

          const products = await tx.product.createManyAndReturn({
            data: list.map((p) => ({
              productNo: ++productNo,
              name: p.name,
              code: p.code.toUpperCase(),
              categoryId: categoryIds.get(categoryNameFromArticleCode(p.code))!,
              isActive: true,
            })),
            select: { id: true, code: true },
          });
          const productIdByCode = new Map(products.map((p) => [p.code!, p.id]));

          const variants = await tx.productVariant.createManyAndReturn({
            data: list.map((p) => {
              const sku = p.code.toUpperCase();
              return {
                productId: productIdByCode.get(sku)!,
                size,
                color,
                sku,
                buyingPrice: new Prisma.Decimal(p.buy),
                sellingPrice: new Prisma.Decimal(p.sell),
                totalCostCached: new Prisma.Decimal(p.buy),
                isActive: true,
              };
            }),
            select: { id: true, sku: true },
          });
          const variantIdBySku = new Map(variants.map((v) => [v.sku, v.id]));

          const openingPrices = list.flatMap((p) =>
            initialPriceRows({
              variantId: variantIdBySku.get(p.code.toUpperCase())!,
              sellingPrice: p.sell,
              buyingPrice: p.buy,
              changedById: session.user.id,
              source: "bulk_import",
            }),
          );
          if (openingPrices.length > 0) {
            await tx.priceHistory.createMany({ data: openingPrices });
          }

          for (const p of list) {
            for (const later of p.later) {
              priceChanges.push({
                variantId: variantIdBySku.get(p.code.toUpperCase())!,
                ...later,
                setCostCache: true,
              });
            }
          }
        }

        await applyVariantPriceChangesBulk(tx, {
          changes: priceChanges,
          changedById: session.user.id,
          source: "bulk_import",
        });

        if (renames.size > 0) {
          const values = Array.from(
            renames,
            ([id, name]) => Prisma.sql`(${id}, ${name})`,
          );
          await tx.$executeRaw`
            UPDATE "Product" AS p
            SET "name" = c.name, "updatedAt" = NOW()
            FROM (VALUES ${Prisma.join(values)}) AS c(id, name)
            WHERE p."id" = c.id
          `;
        }
      },
      { maxWait: 10_000, timeout: 120_000 },
    );

    revalidatePath("/products");
    revalidatePath("/shops/import");
    revalidatePath("/shops/stock");
    revalidatePath("/central");

    return recordActionResult(
      { success: true, updated, created, skipped },
      {
        action: "IMPORT",
        entityType: "Variant",
        title: `Catalog/prices · ${updated} update(s)`,
        successMessage: `${created ? `Created ${created} product(s) · ` : ""}Updated ${updated} price row(s)${
          skipped.length ? ` · skipped ${skipped.length}` : ""
        }`,
        href: "/products",
        userId: session.user.id,
        metadata: { updated, created, skipped },
      },
    );
  } catch (error) {
    return recordActionResult(
      {
        success: false,
        error:
          busyDatabaseMessage(error) ??
          (error instanceof Error
            ? error.message
            : "Price import failed. No changes were saved."),
        skipped,
      },
      {
        action: "IMPORT",
        entityType: "Variant",
        title: "Price import",
        userId: session.user.id,
      },
    );
  }
}

/**
 * Quick HQ selling-price change. Applies to every shop immediately.
 */
export async function updateVariantSellPrice(input: {
  variantId: string;
  sellingPrice: number;
}): Promise<{ success: boolean; error?: string }> {
  const auth = await authorize("pricing.manage");
  if (!auth.ok) return { success: false, error: "Only HQ can change prices." };
  const session = auth.session;

  const price = Number(input.sellingPrice);
  if (!Number.isFinite(price) || price < 0) {
    return { success: false, error: "Enter a valid selling price." };
  }

  try {
    await prisma.$transaction(async (tx) => {
      const variant = await tx.productVariant.findUnique({
        where: { id: input.variantId },
      });
      if (!variant || !variant.isActive) {
        throw new Error("Variant not found.");
      }
      await applyVariantPriceChange(tx, {
        variantId: variant.id,
        sellingPrice: price,
        changedById: session.user.id,
        source: "manual",
      });
    });

    revalidatePath("/products");
    revalidatePath("/shops/stock");
    revalidatePath("/sales");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Could not update price.",
    };
  }
}

/**
 * Admin-only quick buy price change.
 */
export async function updateVariantBuyPrice(input: {
  variantId: string;
  buyingPrice: number;
}): Promise<{ success: boolean; error?: string }> {
  const auth = await authorize("pricing.manage");
  if (!auth.ok) return { success: false, error: "Only HQ can change prices." };
  const session = auth.session;

  const price = Number(input.buyingPrice);
  if (!Number.isFinite(price) || price < 0) {
    return { success: false, error: "Enter a valid buying price." };
  }

  try {
    await prisma.$transaction((tx) =>
      applyVariantPriceChange(tx, {
        variantId: input.variantId,
        buyingPrice: price,
        changedById: session.user.id,
        source: "manual",
        extraData: { totalCostCached: new Prisma.Decimal(price) },
      }),
    );
    revalidatePath("/products");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Could not update buy price.",
    };
  }
}
