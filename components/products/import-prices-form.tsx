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
    if (result.created) parts.push(`Created ${result.created} product(s)`);
    if (result.updated != null) parts.push(`updated ${result.updated} price(s)`);
    const skip =
      result.skipped && result.skipped.length > 0
        ? ` Skipped: ${result.skipped.slice(0, 8).join(", ")}${
            result.skipped.length > 8 ? "…" : ""
          }.`
        : "";
    setOk(`${parts.join(" · ") || "Done"}.${skip}`);
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label>Upload price Excel (fiker waga)</Label>
        <p className="text-xs text-muted">
          Left = buy / store exit price. Right = shop sell price. With “Create
          missing” on, unknown codes are added to the catalog automatically.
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

      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1 rounded"
          checked={createMissing}
          onChange={(e) => setCreateMissing(e.target.checked)}
        />
        <span>
          <span className="font-medium">Create missing products</span>
          <span className="block text-xs text-muted">
            Adds each unknown code as a product (Kids / Ladies / Male from
            code prefix) with buy &amp; sell prices.
          </span>
        </span>
      </label>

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
        {submitting
          ? "Importing…"
          : createMissing
            ? "Import catalog + prices"
            : "Import prices only"}
      </Button>
    </form>
  );
}
