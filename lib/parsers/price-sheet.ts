/**
 * Parse "fiker waga"-style price sheets:
 * Left columns = buy / warehouse exit price (code, price)
 * Right columns = shop selling price (code, price)
 */

export type PriceSheetRow = {
  code: string;
  buyingPrice: number | null;
  sellingPrice: number | null;
};

function isHeaderCell(value: string) {
  const v = value.trim().toLowerCase();
  return (
    v === "code" ||
    v === "price" ||
    v === "sku" ||
    v.includes("ዋጋ") ||
    v.includes("waga")
  );
}

function parsePrice(raw: unknown): number | null {
  if (raw === "" || raw == null) return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

function normalizeCode(raw: unknown): string | null {
  const code = String(raw ?? "").trim();
  if (!code || isHeaderCell(code)) return null;
  // Article codes like k01, M78
  if (!/^[A-Za-z]+\d+[A-Za-z0-9-]*$/.test(code)) return null;
  return code;
}

/**
 * @param rows - sheet_to_json(..., { header: 1 }) style rows
 */
export function parsePriceSheetRows(
  rows: Array<Array<string | number>>,
): PriceSheetRow[] {
  const byCode = new Map<
    string,
    { code: string; buyingPrice: number | null; sellingPrice: number | null }
  >();

  function upsert(
    code: string,
    side: "buy" | "sell",
    price: number | null,
  ) {
    const key = code.toLowerCase();
    const existing = byCode.get(key) ?? {
      code,
      buyingPrice: null,
      sellingPrice: null,
    };
    if (side === "buy" && price != null) existing.buyingPrice = price;
    if (side === "sell" && price != null) existing.sellingPrice = price;
    // Prefer the casing from the first sighting
    byCode.set(key, existing);
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const cells = row.map((c) => (c == null ? "" : c));

    // Dual-column layout: A/B buy, H/I sell (as in fiker waga.xlsx)
    const leftCode = normalizeCode(cells[0]);
    const leftPrice = parsePrice(cells[1]);
    if (leftCode) upsert(leftCode, "buy", leftPrice);

    const rightCode = normalizeCode(cells[7]);
    const rightPrice = parsePrice(cells[8]);
    if (rightCode) upsert(rightCode, "sell", rightPrice);

    // Also support simple 3-col: code, buying, selling
    if (!leftCode && !rightCode && cells.length >= 3) {
      const code = normalizeCode(cells[0]);
      if (!code) continue;
      const buy = parsePrice(cells[1]);
      const sell = parsePrice(cells[2]);
      if (buy != null) upsert(code, "buy", buy);
      if (sell != null) upsert(code, "sell", sell);
    }
  }

  return Array.from(byCode.values()).filter(
    (r) => r.buyingPrice != null || r.sellingPrice != null,
  );
}

export async function parsePriceSheetArrayBuffer(
  data: ArrayBuffer,
): Promise<PriceSheetRow[]> {
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(data, { type: "array" });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<(string | number)[]>(sheet, {
    header: 1,
    defval: "",
    raw: true,
  }) as Array<Array<string | number>>;
  return parsePriceSheetRows(rows);
}
