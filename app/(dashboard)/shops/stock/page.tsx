import Link from "next/link";

import { hrefWithQuery } from "@/components/filters/category-filter-chips";
import { ShopAddQtyEditor } from "@/components/shops/shop-add-qty-editor";
import { ShopReorderEditor } from "@/components/shops/shop-reorder-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { businessDayKey } from "@/lib/business-time";
import { formatEtb } from "@/lib/format";
import { isAdministrator } from "@/lib/permissions";
import { requirePermission } from "@/lib/rbac";
import {
  FAST_SHARE,
  REORDER_COVER_DAYS,
  SLOW_COVER_DAYS,
  TARGET_COVER_DAYS,
  sortRows,
  type MovementClass,
  type StockInsightRow,
  type StockStatus,
} from "@/lib/stock-insights";
import { PERIOD_DAYS, loadStockView, summarize, trendLabel, type StockViewParams } from "@/lib/stock-view";

const PAGE_SIZE = 100;

const STATUS_BADGE: Record<StockStatus, { label: string; variant: "danger" | "warning" | "success" }> = {
  out: { label: "Out", variant: "danger" },
  low: { label: "Low", variant: "warning" },
  ok: { label: "OK", variant: "success" },
};

const MOVEMENT_BADGE: Record<MovementClass, { label: string; variant: "success" | "secondary" | "warning" } | null> = {
  fast: { label: "Fast", variant: "success" },
  normal: { label: "Normal", variant: "secondary" },
  slow: { label: "Slow", variant: "warning" },
  idle: null,
};

function cover(r: StockInsightRow) {
  if (r.daysOfCover === null) return "—";
  if (r.daysOfCover > 365) return "> 1 yr";
  return `${Math.round(r.daysOfCover)} d`;
}

export default async function ShopStockPage({ searchParams }: { searchParams?: StockViewParams }) {
  const session = await requirePermission("stock.view");
  const view = await loadStockView(session, searchParams);
  const { shopOnly, canSeeCost, shops, categories, branchId, days, filtered, inScope } = view;
  const canEdit = shopOnly || isAdministrator(session.user.role.name);
  const showShop = !shopOnly && !branchId;

  const summary = summarize(inScope);
  const soldTrend = trendLabel(summary.sold, summary.soldPrevious);

  const page = Math.max(1, Number(searchParams?.page) || 1);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const rows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const current = {
    branchId: shopOnly ? undefined : branchId,
    category: view.categoryId,
    status: view.status,
    movement: view.movement,
    q: view.q || undefined,
    sort: view.sort === "urgent" ? undefined : view.sort,
    days: days === 30 ? undefined : String(days),
  };
  const href = (patch: Record<string, string | undefined>) =>
    hrefWithQuery("/shops/stock", current, { page: undefined, ...patch });
  const exportHref = hrefWithQuery("/api/export/stock", current, {});

  const reorderNow = sortRows(inScope.filter((r) => r.suggestedOrder > 0), "urgent").slice(0, 6);
  const fastest = inScope.filter((r) => r.sold > 0).sort((a, b) => b.sold - a.sold).slice(0, 6);
  const tiedUp = inScope
    .filter((r) => r.movement === "slow")
    .sort((a, b) => b.valueAtPrice - a.valueAtPrice)
    .slice(0, 6);

  const label = (r: StockInsightRow) => `${r.productName} (${r.size}/${r.color})`;
  const shopSuffix = (r: StockInsightRow) => (showShop ? ` · ${r.branchName}` : "");
  const scopeName = shopOnly ? shops[0]?.name : branchId ? shops.find((s) => s.id === branchId)?.name : "All shops";

  const kpi = (title: string, value: string, note: string, link?: string, tone?: string) => {
    const body = (
      <>
        <p className="text-xs font-medium uppercase text-muted">{title}</p>
        <p className={`mt-1 text-xl font-semibold tabular-nums ${tone ?? ""}`}>{value}</p>
        <p className="text-xs text-muted">{note}</p>
      </>
    );
    return (
      <Card key={title} className={link ? "transition-colors hover:border-primary/50" : undefined}>
        {link ? <Link href={link}>{body}</Link> : body}
      </Card>
    );
  };

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div>
          <h1 className="page-title">{shopOnly ? "Stock" : "Shop stock"}</h1>
          <p className="page-subtitle">
            {scopeName} · sales and movement over the last {days} days
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link href="/shops/restock">Restock</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link href="/sales">Direct sale</Link>
          </Button>
          <Button asChild variant="secondary">
            <a href={exportHref}>Export</a>
          </Button>
        </div>
      </div>

      <Card className="space-y-3">
        {!shopOnly && (
          <div className="flex flex-wrap gap-2">
            <Link
              href={href({ branchId: undefined })}
              className={`rounded-lg px-3 py-1.5 text-sm ${!branchId ? "bg-primary text-on-primary" : "bg-page text-muted"}`}
            >
              All shops
            </Link>
            {shops.map((s) => (
              <Link
                key={s.id}
                href={href({ branchId: s.id })}
                className={`rounded-lg px-3 py-1.5 text-sm ${
                  s.id === branchId ? "bg-primary text-on-primary" : "bg-page text-muted"
                }`}
              >
                {s.name}
              </Link>
            ))}
          </div>
        )}
        <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-7 2xl:items-end">
          {current.branchId && <input type="hidden" name="branchId" value={current.branchId} />}
          <div className="space-y-1 sm:col-span-2 lg:col-span-3 2xl:col-span-2">
            <Label htmlFor="q">Search</Label>
            <Input id="q" name="q" defaultValue={view.q} placeholder="Name, code, SKU, size, colour" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="category">Category</Label>
            <Select id="category" name="category" defaultValue={view.categoryId ?? ""}>
              <option value="">All</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="status">Stock</Label>
            <Select id="status" name="status" defaultValue={view.status ?? ""}>
              <option value="">All</option>
              <option value="out">Out of stock</option>
              <option value="low">Low</option>
              <option value="ok">OK</option>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="movement">Movement</Label>
            <Select id="movement" name="movement" defaultValue={view.movement ?? ""}>
              <option value="">All</option>
              <option value="fast">Fast moving</option>
              <option value="slow">Slow moving</option>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="days">Period</Label>
            <Select id="days" name="days" defaultValue={String(days)}>
              {PERIOD_DAYS.map((d) => (
                <option key={d} value={d}>
                  Last {d} days
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="sort">Sort</Label>
            <Select id="sort" name="sort" defaultValue={view.sort}>
              <option value="urgent">Most urgent</option>
              <option value="sold">Most sold</option>
              <option value="value">Highest value</option>
              <option value="cover">Fewest days left</option>
              <option value="name">Name</option>
            </Select>
          </div>
          <div className="flex gap-2 sm:col-span-2 lg:col-span-3 2xl:col-span-7">
            <Button type="submit">Apply</Button>
            <Button asChild variant="secondary">
              <Link href={shopOnly || !branchId ? "/shops/stock" : `/shops/stock?branchId=${branchId}`}>Clear</Link>
            </Button>
          </div>
        </form>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        {kpi("In stock", `${summary.units.toLocaleString()} units`, `${summary.lines} product lines`)}
        {kpi(
          "Stock value",
          formatEtb(canSeeCost ? summary.valueAtCost : summary.valueAtPrice),
          canSeeCost ? `At cost · ${formatEtb(summary.valueAtPrice)} at selling price` : "At selling price",
        )}
        {kpi("Out of stock", String(summary.out), "Lines with nothing left", href({ status: "out", movement: undefined }), summary.out ? "text-danger" : "")}
        {kpi("Low stock", String(summary.low), "At or below the minimum", href({ status: "low", movement: undefined }), summary.low ? "text-warning" : "")}
        {kpi(
          `Sold · ${days} days`,
          `${summary.sold.toLocaleString()} units`,
          `${soldTrend.label} vs the ${days} days before`,
          href({ sort: "sold", status: undefined, movement: undefined }),
          soldTrend.tone === "down" ? "text-danger" : "",
        )}
        {kpi("Stock in / out", `+${summary.inQty.toLocaleString()} / −${summary.outQty.toLocaleString()}`, `Units moved in ${days} days`)}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">Reorder now</h2>
            <Link href={href({ status: undefined, movement: undefined, sort: undefined })} className="text-xs text-secondary hover:underline">
              {summary.toOrder} lines
            </Link>
          </div>
          <ul className="space-y-1.5 text-sm">
            {reorderNow.map((r) => (
              <li key={r.stockId} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">
                  {label(r)}
                  <span className="text-xs text-muted">{shopSuffix(r)}</span>
                </span>
                <span className="shrink-0 text-xs">
                  <span className={r.status === "out" ? "text-danger" : "text-warning"}>{r.quantity} left</span> · order{" "}
                  <span className="font-semibold">{r.suggestedOrder}</span>
                </span>
              </li>
            ))}
            {reorderNow.length === 0 && <li className="text-muted">Nothing needs reordering.</li>}
          </ul>
        </Card>
        <Card className="space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">Fast moving</h2>
            <Link href={href({ movement: "fast", status: undefined, sort: "sold" })} className="text-xs text-secondary hover:underline">
              {summary.fast} lines
            </Link>
          </div>
          <ul className="space-y-1.5 text-sm">
            {fastest.map((r) => (
              <li key={r.stockId} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">
                  {label(r)}
                  <span className="text-xs text-muted">{shopSuffix(r)}</span>
                </span>
                <span className="shrink-0 text-xs">
                  {r.sold} sold · {cover(r)} left
                </span>
              </li>
            ))}
            {fastest.length === 0 && <li className="text-muted">No sales in this period.</li>}
          </ul>
        </Card>
        <Card className="space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">Slow moving · money tied up</h2>
            <Link href={href({ movement: "slow", status: undefined, sort: "value" })} className="text-xs text-secondary hover:underline">
              {summary.slow} lines
            </Link>
          </div>
          <ul className="space-y-1.5 text-sm">
            {tiedUp.map((r) => (
              <li key={r.stockId} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">
                  {label(r)}
                  <span className="text-xs text-muted">{shopSuffix(r)}</span>
                </span>
                <span className="shrink-0 text-xs">
                  {r.quantity} units · {formatEtb(canSeeCost ? r.valueAtCost : r.valueAtPrice)}
                </span>
              </li>
            ))}
            {tiedUp.length === 0 && <li className="text-muted">No slow-moving stock.</li>}
          </ul>
        </Card>
      </div>

      <Card className="overflow-x-auto p-0">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[var(--bg-elevated)] text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-3">Product</th>
              {showShop && <th className="px-3 py-3">Shop</th>}
              <th className="px-3 py-3 text-right">Stock</th>
              <th className="px-3 py-3">Minimum</th>
              <th className="px-3 py-3 text-right" title={`Stock movement over ${days} days`}>
                In / out
              </th>
              <th className="px-3 py-3 text-right">Sold</th>
              <th className="px-3 py-3 text-right" title="How long the stock lasts at the current selling rate">
                Lasts
              </th>
              <th className="px-3 py-3">Last sold</th>
              <th className="px-3 py-3 text-right">{canSeeCost ? "Value (cost)" : "Value"}</th>
              <th className="px-3 py-3">Movement</th>
              <th className="px-3 py-3 text-right" title={`Enough for ${TARGET_COVER_DAYS} days of sales plus the minimum`}>
                Order
              </th>
              {canEdit && <th className="px-3 py-3">Add qty</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const trend = trendLabel(r.sold, r.soldPrevious);
              const badge = MOVEMENT_BADGE[r.movement];
              return (
                <tr key={r.stockId} className="border-t border-border/60 align-top hover:bg-page/50">
                  <td className="px-3 py-2">
                    <span className="font-medium">{r.productName}</span>{" "}
                    <span className="text-muted">
                      {r.size}/{r.color}
                    </span>
                    <div className="text-xs text-muted">
                      <span className="font-mono">{r.code ?? r.sku}</span>
                      {r.code ? <span className="font-mono"> · {r.sku}</span> : null}
                      {r.category ? ` · ${r.category}` : ""}
                    </div>
                  </td>
                  {showShop && <td className="px-3 py-2 text-xs text-muted">{r.branchName}</td>}
                  <td className="px-3 py-2 text-right">
                    <span className="font-semibold tabular-nums">{r.quantity}</span>{" "}
                    <Badge variant={STATUS_BADGE[r.status].variant}>{STATUS_BADGE[r.status].label}</Badge>
                  </td>
                  <td className="px-3 py-2">
                    {canEdit ? <ShopReorderEditor stockId={r.stockId} reorderAt={r.reorderAt} /> : r.reorderAt}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right text-xs tabular-nums">
                    <span className="text-success">+{r.inQty}</span> / <span className="text-danger">−{r.outQty}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    {r.sold}
                    <div
                      className={`text-xs ${
                        trend.tone === "up" ? "text-success" : trend.tone === "down" ? "text-danger" : "text-muted"
                      }`}
                    >
                      {trend.label}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right text-xs tabular-nums">{cover(r)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-muted">
                    {r.lastSoldAt ? businessDayKey(r.lastSoldAt) : "Never"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    {formatEtb(canSeeCost ? r.valueAtCost : r.valueAtPrice)}
                  </td>
                  <td className="px-3 py-2">
                    {badge ? <Badge variant={badge.variant}>{badge.label}</Badge> : <span className="text-xs text-muted">—</span>}
                  </td>
                  <td className="px-3 py-2 text-right font-semibold tabular-nums">
                    {r.suggestedOrder > 0 ? r.suggestedOrder : <span className="font-normal text-muted">—</span>}
                  </td>
                  {canEdit && (
                    <td className="px-3 py-2">
                      <ShopAddQtyEditor variantId={r.variantId} branchId={r.branchId} />
                    </td>
                  )}
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={12} className="px-3 py-6 text-muted">
                  No stock lines for this filter. Use Restock to add stock.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
          <span>
            Page {page} of {totalPages} · {filtered.length} lines
          </span>
          <div className="flex gap-2">
            {page > 1 && (
              <Link className="rounded-lg border border-border px-3 py-1.5 text-secondary" href={hrefWithQuery("/shops/stock", current, { page: String(page - 1) })}>
                Previous
              </Link>
            )}
            {page < totalPages && (
              <Link className="rounded-lg border border-border px-3 py-1.5 text-secondary" href={hrefWithQuery("/shops/stock", current, { page: String(page + 1) })}>
                Next
              </Link>
            )}
          </div>
        </div>
      )}

      <p className="text-xs text-muted">
        Fast moving: the top {Math.round(FAST_SHARE * 100)}% of lines by units sold in the period. Slow moving: in
        stock but not sold in the period, or more than {SLOW_COVER_DAYS} days of stock. Order suggestions appear for
        lines that are out, low or have under {REORDER_COVER_DAYS} days left, and cover {TARGET_COVER_DAYS} days of
        sales plus the minimum.
      </p>
    </div>
  );
}
