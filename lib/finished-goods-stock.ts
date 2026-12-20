import type { FinishedGoodsMovementType, Prisma } from "@prisma/client";

export class InsufficientStockError extends Error {
  constructor(public readonly available: number) {
    super(`Not enough shop stock. Available: ${available}`);
    this.name = "InsufficientStockError";
  }
}

/**
 * The only way finished-goods stock changes. Applies `delta` to one
 * variant at one branch and writes the matching ledger movement.
 *
 * Decreases use a single conditional UPDATE (`quantity >= needed`), so two
 * concurrent sales can never both take the last unit. Increases use an
 * atomic INSERT … ON CONFLICT increment.
 */
export async function adjustFinishedGoodsWithMovement(
  tx: Prisma.TransactionClient,
  params: {
    variantId: string;
    branchId: string;
    delta: number;
    type: FinishedGoodsMovementType;
    note?: string | null;
    referenceType?: string | null;
    referenceId?: string | null;
    createdById?: string | null;
    defaultReorderAt?: number;
  },
) {
  const {
    variantId,
    branchId,
    delta,
    type,
    note,
    referenceType,
    referenceId,
    createdById,
    defaultReorderAt = 5,
  } = params;

  if (!Number.isInteger(delta) || delta === 0) {
    throw new Error("Stock change must be a non-zero whole number.");
  }

  let balanceAfter: number;

  if (delta < 0) {
    const needed = -delta;
    const rows = await tx.$queryRaw<{ quantity: number }[]>`
      UPDATE "FinishedGoodsStock"
      SET "quantity" = "quantity" - ${needed}, "updatedAt" = NOW()
      WHERE "variantId" = ${variantId}
        AND "branchId" = ${branchId}
        AND "quantity" >= ${needed}
      RETURNING "quantity"
    `;
    if (rows.length === 0) {
      const existing = await tx.finishedGoodsStock.findUnique({
        where: { variantId_branchId: { variantId, branchId } },
        select: { quantity: true },
      });
      if (!existing) throw new Error("No stock at this location.");
      throw new InsufficientStockError(existing.quantity);
    }
    balanceAfter = Number(rows[0].quantity);
  } else {
    const id = `fgs_${variantId}_${branchId}`;
    const rows = await tx.$queryRaw<{ quantity: number }[]>`
      INSERT INTO "FinishedGoodsStock"
        ("id", "variantId", "branchId", "quantity", "reorderAt", "createdAt", "updatedAt")
      VALUES (${id}, ${variantId}, ${branchId}, ${delta}, ${defaultReorderAt}, NOW(), NOW())
      ON CONFLICT ("variantId", "branchId")
      DO UPDATE SET "quantity" = "FinishedGoodsStock"."quantity" + ${delta},
                    "updatedAt" = NOW()
      RETURNING "quantity"
    `;
    balanceAfter = Number(rows[0].quantity);
  }

  await tx.finishedGoodsMovement.create({
    data: {
      variantId,
      branchId,
      type,
      quantity: Math.abs(delta),
      delta,
      balanceAfter,
      note: note ?? null,
      referenceType: referenceType ?? null,
      referenceId: referenceId ?? null,
      createdById: createdById ?? null,
    },
  });

  return balanceAfter;
}
