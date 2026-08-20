"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { CheckCircle2, PackagePlus } from "lucide-react";

import { importProductPrices } from "@/lib/actions/import-prices";
import { parsePriceSheetArrayBuffer } from "@/lib/parsers/price-sheet";
import { Button } from "@/components/ui/button";
import {
  FileDropzone,
  ImportPanel,
  ImportStatChips,
} from "@/components/ui/file-dropzone";
import { formatEtb } from "@/lib/format";

type PreviewRow = {
  code: string;
  buyingPrice: number | null;
  sellingPrice: number | null;
};

export function ImportPricesForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [createMissing, setCreateMissing] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const stats = useMemo(() => {
    const withBuy = rows.filter((r) => r.buyingPrice != null).length;
    const withSell = rows.filter((r) => r.sellingPrice != null).length;
    const both = rows.filter(
      (r) => r.buyingPrice != null && r.sellingPrice != null,
    ).length;
    return { withBuy, withSell, both, total: rows.length };
  }, [rows]);

  async function onFileChange(file: File | null) {
    setError(null);
    setOk(null);
    setFileName(null);
    setRows([]);
    if (!file) return;
    const name = file.name.toLowerCase();
    if (!name.endsWith(".xlsx") && !name.endsWith(".xls")) {
      setError("Excel only (.xlsx)");
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const parsed = await parsePriceSheetArrayBuffer(buffer);
      if (parsed.length === 0) {
        setError("No price rows found.");
        return;
      }
      setRows(parsed);
      setFileName(file.name);
    } catch {
      setError("Could not read file.");
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setOk(null);
    if (rows.length === 0) {
      setError("Drop a file first.");
      return;
    }
    setSubmitting(true);
    const result = await importProductPrices({
      createMissing,
      lines: rows.map((r) => ({
        code: r.code,
        buyingPrice: r.buyingPrice,
        sellingPrice: r.sellingPrice,
      })),
    });
    setSubmitting(false);

    if (!result.success) {
      setError(result.error ?? "Import failed.");
      return;
    }

    const parts: string[] = [];
    if (result.created) parts.push(`${result.created} new`);
    if (result.updated != null) parts.push(`${result.updated} updated`);
    setOk(parts.join(" · ") || "Done");
    router.refresh();
  }

  return (
    <ImportPanel title="Prices">
      <form onSubmit={onSubmit} className="space-y-4">
        <FileDropzone
          accept=".xlsx,.xls"
          icon="sheet"
          hint=".xlsx"
          fileName={fileName}
          onFile={(f) => {
            void onFileChange(f);
          }}
        />

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="rounded"
            checked={createMissing}
            onChange={(e) => setCreateMissing(e.target.checked)}
          />
          <PackagePlus className="h-4 w-4 text-muted" aria-hidden />
          <span>Create missing products</span>
        </label>

        {rows.length > 0 && (
          <div className="space-y-2">
            <ImportStatChips
              items={[
                { label: "Codes", value: stats.total },
                { label: "Both", value: stats.both },
                { label: "Buy", value: stats.withBuy },
                { label: "Sell", value: stats.withSell },
              ]}
            />
            <ul className="max-h-36 space-y-0.5 overflow-y-auto rounded-lg border border-border bg-page/50 px-3 py-2 font-mono text-xs text-muted">
              {rows.slice(0, 10).map((r) => (
                <li key={r.code}>
                  {r.code}
                  {r.buyingPrice != null ? ` · ${formatEtb(r.buyingPrice)}` : ""}
                  {r.sellingPrice != null
                    ? ` → ${formatEtb(r.sellingPrice)}`
                    : ""}
                </li>
              ))}
              {rows.length > 10 && <li>…{rows.length - 10} more</li>}
            </ul>
          </div>
        )}

        {error && <p className="text-sm text-danger">{error}</p>}
        {ok && (
          <p className="flex items-center gap-1.5 text-sm text-success">
            <CheckCircle2 className="h-4 w-4" />
            {ok}
          </p>
        )}

        <Button type="submit" disabled={submitting || rows.length === 0}>
          {submitting ? "Importing…" : "Import"}
        </Button>
      </form>
    </ImportPanel>
  );
}
