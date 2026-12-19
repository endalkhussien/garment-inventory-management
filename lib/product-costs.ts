import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { calculateCostBreakdown, calculateMaterialCost } from "@/lib/pricing";
import { prisma } from "@/lib/prisma";

/** Recompute a variant's BOM-based cost caches (manufacturing). */
export async function recomputeVariantCosts(
  tx: Prisma.TransactionClient,
  variantId: string,
) {
  const variant = await tx.productVariant.findUnique({
    where: { id: variantId },
    include: {
      bomLines: {
        include: { rawMaterial: true },
      },
    },
  });

  if (!variant) {
    throw new Error("Variant not found.");
  }

  const materialCost = calculateMaterialCost(
    variant.bomLines.map((line) => ({
      quantityPerUnit: Number(line.quantityPerUnit.toString()),
      costPerUnit: Number(line.rawMaterial.costPerUnit.toString()),
    })),
  );

  const breakdown = calculateCostBreakdown({
    materialCost,
    laborCost: Number(variant.laborCostPerUnit.toString()),
    overheadPercent: Number(variant.overheadPercent.toString()),
  });

  await tx.productVariant.update({
    where: { id: variantId },
    data: {
      materialCostCached: new Prisma.Decimal(breakdown.materialCost),
      totalCostCached: new Prisma.Decimal(breakdown.totalCost),
      costIsStale: false,
    },
  });

  return breakdown;
}

/** Flag variants whose BOM uses a material whose cost changed. */
export async function markVariantsStaleForMaterial(
  rawMaterialId: string,
): Promise<void> {
  const lines = await prisma.billOfMaterial.findMany({
    where: { rawMaterialId },
    select: { variantId: true },
  });

  const variantIds = Array.from(new Set(lines.map((line) => line.variantId)));
  if (variantIds.length === 0) return;

  await prisma.productVariant.updateMany({
    where: { id: { in: variantIds } },
    data: { costIsStale: true },
  });

  revalidatePath("/products");
}
