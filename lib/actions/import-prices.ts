"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { recordActionResult } from "@/lib/activity-log";
import { applyVariantPriceChange, recordInitialPrices } from "@/lib/price-changes";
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

async function ensureCategoryId(
  tx: Prisma.TransactionClient,
  code: string,
  cache: Map<string, string>,
) {
  const catName = categoryNameFromArticleCode(code);
  const cached = cache.get(catName);
  if (cached) return cached;

  const existing = await tx.productCategory.findFirst({
    where: { name: catName, isActive: true },
  });
  if (existing) {
    cache.set(catName, existing.id);
    return existing.id;
  }

  const created = await tx.productCategory.create({
    data: { name: catName, isActive: true },
  });
  cache.set(catName, created.id);
  return created.id;
}

async function findVariantsForCode(
  tx: Prisma.TransactionClient,
  code: string,
) {
  const normalized = code.trim();
  const product = await tx.product.findFirst({
    where: {
      isActive: true,
      code: { equals: normalized, mode: "insensitive" },
    },
    include: {
      variants: { where: { isActive: true } },
    },
  });
  if (product) {
    return { product, variants: product.variants };
  }

  const bySku = await tx.productVariant.findMany({
    where: {
      isActive: true,
      sku: { equals: normalized, mode: "insensitive" },
    },
    include: { product: true },
  });
  if (bySku.length) {
    return { product: bySku[0]!.product, variants: bySku };
  }
  return { product: null, variants: [] };
}

async function nextProductNo(tx: Prisma.TransactionClient) {
  const agg = await tx.product.aggregate({ _max: { productNo: true } });
  return (agg._max.productNo ?? 0) + 1;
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
  const categoryCache = new Map<string, string>();

  try {
    await prisma.$transaction(
      async (tx) => {
        for (const line of parsed.data.lines) {
          if (line.buyingPrice == null && line.sellingPrice == null) {
            skipped.push(line.code);
            continue;
          }

          const found = await findVariantsForCode(tx, line.code);
          const matchedProduct = found.product;
          let variants = found.variants;

          if (variants.length === 0 && matchedProduct) {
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
            variants = [createdVariant];
            created += 1;
            updated += 1;
            continue;
          }

          if (variants.length === 0) {
            if (!createMissing) {
              skipped.push(line.code);
              continue;
            }

            const code = line.code.trim();
            const buy = line.buyingPrice ?? 0;
            const sell = line.sellingPrice ?? buy;
            const categoryId = await ensureCategoryId(tx, code, categoryCache);
            const productNo = await nextProductNo(tx);
            const size = normalizeVariantAttr(null);
            const color = normalizeVariantAttr(null);
            const sku = code.toUpperCase();

            const product = await tx.product.create({
              data: {
                productNo,
                name: displayNameFromCode(code, line.name),
                code: sku,
                categoryId,
                isActive: true,
                variants: {
                  create: {
                    size,
                    color,
                    sku,
                    buyingPrice: new Prisma.Decimal(buy),
                    sellingPrice: new Prisma.Decimal(sell),
                    totalCostCached: new Prisma.Decimal(buy),
                    isActive: true,
                  },
                },
              },
              include: { variants: true },
            });

            for (const v of product.variants) {
              await recordInitialPrices(tx, {
                variantId: v.id,
                sellingPrice: sell,
                buyingPrice: buy,
                changedById: session.user.id,
                source: "bulk_import",
              });
            }
            variants = product.variants;
            created += 1;
            updated += product.variants.length;
            continue;
          }

          for (const variant of variants) {
            await applyVariantPriceChange(tx, {
              variantId: variant.id,
              sellingPrice: line.sellingPrice ?? null,
              buyingPrice: line.buyingPrice ?? null,
              changedById: session.user.id,
              source: "bulk_import",
              extraData:
                line.buyingPrice != null
                  ? { totalCostCached: new Prisma.Decimal(line.buyingPrice) }
                  : undefined,
            });
            updated += 1;
          }

          if (line.name?.trim()) {
            const product = await tx.product.findFirst({
              where: {
                isActive: true,
                code: { equals: line.code.trim(), mode: "insensitive" },
              },
            });
            if (product && (!product.name || product.name === product.code)) {
              await tx.product.update({
                where: { id: product.id },
                data: { name: line.name.trim() },
              });
            }
          }
        }

        if (updated === 0 && created === 0) {
          throw new Error(
            skipped.length
              ? `No matching products for: ${skipped.slice(0, 8).join(", ")}. Enable “Create missing products”.`
              : "Nothing to update.",
          );
        }
      },
      { timeout: 120_000 },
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
          error instanceof Error
            ? error.message
            : "Price import failed. No changes were saved.",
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
