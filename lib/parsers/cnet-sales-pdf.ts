/**
 * Parse CNET ERP "Cash Sales Voucher Report" text (Categorized And Summarized By Article).
 * Typical lines: `K13 KIDS SINGLETE( 0-10) 7.00 138.26 967.82`
 */

export type CnetSalesLine = {
  code: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
};

export type CnetSalesReport = {
  reportDate: string | null;
  title: string | null;
  lines: CnetSalesLine[];
  subTotal: number | null;
  tax: number | null;
  discount: number | null;
  grandTotal: number | null;
  /** Sum of parsed line totals (pre-tax). */
  linesSum: number;
  totalUnits: number;
};

const CATEGORY_OR_TOTAL =
  /^(STOCK\s+ITEM|KIDS|LADIES|MEN|WOMEN|BOYS|GIRLS|ACCESSORIES)(\s+Total)?$/i;

const ARTICLE_LINE =
  /^([A-Za-z]+\d+)\s+(.+?)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s*$/;

const MONEY = /([\d,]+\.\d{2})/;

function parseMoney(raw: string): number {
  return Number(raw.replace(/,/g, ""));
}

function parseReportDate(text: string): string | null {
  const m =
    text.match(/at the day of\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/i) ??
    text.match(/filtered by[^\n]*?(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  if (!m) return null;
  const month = m[1]!.padStart(2, "0");
  const day = m[2]!.padStart(2, "0");
  const year = m[3]!;
  return `${year}-${month}-${day}`;
}

/**
 * Extract structured sales from plain text extracted from a CNET PDF.
 */
export function parseCnetSalesPdfText(text: string): CnetSalesReport {
  const reportDate = parseReportDate(text);
  const titleMatch = text.match(
    /Cash Sales Voucher Report[^\n]*/i,
  );
  const lines: CnetSalesLine[] = [];
  let subTotal: number | null = null;
  let tax: number | null = null;
  let discount: number | null = null;
  let grandTotal: number | null = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    const lower = line.toLowerCase();
    if (lower.startsWith("sub total") || lower.startsWith("subtotal")) {
      const m = line.match(MONEY);
      if (m) subTotal = parseMoney(m[1]!);
      continue;
    }
    if (lower.startsWith("total tax") || lower.startsWith("tax")) {
      const m = line.match(MONEY);
      if (m) tax = parseMoney(m[1]!);
      continue;
    }
    if (lower.startsWith("discount")) {
      const m = line.match(MONEY);
      if (m) discount = parseMoney(m[1]!);
      continue;
    }
    if (lower.startsWith("grand total")) {
      const m = line.match(MONEY);
      if (m) grandTotal = parseMoney(m[1]!);
      continue;
    }
    if (
      CATEGORY_OR_TOTAL.test(line) ||
      /Total$/i.test(line) ||
      lower.includes("catagory") ||
      lower.includes("category") ||
      lower.startsWith("erp software") ||
      lower.startsWith("add. charge") ||
      lower.startsWith("--")
    ) {
      continue;
    }

    const match = line.match(ARTICLE_LINE);
    if (!match) continue;

    const code = match[1]!.trim();
    const name = match[2]!.trim();
    const quantity = parseMoney(match[3]!);
    const unitPrice = parseMoney(match[4]!);
    const lineTotal = parseMoney(match[5]!);

    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    if (!Number.isFinite(unitPrice) || unitPrice < 0) continue;

    lines.push({
      code,
      name,
      quantity: Math.round(quantity),
      unitPrice,
      lineTotal: Number.isFinite(lineTotal) ? lineTotal : unitPrice * quantity,
    });
  }

  const linesSum = lines.reduce((s, l) => s + l.lineTotal, 0);
  const totalUnits = lines.reduce((s, l) => s + l.quantity, 0);

  return {
    reportDate,
    title: titleMatch?.[0]?.trim() ?? null,
    lines,
    subTotal,
    tax,
    discount,
    grandTotal,
    linesSum: Math.round(linesSum * 100) / 100,
    totalUnits,
  };
}

/** Receipt tag used so one PDF day groups into a single multi-item sale. */
export function cnetExternalReceipt(reportDate: string | null): string {
  if (reportDate) return `CNET-${reportDate}`;
  return `CNET-${new Date().toISOString().slice(0, 10)}`;
}

export function cnetReportToImportLines(report: CnetSalesReport) {
  const receipt = cnetExternalReceipt(report.reportDate);
  const soldAt = report.reportDate
    ? `${report.reportDate}T12:00:00`
    : undefined;

  return report.lines.map((line) => ({
    code: line.code,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    soldAt,
    externalReceipt: receipt,
    paymentMethod: "CASH" as const,
  }));
}

export type CnetReconcileStatus = "ok" | "warn" | "mismatch";

export function reconcileCnetReport(report: CnetSalesReport): {
  status: CnetReconcileStatus;
  delta: number | null;
  message: string;
} {
  if (report.lines.length === 0) {
    return {
      status: "mismatch",
      delta: null,
      message: "No article lines found in this PDF.",
    };
  }
  if (report.subTotal == null) {
    return {
      status: "warn",
      delta: null,
      message: `Parsed ${report.lines.length} lines · ${formatNum(report.linesSum)} (no Sub Total in PDF).`,
    };
  }
  const delta = Math.round((report.linesSum - report.subTotal) * 100) / 100;
  if (Math.abs(delta) <= 0.05) {
    return {
      status: "ok",
      delta: 0,
      message: `Lines match PDF Sub Total ${formatNum(report.subTotal)}.`,
    };
  }
  if (Math.abs(delta) <= 1) {
    return {
      status: "warn",
      delta,
      message: `Near match: lines ${formatNum(report.linesSum)} vs Sub Total ${formatNum(report.subTotal)} (Δ ${formatNum(delta)}).`,
    };
  }
  return {
    status: "mismatch",
    delta,
    message: `Mismatch: lines ${formatNum(report.linesSum)} vs Sub Total ${formatNum(report.subTotal)} (Δ ${formatNum(delta)}).`,
  };
}

function formatNum(n: number) {
  return n.toLocaleString("en-ET", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
