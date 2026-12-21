import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type SellableProduct = {
  id: string;
  name: string;
  code: string | null;
  sku: string;
  size: string;
  color: string;
  category: string | null;
  price: number;
  /** Units in stock at the shop searched for. */
  stock: number;
  /** The search text equals this item's SKU or product code (e.g. a scanned barcode). */
  exact: boolean;
};

const MAX_TOKENS = 5;

function likePattern(token: string) {
  return `%${token.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Products that can be sold (active, priced by HQ) matching every word of
 * `query` in the name, product code, SKU, size, colour or category, with the
 * stock at `branchId`. Exact SKU / code matches come first, then items in stock.
 */
export async function searchSellableProducts(
  query: string,
  branchId: string,
  limit = 25,
): Promise<SellableProduct[]> {
  const text = query.trim().slice(0, 100);
  const tokens = text.split(/\s+/).filter(Boolean).slice(0, MAX_TOKENS);
  if (tokens.length === 0) return [];

  const conditions = tokens.map((token) => {
    const like = likePattern(token);
    return Prisma.sql`(
      p."name" ILIKE ${like} OR p."code" ILIKE ${like} OR v."sku" ILIKE ${like}
      OR v."size" ILIKE ${like} OR v."color" ILIKE ${like} OR c."name" ILIKE ${like}
    )`;
  });

  const rows = await prisma.$queryRaw<
    {
      id: string;
      name: string;
      code: string | null;
      sku: string;
      size: string;
      color: string;
      category: string | null;
      price: Prisma.Decimal;
      stock: number;
      exact: boolean;
    }[]
  >`
    SELECT v."id", p."name", p."code", v."sku", v."size", v."color", c."name" AS "category",
           v."sellingPrice" AS "price",
           COALESCE(st."quantity", 0)::int AS "stock",
           (lower(v."sku") = lower(${text}) OR lower(COALESCE(p."code", '')) = lower(${text})) AS "exact"
    FROM "ProductVariant" v
    JOIN "Product" p ON p."id" = v."productId"
    LEFT JOIN "ProductCategory" c ON c."id" = p."categoryId"
    LEFT JOIN "FinishedGoodsStock" st ON st."variantId" = v."id" AND st."branchId" = ${branchId}
    WHERE v."isActive" AND p."isActive" AND v."sellingPrice" > 0
      AND ${Prisma.join(conditions, " AND ")}
    ORDER BY "exact" DESC, (COALESCE(st."quantity", 0) > 0) DESC, p."name", v."size", v."color"
    LIMIT ${limit}`;

  return rows.map((r) => ({ ...r, price: Number(r.price), stock: Number(r.stock) }));
}
