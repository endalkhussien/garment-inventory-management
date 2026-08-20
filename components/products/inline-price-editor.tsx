"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  updateVariantBuyPrice,
  updateVariantSellPrice,
} from "@/lib/actions/import-prices";
import { Input } from "@/components/ui/input";

export function InlinePriceEditor({
  variantId,
  value,
  kind,
}: {
  variantId: string;
  value: number;
  kind: "buy" | "sell";
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(String(value));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const n = Number(draft);
    if (!Number.isFinite(n) || n < 0) {
      setError("Invalid");
      return;
    }
    if (n === value) return;
    setSaving(true);
    setError(null);
    const result =
      kind === "sell"
        ? await updateVariantSellPrice({ variantId, sellingPrice: n })
        : await updateVariantBuyPrice({ variantId, buyingPrice: n });
    setSaving(false);
    if (!result.success) {
      setError(result.error ?? "Failed");
      setDraft(String(value));
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-0.5">
      <Input
        type="number"
        step="0.01"
        min="0"
        className="h-8 w-[6.5rem] font-data text-xs tabular-nums"
        value={draft}
        disabled={saving}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          void save();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.currentTarget.blur();
          }
        }}
        aria-label={kind === "sell" ? "Selling price" : "Buying price"}
      />
      {error && <span className="text-[10px] text-danger">{error}</span>}
    </div>
  );
}
