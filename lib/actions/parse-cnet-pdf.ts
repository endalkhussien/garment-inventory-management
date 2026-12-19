"use server";

import { extractText } from "unpdf";

import {
  parseCnetSalesPdfText,
  reconcileCnetReport,
  cnetReportToImportLines,
  type CnetSalesReport,
} from "@/lib/parsers/cnet-sales-pdf";
import { authorize } from "@/lib/rbac";

/** Reject PDFs larger than this (base64 adds ~33%). */
const MAX_PDF_BASE64_CHARS = 15 * 1024 * 1024;

export type ParseCnetPdfResult =
  | {
      success: true;
      report: CnetSalesReport;
      reconcile: ReturnType<typeof reconcileCnetReport>;
      lines: ReturnType<typeof cnetReportToImportLines>;
    }
  | { success: false; error: string };

function base64ToUint8Array(base64: string): Uint8Array {
  const normalized = base64.includes(",")
    ? base64.slice(base64.indexOf(",") + 1)
    : base64;
  const binary = Buffer.from(normalized, "base64");
  return new Uint8Array(binary);
}

/**
 * Extract + parse a CNET Cash Sales Voucher PDF.
 * Pass the file as a base64 string (from FileReader.readAsDataURL / arrayBuffer).
 */
export async function parseCnetSalesPdf(
  base64Pdf: string,
): Promise<ParseCnetPdfResult> {
  const auth = await authorize("sales.import");
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    if (!base64Pdf?.trim()) {
      return { success: false, error: "Empty PDF file." };
    }
    if (base64Pdf.length > MAX_PDF_BASE64_CHARS) {
      return { success: false, error: "PDF is too large (max ~10 MB)." };
    }

    const data = base64ToUint8Array(base64Pdf);
    if (data.byteLength === 0) {
      return { success: false, error: "Empty PDF file." };
    }

    const extracted = await extractText(data, { mergePages: true });
    const text = Array.isArray(extracted.text)
      ? extracted.text.join("\n")
      : extracted.text ?? "";

    if (!text.trim()) {
      return {
        success: false,
        error: "Could not read text from this PDF.",
      };
    }

    const report = parseCnetSalesPdfText(text);
    if (report.lines.length === 0) {
      return {
        success: false,
        error:
          "No CNET article sales lines found. Use a Cash Sales Voucher Report (by Article).",
      };
    }

    return {
      success: true,
      report,
      reconcile: reconcileCnetReport(report),
      lines: cnetReportToImportLines(report),
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to parse PDF.",
    };
  }
}
