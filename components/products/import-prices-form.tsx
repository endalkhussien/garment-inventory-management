"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";

import { importProductPrices } from "@/lib/actions/import-prices";
import { parsePriceSheetArrayBuffer } from "@/lib/parsers/price-sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
      setError("Use an Excel price sheet (.xlsx).");
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const parsed = await parsePriceSheetArrayBuffer(buffer);
      if (parsed.length === 0) {
        setError(
          "No price rows found. Expected columns: code + buy price (left) and code + sell price (right).",
        );
        return;
      }
      setRows(parsed);
      setFileName(file.name);
    } catch {
      setError("Could not read Excel file.");
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setOk(null);
    if (rows.length === 0) {
      setError("Upload a price sheet first.");
      return;
    }
    setSubmitting(true);
    const result = await importProductPrices({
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

    const skip =
      result.skipped && result.skipped.length > 0
        ? ` Skipped: ${result.skipped.slice(0, 8).join(", ")}${
            result.skipped.length > 8 ? "…" : ""
          }.`
        : "";
    setOk(
      `Updated ${result.updated} variant price(s).${skip}`,
    );
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label>Upload price Excel</Label>
        <p className="text-xs text-muted">
          Left: buy / store exit price. Right: shop selling price. Codes must
          match the product catalog (e.g. k13, m78).
        </p>
        <Input
          type="file"
          accept=".xlsx,.xls"
          onChange={(e) => {
            void onFileChange(e.target.files?.[0] ?? null);
          }}
        />
        {fileName && (
          <p className="text-xs text-success">Loaded: {fileName}</p>
        )}
      </div>

      {rows.length > 0 && (
        <div className="rounded-xl border border-border bg-page/60 px-3 py-2 text-xs text-muted">
          <p className="font-medium text-[#0F1B33]">
            Ready: {stats.total} codes · {stats.both} with both prices ·{" "}
            {stats.withBuy} buy · {stats.withSell} sell
          </p>
          <ul className="mt-2 max-h-40 space-y-0.5 overflow-y-auto font-mono">
            {rows.slice(0, 12).map((r) => (
              <li key={r.code}>
                {r.code}
                {r.buyingPrice != null ? ` · buy ${formatEtb(r.buyingPrice)}` : ""}
                {r.sellingPrice != null
                  ? ` · sell ${formatEtb(r.sellingPrice)}`
                  : ""}
              </li>
            ))}
            {rows.length > 12 && (
              <li className="text-muted">…and {rows.length - 12} more</li>
            )}
          </ul>
        </div>
      )}

      {error && <p className="text-sm text-danger">{error}</p>}
      {ok && <p className="text-sm text-success">{ok}</p>}

      <Button type="submit" disabled={submitting || rows.length === 0}>
        {submitting ? "Updating prices…" : "Import prices"}
      </Button>
    </form>
  );
}
