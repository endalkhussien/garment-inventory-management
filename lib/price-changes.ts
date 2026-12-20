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

/** Record the opening prices of a newly created variant. */
export async function recordInitialPrices(
  tx: Prisma.TransactionClient,
  params: {
    variantId: string;
    sellingPrice: Money;
    buyingPrice: Money;
    changedById: string | null;
    source: PriceChangeSource;
  },
) {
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
  if (rows.length > 0) await tx.priceHistory.createMany({ data: rows });
}
