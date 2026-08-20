"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";

import { importExternalSales } from "@/lib/actions/import-sales";
import { parseCnetSalesPdf } from "@/lib/actions/parse-cnet-pdf";
import { PAYMENT_METHODS } from "@/lib/validations/sales";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatEtb } from "@/lib/format";
import type { CnetSalesReport } from "@/lib/parsers/cnet-sales-pdf";

type BranchOption = { id: string; name: string };

const formSchema = z.object({
  branchId: z.string().min(1),
  note: z.string().optional(),
  csvText: z.string().optional(),
});

type ParsedLine = {
  code: string;
  quantity: number;
  unitPrice?: number;
  soldAt?: string;
  externalReceipt?: string;
  paymentMethod?: (typeof PAYMENT_METHODS)[number];
};

function parsePayment(raw?: string): (typeof PAYMENT_METHODS)[number] | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toUpperCase().replace(/\s+/g, "_");
  if (v === "MOBILE" || v === "MM" || v === "MOBILE_MONEY") return "MOBILE_MONEY";
  if (v === "BANK" || v === "BANK_TRANSFER" || v === "TRANSFER") return "BANK_TRANSFER";
  if (v === "CASH") return "CASH";
  return undefined;
}

/**
 * CSV columns (header optional):
 * code, quantity [, unit_price] [, date] [, receipt] [, payment]
 */
export function parseExternalSalesCsv(text: string): ParsedLine[] {
  const lines: ParsedLine[] = [];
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

    const unitPrice =
      parts[2] && parts[2] !== "" ? Number(parts[2]) : undefined;
    const soldAt = parts[3] && parts[3] !== "" ? parts[3] : undefined;
    const externalReceipt =
      parts[4] && parts[4] !== "" ? parts[4] : undefined;
    const paymentMethod = parsePayment(parts[5]);

    lines.push({
      code,
      quantity: Math.floor(quantity),
      unitPrice:
        unitPrice != null && Number.isFinite(unitPrice) && unitPrice >= 0
          ? unitPrice
          : undefined,
      soldAt,
      externalReceipt,
      paymentMethod,
    });
  }
  return lines;
}

export function previewImportStats(lines: ParsedLine[]) {
  const receiptKeys = new Set<string>();
  let loneLines = 0;
  let totalUnits = 0;
  let revenueEstimate = 0;

  for (const line of lines) {
    totalUnits += line.quantity;
    if (line.unitPrice != null && line.unitPrice > 0) {
      revenueEstimate += line.unitPrice * line.quantity;
    }
    const key = line.externalReceipt?.trim();
    if (key) {
      receiptKeys.add(key);
    } else {
      loneLines += 1;
    }
  }

  return {
    lineCount: lines.length,
    saleCount: receiptKeys.size + loneLines,
    totalUnits,
    revenueEstimate,
    hasPricelessLines: lines.some(
      (l) => l.unitPrice == null || l.unitPrice <= 0,
    ),
  };
}

async function fileToBase64(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Read failed"));
    reader.readAsDataURL(file);
  });
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

export function ImportSalesForm({
  branches,
  lockedBranchId,
  defaultBranchId,
}: {
  branches: BranchOption[];
  lockedBranchId?: string | null;
  defaultBranchId?: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [cnetReport, setCnetReport] = useState<CnetSalesReport | null>(null);
  const [cnetReconcile, setCnetReconcile] = useState<{
    status: "ok" | "warn" | "mismatch";
    delta: number | null;
    message: string;
  } | null>(null);
  const [parsedLines, setParsedLines] = useState<ParsedLine[]>([]);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { isSubmitting },
  } = useForm({
    resolver: zodResolver(formSchema),
    defaultValues: {
      branchId: lockedBranchId ?? defaultBranchId ?? branches[0]?.id ?? "",
      note: "",
      csvText: "",
    },
  });

  const csvText = watch("csvText") ?? "";

  const preview = useMemo(() => {
    if (parsedLines.length > 0) return parsedLines;
    if (csvText.trim()) return parseExternalSalesCsv(csvText);
    return [];
  }, [parsedLines, csvText]);

  const stats = useMemo(() => previewImportStats(preview), [preview]);

  function clearCnet() {
    setCnetReport(null);
    setCnetReconcile(null);
    setParsedLines([]);
  }

  async function onFileChange(file: File | null) {
    setError(null);
    setOk(null);
    setFileName(null);
    clearCnet();
    if (!file) return;

    const name = file.name.toLowerCase();
    try {
      if (name.endsWith(".pdf")) {
        setParsing(true);
        const base64 = await fileToBase64(file);
        const result = await parseCnetSalesPdf(base64);
        setParsing(false);
        if (!result.success) {
          setError(result.error);
          return;
        }
        setCnetReport(result.report);
        setCnetReconcile(result.reconcile);
        setParsedLines(result.lines);
        setValue("csvText", "");
        setFileName(file.name);
        if (!watch("note")) {
          setValue(
            "note",
            `CNET POS ${result.report.reportDate ?? file.name}`,
          );
        }
        return;
      }

      if (name.endsWith(".csv") || name.endsWith(".txt")) {
        const text = await file.text();
        setValue("csvText", text);
        setParsedLines([]);
        setFileName(file.name);
        return;
      }
      if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
        const XLSX = await import("xlsx");
        const buffer = await file.arrayBuffer();
        const workbook = XLSX.read(buffer, { type: "array" });
        const sheet = workbook.Sheets[workbook.SheetNames[0]!];
        const csv = XLSX.utils.sheet_to_csv(sheet);
        setValue("csvText", csv);
        setParsedLines([]);
        setFileName(file.name);
        return;
      }
      setError("Use .pdf (CNET), .csv, .xlsx, or .xls");
    } catch {
      setParsing(false);
      setError("Could not read file.");
    }
  }

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    setOk(null);
    const lines =
      parsedLines.length > 0
        ? parsedLines
        : parseExternalSalesCsv(values.csvText ?? "");
    if (lines.length === 0) {
      setError(
        "No valid lines. Upload a CNET PDF or use: code,quantity[,unit_price][,date][,receipt][,payment]",
      );
      return;
    }

    const result = await importExternalSales({
      branchId: values.branchId,
      note:
        values.note ||
        (fileName ? `Bulk sales ${fileName}` : "External POS import"),
      lines: lines.map((l) => ({
        code: l.code,
        quantity: l.quantity,
        unitPrice: l.unitPrice ?? null,
        soldAt: l.soldAt ?? null,
        externalReceipt: l.externalReceipt ?? null,
        paymentMethod: l.paymentMethod ?? "CASH",
      })),
    });

    if (!result.success) {
      setError(result.error ?? "Import failed.");
      return;
    }

    const skip =
      result.skipped && result.skipped.length > 0
        ? ` Skipped: ${result.skipped.slice(0, 6).join(", ")}.`
        : "";
    const linesNote =
      result.lineCount != null && result.lineCount !== result.imported
        ? ` (${result.lineCount} lines)`
        : "";

    let reconcileNote = "";
    if (cnetReport?.subTotal != null && result.totalRevenue != null) {
      const delta =
        Math.round((result.totalRevenue - cnetReport.subTotal) * 100) / 100;
      reconcileNote =
        Math.abs(delta) <= 0.05
          ? ` Reconciled with PDF Sub Total ${formatEtb(cnetReport.subTotal)}.`
          : ` Imported ${formatEtb(result.totalRevenue)} vs PDF Sub Total ${formatEtb(cnetReport.subTotal)} (Δ ${formatEtb(delta)}).`;
    }

    setOk(
      `Imported ${result.imported} sale${result.imported === 1 ? "" : "s"}${linesNote}${
        result.totalRevenue != null
          ? ` · ${formatEtb(result.totalRevenue)}`
          : ""
      }. Stock deducted.${reconcileNote}${skip}`,
    );
    router.refresh();
  });

  const reconcileColor =
    cnetReconcile?.status === "ok"
      ? "text-success"
      : cnetReconcile?.status === "warn"
        ? "text-warning"
        : "text-danger";

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {!lockedBranchId && (
        <div className="space-y-2">
          <Label>Shop</Label>
          <Select {...register("branchId")}>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
      )}

      <div className="space-y-2">
        <Label>Upload CNET PDF, CSV, or Excel</Label>
        <Input
          type="file"
          accept=".pdf,.csv,.xlsx,.xls,application/pdf,text/csv"
          onChange={(e) => {
            void onFileChange(e.target.files?.[0] ?? null);
          }}
        />
        {parsing && (
          <p className="text-xs text-muted">Reading CNET PDF…</p>
        )}
        {fileName && !parsing && (
          <p className="text-xs text-success">Loaded: {fileName}</p>
        )}
      </div>

      {cnetReport && cnetReconcile && (
        <div className="space-y-1 rounded-xl border border-border bg-page/60 px-3 py-2 text-xs">
          <p className="font-medium text-[#0F1B33]">
            CNET report
            {cnetReport.reportDate ? ` · ${cnetReport.reportDate}` : ""}
          </p>
          <p className="text-muted">
            {cnetReport.lines.length} articles · {cnetReport.totalUnits} units
            {cnetReport.subTotal != null
              ? ` · Sub Total ${formatEtb(cnetReport.subTotal)}`
              : ""}
            {cnetReport.tax != null ? ` · Tax ${formatEtb(cnetReport.tax)}` : ""}
            {cnetReport.grandTotal != null
              ? ` · Grand Total ${formatEtb(cnetReport.grandTotal)}`
              : ""}
          </p>
          <p className={reconcileColor}>{cnetReconcile.message}</p>
          <p className="text-muted">
            Import uses pre-tax article totals (Sub Total). Grand Total includes
            VAT for reference only.
          </p>
        </div>
      )}

      <div className="space-y-2">
        <Label>Or paste CSV</Label>
        <p className="text-xs text-muted">
          Columns:{" "}
          <code className="text-secondary">
            code, quantity [, unit_price] [, date] [, receipt] [, payment]
          </code>
          . Prefer CNET PDF for daily shop POS exports.
        </p>
        <Textarea
          rows={6}
          className="font-mono text-xs"
          {...register("csvText", {
            onChange: () => {
              clearCnet();
            },
          })}
        />
      </div>

      <div className="space-y-2">
        <Label>Batch note (optional)</Label>
        <Input {...register("note")} placeholder="Daily POS export" />
      </div>

      {preview.length > 0 && (
        <div className="rounded-xl border border-border bg-page/60 px-3 py-2 text-xs text-muted">
          <p className="font-medium text-[#0F1B33]">
            Ready: {stats.saleCount} sale{stats.saleCount === 1 ? "" : "s"} ·{" "}
            {stats.lineCount} line{stats.lineCount === 1 ? "" : "s"} ·{" "}
            {stats.totalUnits} unit{stats.totalUnits === 1 ? "" : "s"}
          </p>
          <p className="mt-0.5">
            Revenue estimate:{" "}
            {stats.revenueEstimate > 0
              ? formatEtb(stats.revenueEstimate)
              : "—"}
            {stats.hasPricelessLines
              ? " (missing unit prices use product sell price on import)"
              : ""}
            {cnetReport?.subTotal != null && stats.revenueEstimate > 0
              ? Math.abs(stats.revenueEstimate - cnetReport.subTotal) <= 0.05
                ? " · matches PDF Sub Total"
                : ` · PDF Sub Total ${formatEtb(cnetReport.subTotal)}`
              : ""}
          </p>
        </div>
      )}
      {error && <p className="text-sm text-danger">{error}</p>}
      {ok && <p className="text-sm text-success">{ok}</p>}

      <Button
        type="submit"
        disabled={isSubmitting || parsing || branches.length === 0}
      >
        {isSubmitting ? "Importing..." : "Import bulk sales"}
      </Button>
    </form>
  );
}
