"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { createSale } from "@/lib/actions/sales";
import { formatEtb } from "@/lib/format";
import type { SellableProduct } from "@/lib/product-search";
import {
  PAYMENT_METHODS,
  paymentMethodLabels,
  saleSchema,
  type SaleInput,
} from "@/lib/validations/sales";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

const SEARCH_DELAY_MS = 200;

async function fetchProducts(q: string, branchId: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ q, branchId });
  const res = await fetch(`/api/sales/products?${params}`, { signal, cache: "no-store" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? "Search failed.");
  }
  return ((await res.json()) as { results: SellableProduct[] }).results;
}

/** The single result to pick straight away (a scanned barcode or an exact code). */
function autoPick(results: SellableProduct[]) {
  const exact = results.filter((r) => r.exact);
  if (exact.length === 1) return exact[0];
  if (results.length === 1) return results[0];
  return null;
}

export function PosSaleForm({
  branches,
  defaultBranchId,
}: {
  branches: { id: string; name: string }[];
  defaultBranchId?: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SellableProduct[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState<SellableProduct | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setFocus,
    reset,
    formState: { isSubmitting },
  } = useForm<SaleInput>({
    resolver: zodResolver(saleSchema),
    defaultValues: {
      branchId: defaultBranchId ?? branches[0]?.id ?? "",
      variantId: "",
      quantity: 1,
      unitPrice: 0,
      paymentMethod: "CASH",
      customerName: "",
    },
  });

  const branchId = watch("branchId");
  const quantity = watch("quantity") || 0;
  const unitPrice = watch("unitPrice") || 0;

  const runSearch = useCallback(
    async (q: string) => {
      abortRef.current?.abort();
      if (!q.trim() || !branchId) {
        setResults([]);
        setSearching(false);
        return [];
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setSearching(true);
      setSearchError(null);
      try {
        const found = await fetchProducts(q, branchId, controller.signal);
        setResults(found);
        setActive(0);
        setOpen(true);
        return found;
      } catch (e) {
        if ((e as Error).name !== "AbortError") setSearchError((e as Error).message);
        return [];
      } finally {
        if (abortRef.current === controller) setSearching(false);
      }
    },
    [branchId],
  );

  // Search as the user types, a moment after they stop.
  useEffect(() => {
    if (selected) return;
    const timer = setTimeout(() => void runSearch(query), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query, runSearch, selected]);

  function choose(product: SellableProduct) {
    if (product.stock <= 0) return;
    setSelected(product);
    setValue("variantId", product.id, { shouldValidate: true });
    setValue("unitPrice", product.price);
    setValue("quantity", 1);
    setOpen(false);
    setError(null);
    setTimeout(() => setFocus("quantity"), 0);
  }

  function clearSelection() {
    setSelected(null);
    setValue("variantId", "");
    setValue("unitPrice", 0);
    setQuery("");
    setResults([]);
    setTimeout(() => searchRef.current?.focus(), 0);
  }

  async function onSearchKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Escape") {
      setOpen(false);
    } else if (e.key === "Enter") {
      // Never submit the sale from the search box.
      e.preventDefault();
      if (open && results[active] && results[active].stock > 0 && !searching) {
        choose(results[active]);
        return;
      }
      // A barcode scanner types the code then Enter: search now and pick a single match.
      const found = await runSearch(query);
      const pick = autoPick(found);
      if (pick && pick.stock > 0) choose(pick);
    }
  }

  // A different shop means different stock: start over.
  useEffect(() => {
    setSelected(null);
    setValue("variantId", "");
    setResults([]);
  }, [branchId, setValue]);

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    setReceipt(null);
    const result = await createSale(values);
    if (!result.success) {
      setError(result.error ?? "Sale failed");
      return;
    }
    setReceipt(result.id ?? "ok");
    reset({ ...values, variantId: "", quantity: 1, unitPrice: 0, customerName: "" });
    clearSelection();
    router.refresh();
  });

  const tooMany = selected ? quantity > selected.stock : false;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        {branches.length > 1 ? (
          <div className="space-y-2">
            <Label htmlFor="sale-shop">Shop</Label>
            <Select id="sale-shop" {...register("branchId")}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </div>
        ) : (
          <input type="hidden" {...register("branchId")} />
        )}

        <div className="relative space-y-2 md:col-span-2">
          <Label htmlFor="product-search">Product</Label>
          <input type="hidden" {...register("variantId")} />
          {selected ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-[var(--surface-container-low)] px-3 py-2">
              <div className="min-w-0">
                <p className="font-medium">
                  {selected.name} · {selected.size}/{selected.color}
                </p>
                <p className="text-xs text-muted">
                  <span className="font-mono">{selected.sku}</span>
                  {selected.code ? ` · code ${selected.code}` : ""}
                  {selected.category ? ` · ${selected.category}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Badge variant={selected.stock <= 3 ? "warning" : "success"}>{selected.stock} in stock</Badge>
                <span className="font-semibold tabular-nums">{formatEtb(selected.price)}</span>
                <Button type="button" size="sm" variant="secondary" onClick={clearSelection}>
                  Change
                </Button>
              </div>
            </div>
          ) : (
            <>
              <Input
                id="product-search"
                ref={searchRef}
                autoFocus
                autoComplete="off"
                role="combobox"
                aria-expanded={open}
                aria-controls="product-results"
                aria-activedescendant={open && results[active] ? `product-${results[active].id}` : undefined}
                placeholder="Search name, code or SKU, or scan a barcode"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setOpen(true);
                }}
                onFocus={() => results.length > 0 && setOpen(true)}
                onBlur={() => setTimeout(() => setOpen(false), 150)}
                onKeyDown={onSearchKey}
              />
              <p className="text-xs text-muted">
                {searching
                  ? "Searching..."
                  : searchError
                    ? searchError
                    : "Type part of a name, code, SKU, size or colour. Use ↑ ↓ and Enter to pick."}
              </p>
              {open && query.trim() && !searching && (
                <ul
                  id="product-results"
                  role="listbox"
                  className="absolute z-20 mt-1 max-h-80 w-full overflow-y-auto rounded-lg border border-border bg-[var(--bg-elevated)] shadow-lg"
                >
                  {results.map((r, i) => (
                    <li
                      key={r.id}
                      id={`product-${r.id}`}
                      role="option"
                      aria-selected={i === active}
                      aria-disabled={r.stock <= 0}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        choose(r);
                      }}
                      onMouseEnter={() => setActive(i)}
                      className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm ${
                        i === active ? "bg-[var(--surface-container)]" : ""
                      } ${r.stock <= 0 ? "cursor-not-allowed opacity-50" : ""}`}
                    >
                      <span className="min-w-0">
                        <span className="font-medium">{r.name}</span> · {r.size}/{r.color}
                        <span className="block text-xs text-muted">
                          <span className="font-mono">{r.sku}</span>
                          {r.code ? ` · ${r.code}` : ""}
                          {r.category ? ` · ${r.category}` : ""}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        {r.stock > 0 ? (
                          <Badge variant={r.stock <= 3 ? "warning" : "success"}>{r.stock} in stock</Badge>
                        ) : (
                          <Badge variant="danger">Out of stock</Badge>
                        )}
                        <span className="w-24 text-right font-semibold tabular-nums">{formatEtb(r.price)}</span>
                      </span>
                    </li>
                  ))}
                  {results.length === 0 && <li className="px-3 py-2 text-sm text-muted">No sellable product matches.</li>}
                  {results.length >= 25 && (
                    <li className="px-3 py-2 text-xs text-muted">Showing the first 25. Type more to narrow it down.</li>
                  )}
                </ul>
              )}
            </>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="sale-quantity">Quantity</Label>
          <Input
            id="sale-quantity"
            type="number"
            min={1}
            max={selected?.stock}
            {...register("quantity", { valueAsNumber: true })}
          />
          {tooMany && <p className="text-xs text-danger">Only {selected?.stock} in stock at this shop.</p>}
        </div>
        <div className="space-y-2">
          <Label>Unit price (set by HQ)</Label>
          <input type="hidden" {...register("unitPrice", { valueAsNumber: true })} />
          <p className="flex h-10 items-center rounded-md border border-border bg-[var(--surface-container-low)] px-3 text-sm font-medium">
            {selected ? formatEtb(unitPrice) : "—"}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="sale-payment">Payment</Label>
          <Select id="sale-payment" {...register("paymentMethod")}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {paymentMethodLabels[m]}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="sale-customer">Customer name (optional)</Label>
          <Input id="sale-customer" {...register("customerName")} placeholder="Leave blank for walk-in" />
        </div>
      </div>

      <p className="text-sm">
        Total:{" "}
        <span className="font-semibold text-primary">{formatEtb(selected ? quantity * unitPrice : 0)}</span>
      </p>

      {error && <p className="text-sm text-danger">{error}</p>}
      {receipt && (
        <p className="text-sm text-success">
          Sale saved.{" "}
          <a className="text-secondary underline" href={`/sales/${receipt}`}>
            View receipt
          </a>
        </p>
      )}

      <Button type="submit" className="w-full sm:w-auto" disabled={isSubmitting || !selected || tooMany}>
        {isSubmitting ? "Processing..." : "Complete sale"}
      </Button>
    </form>
  );
}
