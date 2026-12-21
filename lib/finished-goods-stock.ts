import { Prisma, type FinishedGoodsMovementType } from "@prisma/client";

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

/**
 * Takes stock for many lines at one branch in two statements, whatever the
 * number of lines. All or nothing: one conditional UPDATE removes each
 * variant's total only where enough is on hand, and if any variant is short
 * the error is thrown before any movement is written, so the caller's
 * transaction rolls back. A variant may appear on several lines (one
 * movement each, with its running balance).
 */
export async function removeFinishedGoodsBulk(
  tx: Prisma.TransactionClient,
  params: {
    branchId: string;
    lines: Array<{
      variantId: string;
      quantity: number;
      note?: string | null;
      referenceType?: string | null;
      referenceId?: string | null;
    }>;
    type: FinishedGoodsMovementType;
    createdById?: string | null;
  },
): Promise<void> {
  const { branchId, lines, type, createdById } = params;
  if (lines.length === 0) return;

  const totals = new Map<string, number>();
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new Error("Stock to take must be a positive whole number.");
    }
    totals.set(line.variantId, (totals.get(line.variantId) ?? 0) + line.quantity);
  }

  const values = Array.from(
    totals,
    ([variantId, quantity]) => Prisma.sql`(${variantId}, ${quantity}::int)`,
  );
  const rows = await tx.$queryRaw<{ variantId: string; quantity: number }[]>`
    UPDATE "FinishedGoodsStock" AS s
    SET "quantity" = s."quantity" - c.qty, "updatedAt" = NOW()
    FROM (VALUES ${Prisma.join(values)}) AS c(vid, qty)
    WHERE s."variantId" = c.vid
      AND s."branchId" = ${branchId}
      AND s."quantity" >= c.qty
    RETURNING s."variantId", s."quantity"
  `;

  const balances = new Map<string, number>();
  for (const row of rows) balances.set(row.variantId, Number(row.quantity));

  if (balances.size < totals.size) {
    const shortIds = Array.from(totals.keys()).filter((id) => !balances.has(id));
    const [variants, stock] = await Promise.all([
      tx.productVariant.findMany({
        where: { id: { in: shortIds } },
        select: { id: true, sku: true },
      }),
      tx.finishedGoodsStock.findMany({
        where: { branchId, variantId: { in: shortIds } },
        select: { variantId: true, quantity: true },
      }),
    ]);
    const skuOf = new Map(variants.map((v) => [v.id, v.sku]));
    const onHand = new Map(stock.map((s) => [s.variantId, s.quantity]));
    const list = shortIds
      .slice(0, 10)
      .map(
        (id) =>
          `${skuOf.get(id) ?? id} (needs ${totals.get(id)}, has ${onHand.get(id) ?? 0})`,
      )
      .join(", ");
    const more = shortIds.length > 10 ? ` and ${shortIds.length - 10} more` : "";
    throw new Error(`Not enough shop stock for ${list}${more}.`);
  }

  // Walk each variant's balance down line by line, from where it started.
  const running = new Map<string, number>();
  for (const [variantId, total] of Array.from(totals)) {
    running.set(variantId, balances.get(variantId)! + total);
  }
  await tx.finishedGoodsMovement.createMany({
    data: lines.map((line) => {
      const balanceAfter = running.get(line.variantId)! - line.quantity;
      running.set(line.variantId, balanceAfter);
      return {
        variantId: line.variantId,
        branchId,
        type,
        quantity: line.quantity,
        delta: -line.quantity,
        balanceAfter,
        note: line.note ?? null,
        referenceType: line.referenceType ?? null,
        referenceId: line.referenceId ?? null,
        createdById: createdById ?? null,
      };
    }),
  });
}

/**
 * Adds stock for many variants at one branch in two statements, whatever the
 * number of lines: one atomic INSERT … ON CONFLICT increment for all stock
 * rows, then one insert for all ledger movements. Used by bulk imports, where
 * one round trip per line would run past the transaction time limit.
 *
 * Each variant may appear only once; merge duplicate lines before calling.
 */
export async function addFinishedGoodsBulk(
  tx: Prisma.TransactionClient,
  params: {
    branchId: string;
    lines: Array<{ variantId: string; quantity: number; note?: string | null }>;
    type: FinishedGoodsMovementType;
    createdById?: string | null;
    defaultReorderAt?: number;
  },
): Promise<Map<string, number>> {
  const { branchId, lines, type, createdById, defaultReorderAt = 5 } = params;
  const balances = new Map<string, number>();
  if (lines.length === 0) return balances;

  const seen = new Set<string>();
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new Error("Stock to add must be a positive whole number.");
    }
    if (seen.has(line.variantId)) {
      throw new Error("Each product may appear only once in a bulk stock change.");
    }
    seen.add(line.variantId);
  }

  const values = lines.map(
    (line) =>
      Prisma.sql`(${`fgs_${line.variantId}_${branchId}`}, ${line.variantId}, ${branchId}, ${line.quantity}, ${defaultReorderAt}, NOW(), NOW())`,
  );
  const rows = await tx.$queryRaw<{ variantId: string; quantity: number }[]>`
    INSERT INTO "FinishedGoodsStock"
      ("id", "variantId", "branchId", "quantity", "reorderAt", "createdAt", "updatedAt")
    VALUES ${Prisma.join(values)}
    ON CONFLICT ("variantId", "branchId")
    DO UPDATE SET "quantity" = "FinishedGoodsStock"."quantity" + EXCLUDED."quantity",
                  "updatedAt" = NOW()
    RETURNING "variantId", "quantity"
  `;
  for (const row of rows) balances.set(row.variantId, Number(row.quantity));

  await tx.finishedGoodsMovement.createMany({
    data: lines.map((line) => ({
      variantId: line.variantId,
      branchId,
      type,
      quantity: line.quantity,
      delta: line.quantity,
      balanceAfter: balances.get(line.variantId)!,
      note: line.note ?? null,
      createdById: createdById ?? null,
    })),
  });

  return balances;
}
