import type { Session } from "next-auth";

import { isAdministrator, isShopScopedRole, roleHasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import {
  matchesSearch,
  sortRows,
  stockInsights,
  type MovementClass,
  type StockInsightRow,
  type StockSort,
  type StockStatus,
} from "@/lib/stock-insights";

export type StockViewParams = {
  branchId?: string;
  category?: string;
  status?: string;
  movement?: string;
  q?: string;
  sort?: string;
  days?: string;
  page?: string;
};

export const PERIOD_DAYS = [7, 30, 90] as const;
const SORTS: StockSort[] = ["urgent", "sold", "value", "cover", "name"];

/**
 * The stock page's data, limited to what the user may see: shop users get
 * their active shop whatever the URL says; HQ gets one shop or all shops.
 * Shared by the page and its export so both show the same lines.
 */
export async function loadStockView(session: Session, params: StockViewParams = {}) {
  const shopOnly = isShopScopedRole(session.user.role.name);
  const canSeeCost =
    isAdministrator(session.user.role.name) || roleHasPermission(session.user.role.name, "finance.view");

  const [shops, categories] = await Promise.all([
    prisma.branch.findMany({
      where: shopOnly ? { id: session.user.branch?.id ?? "__none__" } : { isActive: true, isShop: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    prisma.productCategory.findMany({
      where: { isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
  ]);

  const branchId = shopOnly
    ? shops[0]?.id
    : params.branchId && shops.some((s) => s.id === params.branchId)
      ? params.branchId
      : undefined;
  const branchIds = branchId ? [branchId] : shops.map((s) => s.id);

  const days = (PERIOD_DAYS as readonly number[]).includes(Number(params.days)) ? Number(params.days) : 30;
  const categoryId = categories.some((c) => c.id === params.category) ? params.category : undefined;
  const status = (["out", "low", "ok"] as const).find((s) => s === params.status) as StockStatus | undefined;
  const movement = (["fast", "slow"] as const).find((m) => m === params.movement) as MovementClass | undefined;
  const sort = SORTS.find((s) => s === params.sort) ?? "urgent";
  const q = (params.q ?? "").trim().slice(0, 100);

  const all = await stockInsights(branchIds, days);
  // Category and search narrow what is looked at; status / movement pick lines within it.
  const inScope = all.filter((r) => (!categoryId || r.categoryId === categoryId) && matchesSearch(r, q));
  const filtered = sortRows(
    inScope.filter((r) => (!status || r.status === status) && (!movement || r.movement === movement)),
    sort,
  );

  return {
    shopOnly,
    canSeeCost,
    shops,
    categories,
    branchId,
    days,
    categoryId,
    status,
    movement,
    sort,
    q,
    inScope,
    filtered,
  };
}

export type StockSummary = {
  lines: number;
  units: number;
  valueAtCost: number;
  valueAtPrice: number;
  out: number;
  low: number;
  fast: number;
  slow: number;
  sold: number;
  soldPrevious: number;
  inQty: number;
  outQty: number;
  toOrder: number;
};

export function summarize(rows: StockInsightRow[]): StockSummary {
  const s: StockSummary = {
    lines: rows.length,
    units: 0,
    valueAtCost: 0,
    valueAtPrice: 0,
    out: 0,
    low: 0,
    fast: 0,
    slow: 0,
    sold: 0,
    soldPrevious: 0,
    inQty: 0,
    outQty: 0,
    toOrder: 0,
  };
  for (const r of rows) {
    s.units += Math.max(0, r.quantity);
    s.valueAtCost += r.valueAtCost;
    s.valueAtPrice += r.valueAtPrice;
    if (r.status === "out") s.out += 1;
    if (r.status === "low") s.low += 1;
    if (r.movement === "fast") s.fast += 1;
    if (r.movement === "slow") s.slow += 1;
    s.sold += r.sold;
    s.soldPrevious += r.soldPrevious;
    s.inQty += r.inQty;
    s.outQty += r.outQty;
    if (r.suggestedOrder > 0) s.toOrder += 1;
  }
  s.valueAtCost = Math.round(s.valueAtCost * 100) / 100;
  s.valueAtPrice = Math.round(s.valueAtPrice * 100) / 100;
  return s;
}

/** "+25%", "−10%", "new" or "—" comparing this period with the one before. */
export function trendLabel(now: number, before: number): { label: string; tone: "up" | "down" | "flat" } {
  if (before <= 0 && now <= 0) return { label: "—", tone: "flat" };
  if (before <= 0) return { label: "new", tone: "up" };
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return { label: "0%", tone: "flat" };
  return { label: `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`, tone: pct > 0 ? "up" : "down" };
}
