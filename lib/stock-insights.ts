/**
 * Stock figures for decisions: what is out or running low, what sells fast or
 * not at all, how many days the stock lasts, what it is worth, and how much
 * to reorder. One row per product line (size/colour) per shop.
 *
 * Definitions (period = the last N business days):
 * - Sold: units sold in the period less units returned.
 * - In / Out: every stock movement in the period (restock, transfers, returns
 *   in; sales, transfers out), from the stock movement history.
 * - Trend: sold this period against the period before it, same length.
 * - Days of cover: stock / average units sold per day; empty when nothing sold.
 * - Fast moving: in the top 20% by units sold among lines that sold (at least one line).
 * - Slow moving: in stock and either not sold in the period or more than 90 days of cover.
 * - Suggested order: when out, low or under 14 days of cover, enough for 30
 *   days of sales plus the minimum level (at least minimum + 1).
 */
import { Prisma } from "@prisma/client";

import { startOfBusinessDay } from "@/lib/business-time";
import { prisma } from "@/lib/prisma";
import { utcTimestamp } from "@/lib/sql-time";

export type StockStatus = "out" | "low" | "ok";
export type MovementClass = "fast" | "normal" | "slow" | "idle";

export type StockInsightRow = {
  stockId: string;
  variantId: string;
  branchId: string;
  branchName: string;
  productName: string;
  code: string | null;
  sku: string;
  size: string;
  color: string;
  category: string | null;
  categoryId: string | null;
  quantity: number;
  reorderAt: number;
  sellingPrice: number;
  buyingPrice: number;
  inQty: number;
  outQty: number;
  sold: number;
  soldPrevious: number;
  lastSoldAt: Date | null;
  status: StockStatus;
  movement: MovementClass;
  avgDaily: number;
  daysOfCover: number | null;
  suggestedOrder: number;
  valueAtCost: number;
  valueAtPrice: number;
};

export const FAST_SHARE = 0.2;
export const SLOW_COVER_DAYS = 90;
export const REORDER_COVER_DAYS = 14;
export const TARGET_COVER_DAYS = 30;

type RawRow = {
  stockId: string;
  variantId: string;
  branchId: string;
  branchName: string;
  productName: string;
  code: string | null;
  sku: string;
  size: string;
  color: string;
  category: string | null;
  categoryId: string | null;
  quantity: number;
  reorderAt: number;
  sellingPrice: Prisma.Decimal;
  buyingPrice: Prisma.Decimal;
  inQty: bigint | number;
  outQty: bigint | number;
  sold: bigint | number;
  soldPrevious: bigint | number;
  lastSoldAt: Date | null;
};

/** Every stock line at `branchIds` with its figures for the last `days` days. */
export async function stockInsights(branchIds: string[], days: number): Promise<StockInsightRow[]> {
  if (branchIds.length === 0) return [];
  const from = startOfBusinessDay(days - 1);
  const previousFrom = startOfBusinessDay(2 * days - 1);
  const shops = Prisma.join(branchIds);

  const raw = await prisma.$queryRaw<RawRow[]>`
    WITH mv AS (
      SELECT m."variantId", m."branchId",
             SUM(CASE WHEN m."delta" > 0 THEN m."delta" ELSE 0 END) AS "inQty",
             SUM(CASE WHEN m."delta" < 0 THEN -m."delta" ELSE 0 END) AS "outQty"
      FROM "FinishedGoodsMovement" m
      WHERE m."branchId" IN (${shops}) AND m."createdAt" >= ${utcTimestamp(from)}
      GROUP BY 1, 2
    ), sold AS (
      SELECT si."variantId", s."branchId",
             SUM(CASE WHEN s."createdAt" >= ${utcTimestamp(from)}
                      THEN CASE WHEN s."isReturn" THEN -si."quantity" ELSE si."quantity" END ELSE 0 END) AS "sold",
             SUM(CASE WHEN s."createdAt" < ${utcTimestamp(from)}
                      THEN CASE WHEN s."isReturn" THEN -si."quantity" ELSE si."quantity" END ELSE 0 END) AS "soldPrevious"
      FROM "Sale" s JOIN "SaleItem" si ON si."saleId" = s."id"
      WHERE s."branchId" IN (${shops}) AND s."createdAt" >= ${utcTimestamp(previousFrom)}
      GROUP BY 1, 2
    ), last_sale AS (
      SELECT si."variantId", s."branchId", MAX(s."createdAt") AS "lastSoldAt"
      FROM "Sale" s JOIN "SaleItem" si ON si."saleId" = s."id"
      WHERE s."branchId" IN (${shops}) AND NOT s."isReturn"
      GROUP BY 1, 2
    )
    SELECT fs."id" AS "stockId", fs."variantId", fs."branchId", b."name" AS "branchName",
           p."name" AS "productName", p."code", v."sku", v."size", v."color",
           c."name" AS "category", p."categoryId",
           fs."quantity", fs."reorderAt", v."sellingPrice", v."buyingPrice",
           COALESCE(mv."inQty", 0) AS "inQty", COALESCE(mv."outQty", 0) AS "outQty",
           COALESCE(sold."sold", 0) AS "sold", COALESCE(sold."soldPrevious", 0) AS "soldPrevious",
           ls."lastSoldAt"
    FROM "FinishedGoodsStock" fs
    JOIN "Branch" b ON b."id" = fs."branchId"
    JOIN "ProductVariant" v ON v."id" = fs."variantId"
    JOIN "Product" p ON p."id" = v."productId"
    LEFT JOIN "ProductCategory" c ON c."id" = p."categoryId"
    LEFT JOIN mv ON mv."variantId" = fs."variantId" AND mv."branchId" = fs."branchId"
    LEFT JOIN sold ON sold."variantId" = fs."variantId" AND sold."branchId" = fs."branchId"
    LEFT JOIN last_sale ls ON ls."variantId" = fs."variantId" AND ls."branchId" = fs."branchId"
    WHERE fs."branchId" IN (${shops})`;

  return classify(
    raw.map((r) => ({
      ...r,
      sellingPrice: Number(r.sellingPrice),
      buyingPrice: Number(r.buyingPrice),
      inQty: Number(r.inQty),
      outQty: Number(r.outQty),
      sold: Number(r.sold),
      soldPrevious: Number(r.soldPrevious),
    })),
    days,
  );
}

type Figures = Omit<
  StockInsightRow,
  "status" | "movement" | "avgDaily" | "daysOfCover" | "suggestedOrder" | "valueAtCost" | "valueAtPrice"
>;

/** Work out status, movement class, cover, suggested order and value (pure, testable). */
export function classify(rows: Figures[], days: number): StockInsightRow[] {
  const selling = rows.filter((r) => r.sold > 0).sort((a, b) => b.sold - a.sold);
  const fastCount = selling.length > 0 ? Math.max(1, Math.round(selling.length * FAST_SHARE)) : 0;
  const fastMin = fastCount > 0 ? selling[fastCount - 1].sold : Infinity;

  return rows.map((r) => {
    const quantity = Math.max(0, r.quantity);
    const status: StockStatus = quantity <= 0 ? "out" : quantity <= r.reorderAt ? "low" : "ok";
    const avgDaily = r.sold > 0 ? r.sold / days : 0;
    const daysOfCover = avgDaily > 0 ? quantity / avgDaily : null;

    let movement: MovementClass;
    if (r.sold > 0 && r.sold >= fastMin) movement = "fast";
    else if (quantity > 0 && (r.sold <= 0 || (daysOfCover !== null && daysOfCover > SLOW_COVER_DAYS))) movement = "slow";
    else if (r.sold > 0) movement = "normal";
    else movement = "idle";

    const needsOrder =
      status !== "ok" || (daysOfCover !== null && daysOfCover < REORDER_COVER_DAYS);
    const target = Math.max(r.reorderAt + 1, Math.ceil(avgDaily * TARGET_COVER_DAYS) + r.reorderAt);
    const suggestedOrder = needsOrder ? Math.max(0, target - quantity) : 0;

    return {
      ...r,
      status,
      movement,
      avgDaily,
      daysOfCover,
      suggestedOrder,
      valueAtCost: Math.round(quantity * r.buyingPrice * 100) / 100,
      valueAtPrice: Math.round(quantity * r.sellingPrice * 100) / 100,
    };
  });
}

/** Rows matching every word of `search` (name, code, SKU, size, colour, category). */
export function matchesSearch(row: StockInsightRow, search: string): boolean {
  const tokens = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = [row.productName, row.code, row.sku, row.size, row.color, row.category]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return tokens.every((t) => haystack.includes(t));
}

export type StockSort = "urgent" | "sold" | "value" | "cover" | "name";

const STATUS_RANK: Record<StockStatus, number> = { out: 0, low: 1, ok: 2 };

/** Most urgent first: out of stock, then low; within each, best sellers, then fewest days of cover. */
export function sortRows(rows: StockInsightRow[], sort: StockSort): StockInsightRow[] {
  const byName = (a: StockInsightRow, b: StockInsightRow) =>
    a.productName.localeCompare(b.productName) || a.size.localeCompare(b.size) || a.color.localeCompare(b.color);
  const cover = (r: StockInsightRow) => r.daysOfCover ?? Number.POSITIVE_INFINITY;
  const compare: Record<StockSort, (a: StockInsightRow, b: StockInsightRow) => number> = {
    urgent: (a, b) =>
      STATUS_RANK[a.status] - STATUS_RANK[b.status] || b.sold - a.sold || cover(a) - cover(b) || byName(a, b),
    sold: (a, b) => b.sold - a.sold || byName(a, b),
    value: (a, b) => b.valueAtCost - a.valueAtCost || b.valueAtPrice - a.valueAtPrice || byName(a, b),
    cover: (a, b) => cover(a) - cover(b) || byName(a, b),
    name: byName,
  };
  return [...rows].sort(compare[sort]);
}
