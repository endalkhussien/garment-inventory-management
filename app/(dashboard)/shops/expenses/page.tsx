import Link from "next/link";

import { ExpenseForm } from "@/components/shops/expense-form";
import { VoidExpenseButton } from "@/components/shops/void-expense-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { businessDayKey, startOfBusinessDay, startOfBusinessMonth } from "@/lib/business-time";
import { expenseListWhere, parseExpenseFilters, type ExpenseFilterParams } from "@/lib/expense-filters";
import { expensesByBranchAndCategory } from "@/lib/expense-metrics";
import { formatEtb } from "@/lib/format";
import { isShopScopedRole } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/rbac";
import {
  expenseCategories,
  expenseCategoryLabels,
  type ExpenseCategoryName,
} from "@/lib/validations/expenses";

const LIST_LIMIT = 300;

export default async function ExpensesPage({ searchParams }: { searchParams?: ExpenseFilterParams }) {
  const session = await requirePermission("expenses.manage");
  const shopUser = isShopScopedRole(session.user.role.name);

  const shops = await prisma.branch.findMany({
    where: shopUser ? { id: session.user.branch?.id ?? "__none__" } : { isShop: true, isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const f = parseExpenseFilters(
    session,
    shops.map((s) => s.id),
    searchParams,
  );
  const shopName = new Map(shops.map((s) => [s.id, s.name]));

  const [cells, list, accounts] = await Promise.all([
    expensesByBranchAndCategory(f.metrics),
    prisma.expense.findMany({
      where: expenseListWhere(f),
      include: {
        branch: { select: { name: true } },
        createdBy: { select: { name: true, username: true } },
        voidedBy: { select: { name: true, username: true } },
        moneyAccount: { select: { name: true } },
      },
      orderBy: [{ expenseDate: "desc" }, { createdAt: "desc" }],
      take: LIST_LIMIT + 1,
    }),
    prisma.moneyAccount.findMany({
      where: {
        isActive: true,
        OR: [{ branchId: null }, { branchId: { in: shops.map((s) => s.id) } }],
      },
      select: { id: true, name: true, branchId: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const total = cells.reduce((s, c) => s + c.amount, 0);
  const count = cells.reduce((s, c) => s + c.count, 0);
  const byCategory = new Map<ExpenseCategoryName, number>();
  const byShop = new Map<string, number>();
  for (const c of cells) {
    byCategory.set(c.category, (byCategory.get(c.category) ?? 0) + c.amount);
    byShop.set(c.branchId, (byShop.get(c.branchId) ?? 0) + c.amount);
  }
  const usedCategories = expenseCategories.filter((c) => byCategory.has(c));
  const topCategory = Array.from(byCategory.entries()).sort((a, b) => b[1] - a[1])[0];
  const days =
    Math.round((f.metrics.to!.getTime() - f.metrics.from.getTime()) / 86_400_000) || 1;
  const cell = (branchId: string, category: string) =>
    cells.find((c) => c.branchId === branchId && c.category === category)?.amount ?? 0;

  const today = businessDayKey(new Date());
  const monthStart = businessDayKey(startOfBusinessMonth());
  const lastMonthEnd = businessDayKey(new Date(startOfBusinessMonth().getTime() - 12 * 3600_000));
  const lastMonthStart = lastMonthEnd.slice(0, 8) + "01";
  const query = (patch: Partial<Record<keyof ExpenseFilterParams, string | undefined>>) => {
    const p = new URLSearchParams();
    const merged = {
      from: f.fromKey,
      to: f.toKey,
      shop: f.shopId,
      category: f.category,
      voided: f.includeVoided ? "1" : undefined,
      ...patch,
    };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    return p.toString();
  };
  const presets = [
    { label: "This month", from: monthStart, to: today },
    { label: "Last month", from: lastMonthStart, to: lastMonthEnd },
    { label: "Last 90 days", from: businessDayKey(startOfBusinessDay(89)), to: today },
  ];
  const consolidated = !shopUser && !f.shopId && shops.length > 1;
  const scopeLabel = shopUser ? shops[0]?.name ?? "Your shop" : f.shopId ? shopName.get(f.shopId) : "All shops";

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div>
          <h1 className="page-title">Expenses</h1>
          <p className="page-subtitle">
            {scopeLabel} · {f.fromKey} to {f.toKey}
            {f.category ? ` · ${expenseCategoryLabels[f.category]}` : ""}
          </p>
        </div>
        <Button asChild variant="secondary">
          <a href={`/api/export/expenses?${query({})}`}>Export</a>
        </Button>
      </div>

      <Card className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <Link
              key={p.label}
              href={`/shops/expenses?${query({ from: p.from, to: p.to })}`}
              className={`rounded-lg px-3 py-1.5 text-sm ${
                f.fromKey === p.from && f.toKey === p.to ? "bg-primary text-on-primary" : "bg-page text-muted"
              }`}
            >
              {p.label}
            </Link>
          ))}
        </div>
        <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 lg:items-end">
          <div className="space-y-1">
            <Label htmlFor="from">From</Label>
            <Input id="from" name="from" type="date" defaultValue={f.fromKey} max={today} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="to">To</Label>
            <Input id="to" name="to" type="date" defaultValue={f.toKey} max={today} />
          </div>
          {!shopUser && (
            <div className="space-y-1">
              <Label htmlFor="shop">Shop</Label>
              <Select id="shop" name="shop" defaultValue={f.shopId ?? ""}>
                <option value="">All shops</option>
                {shops.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="category">Category</Label>
            <Select id="category" name="category" defaultValue={f.category ?? ""}>
              <option value="">All categories</option>
              {expenseCategories.map((c) => (
                <option key={c} value={c}>
                  {expenseCategoryLabels[c]}
                </option>
              ))}
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="voided" value="1" defaultChecked={f.includeVoided} />
            Show voided
          </label>
          <Button type="submit">Apply</Button>
        </form>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <p className="text-xs font-medium uppercase text-muted">Total expenses</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{formatEtb(total)}</p>
          <p className="text-xs text-muted">{count} entries</p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase text-muted">Average per day</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{formatEtb(total / days)}</p>
          <p className="text-xs text-muted">over {days} days</p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase text-muted">Biggest category</p>
          <p className="mt-1 text-lg font-semibold">
            {topCategory ? expenseCategoryLabels[topCategory[0]] : "—"}
          </p>
          <p className="text-xs text-muted">
            {topCategory && total > 0
              ? `${formatEtb(topCategory[1])} · ${Math.round((topCategory[1] / total) * 100)}%`
              : "No expenses"}
          </p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase text-muted">
            {consolidated ? "Highest-spending shop" : "Staff cost"}
          </p>
          {consolidated ? (
            (() => {
              const top = Array.from(byShop.entries()).sort((a, b) => b[1] - a[1])[0];
              return (
                <>
                  <p className="mt-1 text-lg font-semibold">{top ? shopName.get(top[0]) : "—"}</p>
                  <p className="text-xs text-muted">{top ? formatEtb(top[1]) : "No expenses"}</p>
                </>
              );
            })()
          ) : (
            <>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {formatEtb((byCategory.get("SALARIES") ?? 0) + (byCategory.get("COMMISSION") ?? 0) + (byCategory.get("LABOR") ?? 0))}
              </p>
              <p className="text-xs text-muted">Salaries, commission and labour</p>
            </>
          )}
        </Card>
      </div>

      {consolidated && (
        <Card className="overflow-x-auto p-0">
          <div className="border-b border-border px-4 py-3 text-sm font-semibold">Expenses by shop and category</div>
          <table className="min-w-full text-left text-sm">
            <thead className="bg-[var(--bg-elevated)] text-xs uppercase text-muted">
              <tr>
                <th className="px-3 py-3">Shop</th>
                {usedCategories.map((c) => (
                  <th key={c} className="px-3 py-3 text-right">
                    {expenseCategoryLabels[c]}
                  </th>
                ))}
                <th className="px-3 py-3 text-right">Total</th>
                <th className="px-3 py-3 text-right">Share</th>
              </tr>
            </thead>
            <tbody>
              {shops.map((s) => {
                const shopTotal = byShop.get(s.id) ?? 0;
                return (
                  <tr key={s.id} className="border-t border-border/50">
                    <td className="px-3 py-2">
                      <Link href={`/shops/expenses?${query({ shop: s.id })}`} className="font-medium hover:underline">
                        {s.name}
                      </Link>
                    </td>
                    {usedCategories.map((c) => (
                      <td key={c} className="px-3 py-2 text-right tabular-nums">
                        {cell(s.id, c) ? formatEtb(cell(s.id, c)) : <span className="text-muted">—</span>}
                      </td>
                    ))}
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{formatEtb(shopTotal)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted">
                      {total > 0 ? `${Math.round((shopTotal / total) * 100)}%` : "—"}
                    </td>
                  </tr>
                );
              })}
              <tr className="border-t-2 border-border font-semibold">
                <td className="px-3 py-2">All shops</td>
                {usedCategories.map((c) => (
                  <td key={c} className="px-3 py-2 text-right tabular-nums">
                    {formatEtb(byCategory.get(c) ?? 0)}
                  </td>
                ))}
                <td className="px-3 py-2 text-right tabular-nums">{formatEtb(total)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-muted">{total > 0 ? "100%" : "—"}</td>
              </tr>
            </tbody>
          </table>
        </Card>
      )}

      <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          {!consolidated && usedCategories.length > 0 && (
            <Card className="space-y-2">
              <h2 className="text-sm font-semibold">By category</h2>
              <ul className="space-y-2 text-sm">
                {Array.from(byCategory.entries())
                  .sort((a, b) => b[1] - a[1])
                  .map(([c, amount]) => (
                    <li key={c}>
                      <div className="flex justify-between gap-3">
                        <span>{expenseCategoryLabels[c]}</span>
                        <span className="tabular-nums">{formatEtb(amount)}</span>
                      </div>
                      <div className="mt-1 h-1.5 rounded bg-page">
                        <div
                          className="h-1.5 rounded bg-primary"
                          style={{ width: `${total > 0 ? Math.max(2, (amount / total) * 100) : 0}%` }}
                        />
                      </div>
                    </li>
                  ))}
              </ul>
            </Card>
          )}

          <Card className="overflow-x-auto p-0">
            <div className="border-b border-border px-4 py-3 text-sm font-semibold">Expense entries</div>
            {list.length > LIST_LIMIT && (
              <p className="border-b border-border px-4 py-2 text-xs text-warning">
                Showing the latest {LIST_LIMIT}. Narrow the filters or export for everything.
              </p>
            )}
            <table className="min-w-full text-left text-sm">
              <thead className="bg-[var(--bg-elevated)] text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-3">Date</th>
                  {!shopUser && <th className="px-3 py-3">Shop</th>}
                  <th className="px-3 py-3">Expense</th>
                  <th className="px-3 py-3">Paid from</th>
                  <th className="px-3 py-3 text-right">Amount</th>
                  <th className="px-3 py-3" />
                </tr>
              </thead>
              <tbody>
                {list.slice(0, LIST_LIMIT).map((e) => (
                  <tr key={e.id} className={`border-t border-border/50 align-top ${e.voidedAt ? "opacity-60" : ""}`}>
                    <td className="whitespace-nowrap px-3 py-2 text-xs">{businessDayKey(e.expenseDate)}</td>
                    {!shopUser && <td className="px-3 py-2 text-xs">{e.branch.name}</td>}
                    <td className="px-3 py-2">
                      <span className="font-medium">{e.title}</span>
                      {e.voidedAt && (
                        <Badge variant="danger" className="ml-2">
                          Voided
                        </Badge>
                      )}
                      <div className="text-xs text-muted">
                        {[
                          expenseCategoryLabels[e.category],
                          e.createdBy ? `by ${e.createdBy.name || e.createdBy.username}` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                      {e.note && <div className="whitespace-pre-line text-xs">{e.note}</div>}
                      {e.voidedAt && (
                        <div className="text-xs text-danger">
                          Voided{e.voidedBy ? ` by ${e.voidedBy.name || e.voidedBy.username}` : ""}: {e.voidReason}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs">{e.moneyAccount?.name ?? <span className="text-muted">—</span>}</td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${e.voidedAt ? "line-through" : ""}`}>
                      {formatEtb(Number(e.amount))}
                    </td>
                    <td className="px-3 py-2">{!e.voidedAt && <VoidExpenseButton id={e.id} title={e.title} />}</td>
                  </tr>
                ))}
                {list.length === 0 && (
                  <tr>
                    <td colSpan={shopUser ? 5 : 6} className="px-3 py-6 text-muted">
                      No expenses in this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>
        </div>

        <Card className="h-fit space-y-3">
          <h2 className="text-sm font-semibold">Record expense</h2>
          {shops.length === 0 ? (
            <p className="text-sm text-muted">Your account is not assigned to a shop.</p>
          ) : (
            <ExpenseForm
              branches={shops}
              accounts={accounts}
              lockedBranchId={shopUser ? shops[0].id : null}
              defaultBranchId={f.shopId}
              today={today}
              monthStart={monthStart}
            />
          )}
        </Card>
      </div>
    </div>
  );
}
