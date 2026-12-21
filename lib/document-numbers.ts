import type { Prisma } from "@prisma/client";

/**
 * Document number series. Each key has one counter row that is incremented
 * atomically, so concurrent requests never get the same number and deleted
 * documents never cause a number to be reused.
 */
export const DOCUMENT_SERIES = {
  sale: { key: "sale", prefix: "RCP-", width: 6 },
  saleImport: { key: "sale_import", prefix: "IMP-", width: 6 },
  productionOrder: { key: "production_order", prefix: "PO-", width: 5 },
  shopOrder: { key: "shop_order", prefix: "SO-", width: 5 },
  moneyEntry: { key: "money_entry", prefix: "MOV-", width: 6 },
} as const;

export type DocumentSeries = keyof typeof DOCUMENT_SERIES;

export function formatDocumentNumber(series: DocumentSeries, value: number) {
  const { prefix, width } = DOCUMENT_SERIES[series];
  return `${prefix}${String(value).padStart(width, "0")}`;
}

/** Reserve the next value for a counter key. */
export async function nextCounterValue(
  tx: Prisma.TransactionClient,
  key: string,
): Promise<number> {
  // INSERT … ON CONFLICT DO UPDATE is a single atomic statement, unlike
  // Prisma's upsert, which can race on the first insert.
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO "DocumentCounter" ("key", "value", "updatedAt")
    VALUES (${key}, 1, NOW())
    ON CONFLICT ("key")
    DO UPDATE SET "value" = "DocumentCounter"."value" + 1, "updatedAt" = NOW()
    RETURNING "value"
  `;
  return Number(rows[0].value);
}

/**
 * Reserve `count` consecutive numbers in one statement (for bulk imports).
 * Returns them in order; an empty list when count is 0.
 */
export async function reserveDocumentNumbers(
  tx: Prisma.TransactionClient,
  series: DocumentSeries,
  count: number,
): Promise<string[]> {
  if (count <= 0) return [];
  const key = DOCUMENT_SERIES[series].key;
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO "DocumentCounter" ("key", "value", "updatedAt")
    VALUES (${key}, ${count}, NOW())
    ON CONFLICT ("key")
    DO UPDATE SET "value" = "DocumentCounter"."value" + ${count}, "updatedAt" = NOW()
    RETURNING "value"
  `;
  const last = Number(rows[0].value);
  return Array.from({ length: count }, (_, i) =>
    formatDocumentNumber(series, last - count + 1 + i),
  );
}

export async function nextDocumentNumber(
  tx: Prisma.TransactionClient,
  series: DocumentSeries,
): Promise<string> {
  const value = await nextCounterValue(tx, DOCUMENT_SERIES[series].key);
  return formatDocumentNumber(series, value);
}
