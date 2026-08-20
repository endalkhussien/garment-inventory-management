"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { getServerSession } from "next-auth";

import { authOptions } from "@/lib/auth";
import { recordActionResult } from "@/lib/activity-log";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/rbac";
import {
  importPricesSchema,
  type ImportPricesInput,
} from "@/lib/validations/import-prices";

export type ImportPricesResult = {
  success: boolean;
  error?: string;
  updated?: number;
  skipped?: string[];
};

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
  if (product?.variants.length) {
    return product.variants;
  }

  return tx.productVariant.findMany({
    where: {
      isActive: true,
      sku: { equals: normalized, mode: "insensitive" },
    },
  });
}

/**
 * Bulk-update buying / selling prices from a shop price sheet (e.g. fiker waga.xlsx).
 * Updates all active variants under a matching product code. Admin only.
 */
export async function importProductPrices(
  input: ImportPricesInput,
): Promise<ImportPricesResult> {
  const session = await getServerSession(authOptions);
  if (!session?.user || !isAdminRole(session.user.role?.name)) {
    return recordActionResult(
      { success: false, error: "Only admin can import prices." },
      { action: "IMPORT", entityType: "Variant", title: "Price import" },
    );
  }

  const parsed = importPricesSchema.safeParse(input);
  if (!parsed.success) {
    return recordActionResult(
      { success: false, error: parsed.error.issues[0]?.message },
      { action: "IMPORT", entityType: "Variant", title: "Price import" },
    );
  }

  const skipped: string[] = [];
  let updated = 0;

  try {
    await prisma.$transaction(async (tx) => {
      for (const line of parsed.data.lines) {
        if (line.buyingPrice == null && line.sellingPrice == null) {
          skipped.push(line.code);
          continue;
        }

        const variants = await findVariantsForCode(tx, line.code);
        if (variants.length === 0) {
          skipped.push(line.code);
          continue;
        }

        for (const variant of variants) {
          const oldSell = Number(variant.sellingPrice.toString());
          const nextBuy =
            line.buyingPrice != null
              ? line.buyingPrice
              : Number(variant.buyingPrice.toString());
          const nextSell =
            line.sellingPrice != null ? line.sellingPrice : oldSell;

          if (line.sellingPrice != null && oldSell !== nextSell) {
            await tx.priceHistory.create({
              data: {
                variantId: variant.id,
                oldPrice: new Prisma.Decimal(oldSell),
                newPrice: new Prisma.Decimal(nextSell),
                changedById: session.user.id,
              },
            });
          }

          await tx.productVariant.update({
            where: { id: variant.id },
            data: {
              ...(line.buyingPrice != null
                ? {
                    buyingPrice: new Prisma.Decimal(nextBuy),
                    totalCostCached: new Prisma.Decimal(nextBuy),
                  }
                : {}),
              ...(line.sellingPrice != null
                ? { sellingPrice: new Prisma.Decimal(nextSell) }
                : {}),
            },
          });
          updated += 1;
        }
      }

      if (updated === 0) {
        throw new Error(
          skipped.length
            ? `No matching products for: ${skipped.slice(0, 8).join(", ")}`
            : "Nothing to update.",
        );
      }
    });

    revalidatePath("/products");
    revalidatePath("/shops/import");
    revalidatePath("/central");

    return recordActionResult(
      { success: true, updated, skipped },
      {
        action: "IMPORT",
        entityType: "Variant",
        title: `Price import · ${updated} variant(s)`,
        successMessage: `Updated ${updated} variant price(s)${
          skipped.length ? ` · skipped ${skipped.length}` : ""
        }`,
        href: "/products",
        userId: session.user.id,
        metadata: { updated, skipped },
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
