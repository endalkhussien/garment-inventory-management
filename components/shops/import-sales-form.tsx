"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { CheckCircle2 } from "lucide-react";

import { importExternalSales } from "@/lib/actions/import-sales";
import { parseCnetSalesPdf } from "@/lib/actions/parse-cnet-pdf";
import { PAYMENT_METHODS } from "@/lib/validations/sales";
import { Button } from "@/components/ui/button";
import {
  FileDropzone,
  ImportPanel,
  ImportStatChips,
} from "@/components/ui/file-dropzone";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { formatEtb } from "@/lib/format";
import type { CnetSalesReport } from "@/lib/parsers/cnet-sales-pdf";

type BranchOption = { id: string; name: string };

const formSchema = z.object({
  branchId: z.string().min(1),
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
    if (key) receiptKeys.add(key);
    else loneLines += 1;
  }

  return {
    lineCount: lines.length,
    saleCount: receiptKeys.size + loneLines,
    totalUnits,
    revenueEstimate,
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
  const [parsedLines, setParsedLines] = useState<ParsedLine[]>([]);

  const {
    register,
    handleSubmit,
    formState: { isSubmitting },
  } = useForm({
    resolver: zodResolver(formSchema),
    defaultValues: {
      branchId: lockedBranchId ?? defaultBranchId ?? branches[0]?.id ?? "",
    },
  });

  const stats = useMemo(
    () => previewImportStats(parsedLines),
    [parsedLines],
  );

  async function onFileChange(file: File | null) {
    setError(null);
    setOk(null);
    setFileName(null);
    setCnetReport(null);
    setParsedLines([]);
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
        setParsedLines(result.lines);
        setFileName(file.name);
        return;
      }

      if (name.endsWith(".csv") || name.endsWith(".txt")) {
        const text = await file.text();
        setParsedLines(parseExternalSalesCsv(text));
        setFileName(file.name);
        return;
      }
      if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
        const XLSX = await import("xlsx");
        const buffer = await file.arrayBuffer();
        const workbook = XLSX.read(buffer, { type: "array" });
        const sheet = workbook.Sheets[workbook.SheetNames[0]!];
        const csv = XLSX.utils.sheet_to_csv(sheet);
        setParsedLines(parseExternalSalesCsv(csv));
        setFileName(file.name);
        return;
      }
      setError("PDF, Excel, or CSV");
    } catch {
      setParsing(false);
      setError("Could not read file.");
    }
  }

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    setOk(null);
    if (parsedLines.length === 0) {
      setError("Drop a sales file first.");
      return;
    }

    const result = await importExternalSales({
      branchId: values.branchId,
      note: fileName
        ? `POS ${fileName}`
        : cnetReport?.reportDate
          ? `CNET ${cnetReport.reportDate}`
          : "POS import",
      lines: parsedLines.map((l) => ({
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

    setOk(
      `${result.imported} sale(s)${
        result.totalRevenue != null
          ? ` · ${formatEtb(result.totalRevenue)}`
          : ""
      }${
        result.duplicates?.length
          ? ` · ${result.duplicates.length} receipt(s) already imported, skipped`
          : ""
      }`,
    );
    router.refresh();
  });

  return (
    <ImportPanel title="Sales">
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

        <FileDropzone
          accept=".pdf,.csv,.xlsx,.xls,application/pdf,text/csv"
          icon="pdf"
          hint="CNET PDF · Excel · CSV"
          fileName={fileName}
          disabled={parsing}
          onFile={(f) => {
            void onFileChange(f);
          }}
        />

        {parsing && <p className="text-xs text-muted">Reading…</p>}

        {parsedLines.length > 0 && (
          <ImportStatChips
            items={[
              { label: "Sales", value: stats.saleCount },
              { label: "Lines", value: stats.lineCount },
              { label: "Units", value: stats.totalUnits },
              {
                label: "Total",
                value:
                  stats.revenueEstimate > 0
                    ? formatEtb(stats.revenueEstimate)
                    : "—",
              },
              ...(cnetReport?.subTotal != null
                ? [
                    {
                      label: "PDF",
                      value: formatEtb(cnetReport.subTotal),
                    },
                  ]
                : []),
            ]}
          />
        )}

        {error && <p className="text-sm text-danger">{error}</p>}
        {ok && (
          <p className="flex items-center gap-1.5 text-sm text-success">
            <CheckCircle2 className="h-4 w-4" />
            {ok}
          </p>
        )}

        <Button
          type="submit"
          disabled={isSubmitting || parsing || parsedLines.length === 0}
        >
          {isSubmitting ? "Importing…" : "Import"}
        </Button>
      </form>
    </ImportPanel>
  );
}
