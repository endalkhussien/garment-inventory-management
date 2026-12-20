import { Prisma } from "@prisma/client";

// Server-only helper: kept out of lib/actions so the browser cannot call it.
/** Consume AVAILABLE/LEFTOVER lots FIFO for a material (used when starting production). */
export async function consumeLotsFifo(
  tx: Prisma.TransactionClient,
  rawMaterialId: string,
  needed: Prisma.Decimal,
  productionOrderId: string,
) {
  let remaining = needed;
  const lots = await tx.materialLot.findMany({
    where: {
      rawMaterialId,
      status: { in: ["AVAILABLE", "LEFTOVER"] },
      usableQty: { gt: 0 },
    },
    orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }],
  });

  for (const lot of lots) {
    if (remaining.lessThanOrEqualTo(0)) break;
    const usable = new Prisma.Decimal(lot.usableQty);
    const take = usable.lessThan(remaining) ? usable : remaining;
    const nextUsable = usable.sub(take);
    await tx.materialLot.update({
      where: { id: lot.id },
      data: {
        usableQty: nextUsable,
        status: nextUsable.lessThanOrEqualTo(0) ? "DEPLETED" : "ISSUED",
        productionOrderId,
      },
    });
    remaining = remaining.sub(take);
  }

  return remaining;
}
