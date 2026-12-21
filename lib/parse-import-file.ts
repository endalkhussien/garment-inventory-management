/**
 * Parse stock restock / sales CSV-style lines: code, quantity [, ...]
 */
export function parseCodeQuantityText(
  text: string,
): Array<{ code: string; quantity: number }> {
  const lines: Array<{ code: string; quantity: number }> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const lower = line.toLowerCase();
    if (
      lower.startsWith("code") ||
      lower.startsWith("sku") ||
      lower.startsWith("product")
    ) {
      continue;
    }
    const parts = line.split(/[,\t;]/).map((p) => p.trim());
    if (parts.length < 2) continue;
    const code = parts[0]!;
    const quantity = Number(parts[1]);
    if (!code || !Number.isFinite(quantity) || quantity <= 0) continue;
    lines.push({ code, quantity: Math.floor(quantity) });
  }
  return lines;
}

type SheetRows = Array<Array<string | number>>;

function headerOf(rows: SheetRows) {
  return (rows[0] ?? []).map((c) => String(c).trim().toLowerCase());
}

function isCodeHeader(h: string) {
  return h === "code" || h === "sku" || h === "product";
}

function isQuantityHeader(h: string) {
  return h === "quantity" || h === "qty" || h.includes("qty");
}

/**
 * Picks the data sheet, then reads code + quantity from it.
 *
 * The data sheet is the first one whose header row has both a code column
 * and a quantity column. Our templates put a README sheet first, so reading
 * the first sheet blindly would treat README rows as stock lines. If no sheet
 * has such a header, the first sheet that is not named README is read as
 * column A = code, column B = quantity.
 */
export async function parseCodeQuantitySpreadsheet(
  data: ArrayBuffer,
): Promise<Array<{ code: string; quantity: number }>> {
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(data, { type: "array" });

  const readRows = (name: string) =>
    XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets[name]!, {
      header: 1,
      defval: "",
      raw: false,
    }) as SheetRows;

  let rows: SheetRows | null = null;
  for (const name of workbook.SheetNames) {
    const candidate = readRows(name);
    const header = headerOf(candidate);
    if (header.some(isCodeHeader) && header.some(isQuantityHeader)) {
      rows = candidate;
      break;
    }
  }
  if (!rows) {
    const fallback = workbook.SheetNames.find(
      (name) => name.trim().toLowerCase() !== "readme",
    );
    if (!fallback) return [];
    rows = readRows(fallback);
  }

  if (rows.length === 0) return [];

  const first = headerOf(rows);
  const hasHeader = first.some(isCodeHeader) || first.some(isQuantityHeader);

  let codeIdx = 0;
  let qtyIdx = 1;
  let start = 0;

  if (hasHeader) {
    // Prefer explicit sku (template uses SKU in `code` for size/color accuracy).
    const skuOnly = first.findIndex((h) => h === "sku");
    const c = first.findIndex(
      (h) =>
        h === "code" ||
        h === "sku" ||
        h === "product" ||
        (h.includes("code") && !h.includes("product_code") && h !== "product_code"),
    );
    const q = first.findIndex(isQuantityHeader);
    if (skuOnly >= 0) codeIdx = skuOnly;
    else if (c >= 0) codeIdx = c;
    if (q >= 0) qtyIdx = q;
    start = 1;
  }

  const lines: Array<{ code: string; quantity: number }> = [];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i]!;
    const code = String(row[codeIdx] ?? "").trim();
    const quantity = Number(row[qtyIdx]);
    if (!code || !Number.isFinite(quantity) || quantity <= 0) continue;
    lines.push({ code, quantity: Math.floor(quantity) });
  }
  return lines;
}

export function isSpreadsheetFile(name: string) {
  const n = name.toLowerCase();
  return n.endsWith(".xlsx") || n.endsWith(".xls") || n.endsWith(".csv");
}
