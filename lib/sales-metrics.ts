/**
 * The one place sales figures are calculated. Every page that shows
 * revenue, returns, cost of goods or profit uses these functions, so the
 * numbers agree everywhere. Sums run in the database.
 *
 * Definitions
 * - Gross sales: line totals of sales (after discounts).
 * - Returns: line totals of returns, as a positive amount.
 * - Net sales: gross sales - returns.
 * - Cost of goods: units sold x cost when sold, less units returned x that cost.
 * - Gross profit: net sales - cost of goods.
 * - Units sold: units sold - units returned.
 * A return counts on the day it is made.
 */
import { Prisma } from "@prisma/client";

import { BUSINESS_TIME_ZONE } from "@/lib/business-time";
import { prisma } from "@/lib/prisma";
import { utcTimestamp } from "@/lib/sql-time";

export type SalesFilter = {
  /** Shops to include. An empty list matches nothing. */
  branchIds: string[];
  from: Date;
  /** Exclusive end; defaults to now. */
  to?: Date;
  /** Only lines whose product is in this category. */
  categoryId?: string;
};

export type SalesTotals = {
  grossSales: number;
  returns: number;
  netSales: number;
  cogs: number;
  grossProfit: number;
  unitsSold: number;
  /** Sale receipts (returns not counted). */
  receipts: number;
  /** Return receipts. */
  returnReceipts: number;
};

export const EMPTY_TOTALS: SalesTotals = {
  grossSales: 0,
  returns: 0,
  netSales: 0,
  cogs: 0,
  grossProfit: 0,
  unitsSold: 0,
  receipts: 0,
  returnReceipts: 0,
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

function lineWhere(f: SalesFilter): Prisma.Sql {
  const parts = [
    Prisma.sql`s."branchId" IN (${Prisma.join(f.branchIds)})`,
    Prisma.sql`s."createdAt" >= ${utcTimestamp(f.from)}`,
    Prisma.sql`s."createdAt" < ${utcTimestamp(f.to ?? new Date())}`,
  ];
  if (f.categoryId) {
    parts.push(Prisma.sql`p."categoryId" = ${f.categoryId}`);
  }
  return Prisma.join(parts, " AND ");
}

function lineFrom(f: SalesFilter): Prisma.Sql {
  return f.categoryId
    ? Prisma.sql`"Sale" s
        JOIN "SaleItem" si ON si."saleId" = s."id"
        JOIN "ProductVariant" v ON v."id" = si."variantId"
        JOIN "Product" p ON p."id" = v."productId"`
    : Prisma.sql`"Sale" s JOIN "SaleItem" si ON si."saleId" = s."id"`;
}

const TOTAL_COLUMNS = Prisma.sql`
  COALESCE(SUM(CASE WHEN s."isReturn" THEN 0 ELSE si."lineTotal" END), 0) AS "grossSales",
  COALESCE(SUM(CASE WHEN s."isReturn" THEN -si."lineTotal" ELSE 0 END), 0) AS "returns",
  COALESCE(SUM(CASE WHEN s."isReturn" THEN -1 ELSE 1 END * si."quantity" * si."unitCost"), 0) AS "cogs",
  COALESCE(SUM(CASE WHEN s."isReturn" THEN -si."quantity" ELSE si."quantity" END), 0) AS "unitsSold",
  COUNT(DISTINCT CASE WHEN s."isReturn" THEN NULL ELSE s."id" END) AS "receipts",
  COUNT(DISTINCT CASE WHEN s."isReturn" THEN s."id" ELSE NULL END) AS "returnReceipts"`;

type TotalsRow = {
  grossSales: unknown;
  returns: unknown;
  cogs: unknown;
  unitsSold: unknown;
  receipts: unknown;
  returnReceipts: unknown;
};

function toTotals(row: TotalsRow | undefined): SalesTotals {
  if (!row) return { ...EMPTY_TOTALS };
  const grossSales = num(row.grossSales);
  const returns = num(row.returns);
  const cogs = num(row.cogs);
  const netSales = grossSales - returns;
  return {
    grossSales: round2(grossSales),
    returns: round2(returns),
    netSales: round2(netSales),
    cogs: round2(cogs),
    grossProfit: round2(netSales - cogs),
    unitsSold: num(row.unitsSold),
    receipts: num(row.receipts),
    returnReceipts: num(row.returnReceipts),
  };
}

/** Add several totals together (e.g. shops into a business total). */
export function addTotals(input: Iterable<SalesTotals>): SalesTotals {
  const list = Array.from(input);
  const sum = { ...EMPTY_TOTALS };
  for (const t of list) {
    sum.grossSales += t.grossSales;
    sum.returns += t.returns;
    sum.netSales += t.netSales;
    sum.cogs += t.cogs;
    sum.grossProfit += t.grossProfit;
    sum.unitsSold += t.unitsSold;
    sum.receipts += t.receipts;
    sum.returnReceipts += t.returnReceipts;
  }
  return {
    ...sum,
    grossSales: round2(sum.grossSales),
    returns: round2(sum.returns),
    netSales: round2(sum.netSales),
    cogs: round2(sum.cogs),
    grossProfit: round2(sum.grossProfit),
  };
}

/** Gross profit as a percentage of net sales (0 when there are no sales). */
export function marginPercent(t: SalesTotals): number {
  return t.netSales > 0 ? (t.grossProfit / t.netSales) * 100 : 0;
}

/** Totals for the whole filter. */
export async function salesTotals(f: SalesFilter): Promise<SalesTotals> {
  if (f.branchIds.length === 0) return { ...EMPTY_TOTALS };
  const rows = await prisma.$queryRaw<TotalsRow[]>`
    SELECT ${TOTAL_COLUMNS}
    FROM ${lineFrom(f)}
    WHERE ${lineWhere(f)}`;
  return toTotals(rows[0]);
}

/** Totals per shop; shops without sales are included with zeros. */
export async function salesTotalsByBranch(
  f: SalesFilter,
): Promise<Map<string, SalesTotals>> {
  const result = new Map<string, SalesTotals>(
    f.branchIds.map((id) => [id, { ...EMPTY_TOTALS }]),
  );
  if (f.branchIds.length === 0) return result;
  const rows = await prisma.$queryRaw<(TotalsRow & { branchId: string })[]>`
    SELECT s."branchId" AS "branchId", ${TOTAL_COLUMNS}
    FROM ${lineFrom(f)}
    WHERE ${lineWhere(f)}
    GROUP BY s."branchId"`;
  for (const row of rows) result.set(row.branchId, toTotals(row));
  return result;
}

/** Net sales and gross profit per business day ("YYYY-MM-DD"). */
export async function salesByDay(
  f: SalesFilter,
): Promise<Map<string, { netSales: number; grossProfit: number }>> {
  const result = new Map<string, { netSales: number; grossProfit: number }>();
  if (f.branchIds.length === 0) return result;
  const rows = await prisma.$queryRaw<(TotalsRow & { day: string })[]>`
    SELECT to_char((s."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${BUSINESS_TIME_ZONE}, 'YYYY-MM-DD') AS "day",
           ${TOTAL_COLUMNS}
    FROM ${lineFrom(f)}
    WHERE ${lineWhere(f)}
    GROUP BY 1`;
  for (const row of rows) {
    const t = toTotals(row);
    result.set(row.day, { netSales: t.netSales, grossProfit: t.grossProfit });
  }
  return result;
}

export type ProductSalesRow = {
  productId: string;
  name: string;
  code: string | null;
  unitsSold: number;
  netSales: number;
  cogs: number;
  grossProfit: number;
};

/** Products ranked by units sold (net of returns). */
export async function salesByProduct(
  f: SalesFilter,
  limit = 20,
): Promise<ProductSalesRow[]> {
  if (f.branchIds.length === 0) return [];
  const rows = await prisma.$queryRaw<
    (TotalsRow & { productId: string; name: string; code: string | null })[]
  >`
    SELECT p."id" AS "productId", p."name" AS "name",
           COALESCE(p."code", MIN(v."sku")) AS "code", ${TOTAL_COLUMNS}
    FROM "Sale" s
      JOIN "SaleItem" si ON si."saleId" = s."id"
      JOIN "ProductVariant" v ON v."id" = si."variantId"
      JOIN "Product" p ON p."id" = v."productId"
    WHERE ${lineWhere(f)}
    GROUP BY p."id", p."name", p."code"
    ORDER BY "unitsSold" DESC, "grossSales" DESC
    LIMIT ${limit}`;
  return rows.map((row) => {
    const t = toTotals(row);
    return {
      productId: row.productId,
      name: row.name,
      code: row.code,
      unitsSold: t.unitsSold,
      netSales: t.netSales,
      cogs: t.cogs,
      grossProfit: t.grossProfit,
    };
  });
}

/** Money received per payment method, net of refunds (no category filter). */
export async function paymentsByMethod(
  f: Omit<SalesFilter, "categoryId">,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (f.branchIds.length === 0) return result;
  const rows = await prisma.$queryRaw<{ method: string; amount: unknown }[]>`
    SELECT pay."method"::text AS "method", COALESCE(SUM(pay."amount"), 0) AS "amount"
    FROM "Payment" pay JOIN "Sale" s ON s."id" = pay."saleId"
    WHERE ${lineWhere({ ...f, categoryId: undefined })}
    GROUP BY pay."method"`;
  for (const row of rows) result.set(row.method, round2(num(row.amount)));
  return result;
}
