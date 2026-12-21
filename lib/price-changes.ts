import { Prisma } from "@prisma/client";

/**
 * HQ central pricing: every change to a variant's standard selling price or
 * standard purchase price goes through here, so it is applied to all shops at
 * once (prices live on the variant, never per shop) and always audited.
 */
export type PriceChangeSource =
  | "manual"
  | "bulk_import"
  | "margin_tool"
  | "product_create"
  | "variant_create";

type Money = number | Prisma.Decimal;

function toDecimal(value: Money) {
  return value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
}

export async function applyVariantPriceChange(
  tx: Prisma.TransactionClient,
  params: {
    variantId: string;
    sellingPrice?: Money | null;
    buyingPrice?: Money | null;
    changedById: string | null;
    source: PriceChangeSource;
    reason?: string | null;
    /** Extra variant fields to save in the same update (e.g. cost cache). */
    extraData?: Prisma.ProductVariantUpdateInput;
  },
) {
  const variant = await tx.productVariant.findUnique({
    where: { id: params.variantId },
    select: { id: true, sellingPrice: true, buyingPrice: true },
  });
  if (!variant) throw new Error("Variant not found.");

  const data: Prisma.ProductVariantUpdateInput = { ...(params.extraData ?? {}) };
  const history: Prisma.PriceHistoryCreateManyInput[] = [];

  if (params.sellingPrice != null) {
    const next = toDecimal(params.sellingPrice);
    if (next.isNegative()) throw new Error("Selling price cannot be negative.");
    if (!next.equals(variant.sellingPrice)) {
      data.sellingPrice = next;
      history.push({
        variantId: variant.id,
        priceType: "SELLING",
        oldPrice: variant.sellingPrice,
        newPrice: next,
        source: params.source,
        reason: params.reason ?? null,
        changedById: params.changedById,
      });
    }
  }

  if (params.buyingPrice != null) {
    const next = toDecimal(params.buyingPrice);
    if (next.isNegative()) throw new Error("Purchase price cannot be negative.");
    if (!next.equals(variant.buyingPrice)) {
      data.buyingPrice = next;
      history.push({
        variantId: variant.id,
        priceType: "STANDARD_COST",
        oldPrice: variant.buyingPrice,
        newPrice: next,
        source: params.source,
        reason: params.reason ?? null,
        changedById: params.changedById,
      });
    }
  }

  const updated =
    Object.keys(data).length > 0
      ? await tx.productVariant.update({ where: { id: variant.id }, data })
      : await tx.productVariant.findUniqueOrThrow({ where: { id: variant.id } });

  if (history.length > 0) {
    await tx.priceHistory.createMany({ data: history });
  }

  return { variant: updated, changes: history.length };
}

/**
 * Bulk version of applyVariantPriceChange for imports: same rules and the
 * same audit rows, in three statements whatever the number of changes
 * (read, one UPDATE … FROM VALUES, one history insert). Changes apply in
 * order, so a variant listed twice ends at its last price and both changes
 * are audited. `setCostCache` also stores the new purchase price as the
 * variant's cost cache, as the single-item import did.
 */
export async function applyVariantPriceChangesBulk(
  tx: Prisma.TransactionClient,
  params: {
    changes: Array<{
      variantId: string;
      sellingPrice?: Money | null;
      buyingPrice?: Money | null;
      setCostCache?: boolean;
    }>;
    changedById: string | null;
    source: PriceChangeSource;
    reason?: string | null;
  },
): Promise<{ changes: number }> {
  if (params.changes.length === 0) return { changes: 0 };

  const ids = Array.from(new Set(params.changes.map((c) => c.variantId)));
  const current = await tx.productVariant.findMany({
    where: { id: { in: ids } },
    select: { id: true, sellingPrice: true, buyingPrice: true, totalCostCached: true },
  });
  const state = new Map(
    current.map((v) => [
      v.id,
      {
        sellingPrice: v.sellingPrice,
        buyingPrice: v.buyingPrice,
        totalCostCached: v.totalCostCached,
        dirty: false,
      },
    ]),
  );

  const history: Prisma.PriceHistoryCreateManyInput[] = [];
  for (const change of params.changes) {
    const variant = state.get(change.variantId);
    if (!variant) throw new Error("Variant not found.");

    if (change.sellingPrice != null) {
      const next = toDecimal(change.sellingPrice);
      if (next.isNegative()) throw new Error("Selling price cannot be negative.");
      if (!next.equals(variant.sellingPrice)) {
        history.push({
          variantId: change.variantId,
          priceType: "SELLING",
          oldPrice: variant.sellingPrice,
          newPrice: next,
          source: params.source,
          reason: params.reason ?? null,
          changedById: params.changedById,
        });
        variant.sellingPrice = next;
        variant.dirty = true;
      }
    }

    if (change.buyingPrice != null) {
      const next = toDecimal(change.buyingPrice);
      if (next.isNegative()) throw new Error("Purchase price cannot be negative.");
      if (!next.equals(variant.buyingPrice)) {
        history.push({
          variantId: change.variantId,
          priceType: "STANDARD_COST",
          oldPrice: variant.buyingPrice,
          newPrice: next,
          source: params.source,
          reason: params.reason ?? null,
          changedById: params.changedById,
        });
        variant.buyingPrice = next;
        variant.dirty = true;
      }
      if (change.setCostCache && !next.equals(variant.totalCostCached)) {
        variant.totalCostCached = next;
        variant.dirty = true;
      }
    }
  }

  const rows = Array.from(state).filter(([, v]) => v.dirty);
  if (rows.length > 0) {
    const values = rows.map(
      ([id, v]) =>
        Prisma.sql`(${id}, ${v.sellingPrice.toString()}::numeric, ${v.buyingPrice.toString()}::numeric, ${v.totalCostCached.toString()}::numeric)`,
    );
    await tx.$executeRaw`
      UPDATE "ProductVariant" AS v
      SET "sellingPrice" = c.sell,
          "buyingPrice" = c.buy,
          "totalCostCached" = c.cost,
          "updatedAt" = NOW()
      FROM (VALUES ${Prisma.join(values)}) AS c(id, sell, buy, cost)
      WHERE v."id" = c.id
    `;
  }
  if (history.length > 0) {
    await tx.priceHistory.createMany({ data: history });
  }
  return { changes: history.length };
}

type InitialPrices = {
  variantId: string;
  sellingPrice: Money;
  buyingPrice: Money;
  changedById: string | null;
  source: PriceChangeSource;
};

/** Record the opening prices of a newly created variant. */
export async function recordInitialPrices(
  tx: Prisma.TransactionClient,
  params: InitialPrices,
) {
  const rows = initialPriceRows(params);
  if (rows.length > 0) await tx.priceHistory.createMany({ data: rows });
}

/** The audit rows recordInitialPrices writes, for callers that batch them. */
export function initialPriceRows(
  params: InitialPrices,
): Prisma.PriceHistoryCreateManyInput[] {
  const rows: Prisma.PriceHistoryCreateManyInput[] = [];
  const zero = new Prisma.Decimal(0);
  const sell = toDecimal(params.sellingPrice);
  const buy = toDecimal(params.buyingPrice);
  if (!sell.isZero()) {
    rows.push({
      variantId: params.variantId,
      priceType: "SELLING",
      oldPrice: zero,
      newPrice: sell,
      source: params.source,
      changedById: params.changedById,
    });
  }
  if (!buy.isZero()) {
    rows.push({
      variantId: params.variantId,
      priceType: "STANDARD_COST",
      oldPrice: zero,
      newPrice: buy,
      source: params.source,
      changedById: params.changedById,
    });
  }
  return rows;
}
