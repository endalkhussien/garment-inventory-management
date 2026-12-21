import Link from "next/link";
import { redirect } from "next/navigation";

import { CategoryFilterChips } from "@/components/filters/category-filter-chips";
import {
  FinancePieChart,
  FinanceShopCompareChart,
  FinanceTrendChart,
} from "@/components/finance/finance-charts";
import { Card } from "@/components/ui/card";
import {
  computeShopCommission,
  formatCommissionRate,
} from "@/lib/commission";
import { businessDayKeys, startOfBusinessDay } from "@/lib/business-time";
import {
  expensesByBranch,
  expensesByBranchAndCategory,
  expensesByCategory,
  expensesByDay,
} from "@/lib/expense-metrics";
import { formatEtb, toNumber } from "@/lib/format";
import { prisma } from "@/lib/prisma";
import { isAdminRole, requireSession } from "@/lib/rbac";
import {
  addTotals,
  marginPercent,
  paymentsByMethod,
  salesByDay,
  salesTotalsByBranch,
} from "@/lib/sales-metrics";
import {
  STAFF_EXPENSE_CATEGORIES,
  expenseCategoryLabels,
} from "@/lib/validations/expenses";
import { paymentMethodLabels } from "@/lib/validations/sales";

function parseShopIds(raw?: string): string[] {
  if (!raw || raw === "all") return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function toggleShop(current: string[], shopId: string): string {
  const set = new Set(current);
  if (set.has(shopId)) set.delete(shopId);
  else set.add(shopId);
  const next = Array.from(set);
  return next.length === 0 ? "all" : next.join(",");
}

export default async function FinancePage({
  searchParams,
}: {
  searchParams?: { shops?: string; days?: string; category?: string };
}) {
  const session = await requireSession();
  if (!isAdminRole(session.user.role.name)) {
    redirect("/");
  }

  const allShops = await prisma.branch.findMany({
    where: { isActive: true, isShop: true },
    orderBy: { name: "asc" },
  });

  const categories = await prisma.productCategory.findMany({
    where: { isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });

  const categoryId =
    searchParams?.category &&
    categories.some((c) => c.id === searchParams.category)
      ? searchParams.category
      : undefined;

  const selectedIds = parseShopIds(searchParams?.shops);
  const filterIds =
    selectedIds.length > 0
      ? selectedIds.filter((id) => allShops.some((s) => s.id === id))
      : allShops.map((s) => s.id);

  const days = Math.min(90, Math.max(1, Number(searchParams?.days ?? 30) || 30));
  const since = startOfBusinessDay(days - 1);

  const shopWhere =
    filterIds.length > 0
      ? { branchId: { in: filterIds } }
      : { branchId: "__none__" };

  const salesFilter = { branchIds: filterIds, from: since, categoryId };
  const expenseFilter = { branchIds: filterIds, from: since };

  const [
    byShop,
    byDay,
    methodTotals,
    expenseByShop,
    expenseByCat,
    expenseByDay,
    sales,
    staff,
    expenseCells,
  ] = await Promise.all([
    salesTotalsByBranch(salesFilter),
    salesByDay(salesFilter),
    // Payments are per receipt, so they are only meaningful without a category filter.
    categoryId ? Promise.resolve(new Map<string, number>()) : paymentsByMethod(salesFilter),
    expensesByBranch(expenseFilter),
    categoryId ? Promise.resolve(new Map<string, number>()) : expensesByCategory(expenseFilter),
    categoryId ? Promise.resolve(new Map<string, number>()) : expensesByDay(expenseFilter),
    prisma.sale.findMany({
      where: {
        ...shopWhere,
        createdAt: { gte: since },
        ...(categoryId
          ? { items: { some: { variant: { product: { categoryId } } } } }
          : {}),
      },
      include: { branch: true },
      orderBy: { createdAt: "desc" },
      take: 40,
    }),
    prisma.employee.findMany({
      where: {
        isActive: true,
        branchId: { in: filterIds.length ? filterIds : ["__none__"] },
      },
    }),
    expensesByBranchAndCategory(expenseFilter),
  ]);

  const totals = addTotals(byShop.values());
  const revenue = totals.grossSales;
  const returnTotal = totals.returns;
  const cogs = totals.cogs;
  const grossProfit = totals.grossProfit;
  const unitsSold = totals.unitsSold;

  // Expenses are not tied to products: left out when a category filter is on.
  const expenseTotal = categoryId
    ? 0
    : Array.from(expenseByShop.values()).reduce((sum, v) => sum + v, 0);
  const netBeforeStaff = grossProfit - expenseTotal;

  // Staff cost estimate: monthly salary * (days/30) + commission on that staff's shop sales.
  // Commission is branch-level (Sale.soldById is User, not Employee) — see lib/commission.ts.

  const commissionByStaff = new Map(
    staff.map((e) => {
      const shop = e.branchId ? byShop.get(e.branchId) : undefined;
      const shopSales = {
        unitsSold: shop?.unitsSold ?? 0,
        revenue: shop?.netSales ?? 0,
      };
      return [e.id, computeShopCommission(e, shopSales)] as const;
    }),
  );
  // Salaries and commission a shop has already recorded as expenses are in
  // operating expenses; only the part of the estimate not yet recorded is added
  // here, per shop, so nothing is counted twice.
  const recordedStaffByShop = new Map<string, number>();
  for (const c of expenseCells) {
    if (STAFF_EXPENSE_CATEGORIES.includes(c.category)) {
      recordedStaffByShop.set(c.branchId, (recordedStaffByShop.get(c.branchId) ?? 0) + c.amount);
    }
  }
  const estimateByShop = new Map<string, number>();
  for (const e of staff) {
    if (!e.branchId) continue;
    const estimate = toNumber(e.monthlyBaseSalary) * (days / 30) + (commissionByStaff.get(e.id) ?? 0);
    estimateByShop.set(e.branchId, (estimateByShop.get(e.branchId) ?? 0) + estimate);
  }
  const staffEstimate = Array.from(estimateByShop.values()).reduce((sum, v) => sum + v, 0);
  const staffCost = categoryId
    ? 0
    : Array.from(estimateByShop.entries()).reduce(
        (sum, [shopId, estimate]) =>
          sum + Math.max(0, estimate - (recordedStaffByShop.get(shopId) ?? 0)),
        0,
      );
  const netAfterStaff = netBeforeStaff - staffCost;

  const byMethod: Record<string, number> = {
    CASH: methodTotals.get("CASH") ?? 0,
    MOBILE_MONEY: methodTotals.get("MOBILE_MONEY") ?? 0,
    BANK_TRANSFER: methodTotals.get("BANK_TRANSFER") ?? 0,
  };
  const byExpenseCat = expenseByCat;

  // Daily trend (business days in the shops' time zone)
  const trend = businessDayKeys(since).map((key) => {
    const [y, m, d] = key.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-ET", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
    return {
      date,
      sales: byDay.get(key)?.netSales ?? 0,
      expenses: expenseByDay.get(key) ?? 0,
    };
  });

  // Shop compare
  const shopCompare = allShops
    .filter((s) => filterIds.includes(s.id))
    .map((shop) => {
      const t = byShop.get(shop.id);
      return {
        label: shop.name.length > 12 ? shop.name.slice(0, 12) + "…" : shop.name,
        revenue: t?.netSales ?? 0,
        cogs: t?.cogs ?? 0,
        profit: t?.grossProfit ?? 0,
      };
    });

  const marginPct = marginPercent(totals);
  const netMarginPct =
    totals.netSales > 0 ? (netAfterStaff / totals.netSales) * 100 : 0;

  const shopsParam = searchParams?.shops ?? "all";
  const qs = (patch: {
    shops?: string;
    days?: string;
    category?: string | null;
  }) => {
    const p = new URLSearchParams();
    p.set("shops", patch.shops ?? shopsParam);
    p.set("days", patch.days ?? String(days));
    const cat =
      patch.category === null
        ? undefined
        : patch.category !== undefined
          ? patch.category
          : categoryId;
    if (cat) p.set("category", cat);
    return `/shops/finance?${p.toString()}`;
  };

  const scope =
    selectedIds.length === 0
      ? "All shops"
      : selectedIds.length === 1
        ? allShops.find((s) => s.id === selectedIds[0])?.name
        : `${selectedIds.length} shops`;

  const pnlRows = [
    { label: "Gross sales", amount: revenue, tone: "default" as const },
    { label: "Returns", amount: -returnTotal || 0, tone: "muted" as const },
    { label: "Cost of goods sold", amount: -cogs || 0, tone: "muted" as const },
    {
      label: "Gross profit",
      amount: grossProfit,
      tone: "emphasis" as const,
      hint: `${marginPct.toFixed(1)}% margin`,
    },
    { label: "Operating expenses", amount: -expenseTotal || 0, tone: "muted" as const },
    {
      label: "Staff not yet recorded (estimate)",
      amount: -staffCost || 0,
      tone: "muted" as const,
      hint: `Estimate ${formatEtb(staffEstimate)} less salaries and commission recorded as expenses`,
    },
    {
      label: "Net profit",
      amount: netAfterStaff,
      tone: "net" as const,
      hint: `${netMarginPct.toFixed(1)}% of sales`,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div>
          <h1 className="page-title">Finance &amp; Profitability</h1>
          <p className="page-subtitle">
            {scope} · last {days} days
          </p>
        </div>
      </div>

      <Card className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Link
            href={qs({ shops: "all" })}
            className={`rounded-lg px-3 py-1.5 text-sm ${
              selectedIds.length === 0
                ? "bg-primary text-on-primary"
                : "bg-page text-muted"
            }`}
          >
            All shops
          </Link>
          {allShops.map((s) => {
            const selected =
              selectedIds.length > 0 && selectedIds.includes(s.id);
            return (
              <Link
                key={s.id}
                href={qs({
                  shops: toggleShop(
                    selectedIds.length === 0 ? [] : selectedIds,
                    s.id,
                  ),
                })}
                className={`rounded-lg px-3 py-1.5 text-sm ${
                  selected
                    ? "bg-primary/15 text-primary"
                    : "bg-page text-muted"
                }`}
              >
                {s.name}
              </Link>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2">
          {[7, 14, 30, 90].map((d) => (
            <Link
              key={d}
              href={qs({ days: String(d) })}
              className={`rounded-lg px-3 py-1.5 text-sm ${
                d === days ? "bg-primary/15 text-primary" : "bg-page text-muted"
              }`}
            >
              {d}d
            </Link>
          ))}
        </div>
        <CategoryFilterChips
          path="/shops/finance"
          categories={categories}
          activeId={categoryId}
          currentParams={{
            shops: shopsParam,
            days: String(days),
            category: categoryId,
          }}
        />
        {categoryId && (
          <p className="text-xs text-muted">
            Product category filter — sales &amp; COGS only. Expenses/payments
            apply to all products when unfiltered.
          </p>
        )}
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <p className="text-xs font-medium uppercase text-muted">Net sales</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">
            {formatEtb(totals.netSales)}
          </p>
          <p className="text-xs text-muted">
            {totals.receipts} receipts · {unitsSold} units
            {totals.returnReceipts > 0 ? ` · ${totals.returnReceipts} returns` : ""}
          </p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase text-muted">Gross profit</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-success">
            {formatEtb(grossProfit)}
          </p>
          <p className="text-xs text-muted">{marginPct.toFixed(1)}% margin</p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase text-muted">Expenses + staff</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">
            {formatEtb(expenseTotal + staffCost)}
          </p>
          <p className="text-xs text-muted">
            Op {formatEtb(expenseTotal)} · Staff {formatEtb(staffCost)}
          </p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase text-muted">Net profit</p>
          <p
            className={`mt-1 text-2xl font-semibold tabular-nums ${
              netAfterStaff >= 0 ? "text-success" : "text-danger"
            }`}
          >
            {formatEtb(netAfterStaff)}
          </p>
          <p className="text-xs text-muted">{netMarginPct.toFixed(1)}% of sales</p>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <h2 className="mb-3 text-sm font-semibold">P&amp;L</h2>
          <ul className="space-y-0 text-sm">
            {pnlRows.map((row) => (
              <li
                key={row.label}
                className={`flex items-baseline justify-between gap-3 border-b border-border/50 py-2.5 last:border-0 ${
                  row.tone === "emphasis" || row.tone === "net"
                    ? "font-semibold"
                    : ""
                }`}
              >
                <span>
                  <span
                    className={
                      row.tone === "net"
                        ? netAfterStaff >= 0
                          ? "text-success"
                          : "text-danger"
                        : undefined
                    }
                  >
                    {row.label}
                  </span>
                  {row.hint && (
                    <span className="mt-0.5 block text-[11px] font-normal text-muted">
                      {row.hint}
                    </span>
                  )}
                </span>
                <span
                  className={`tabular-nums ${
                    row.tone === "net"
                      ? netAfterStaff >= 0
                        ? "text-success"
                        : "text-danger"
                      : row.amount < 0
                        ? "text-muted"
                        : ""
                  }`}
                >
                  {formatEtb(row.amount)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <div className="grid gap-4 lg:col-span-2">
          <FinanceTrendChart series={trend} />
          <FinanceShopCompareChart rows={shopCompare} />
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <FinancePieChart
          title="Payment methods"
          slices={Object.entries(byMethod).map(([name, value]) => ({
            name:
              paymentMethodLabels[name as keyof typeof paymentMethodLabels] ??
              name,
            value,
          }))}
        />
        <FinancePieChart
          title="Expense categories"
          slices={Array.from(byExpenseCat.entries()).map(([cat, value]) => ({
            name:
              expenseCategoryLabels[
                cat as keyof typeof expenseCategoryLabels
              ] ?? cat,
            value,
          }))}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-2">
          <h2 className="text-sm font-semibold">Expenses</h2>
          <p className="text-sm text-muted">
            Shops record their own expenses. See every shop&apos;s expenses by
            category, record one, or export them on the Expenses page.
          </p>
          <Link href="/shops/expenses" className="text-sm text-secondary hover:underline">
            Open expenses
          </Link>
        </Card>
        <Card>
          <h2 className="mb-3 text-sm font-semibold">
            Staff ({staff.length})
          </h2>
          <ul className="max-h-72 space-y-2 overflow-y-auto text-sm">
            {staff.map((e) => {
              const sal = toNumber(e.monthlyBaseSalary) * (days / 30);
              const comm = commissionByStaff.get(e.id) ?? 0;
              return (
                <li
                  key={e.id}
                  className="flex justify-between gap-3 border-b border-border/40 pb-2"
                >
                  <span className="min-w-0">
                    <span className="font-medium">{e.name}</span>
                    <span className="text-muted">
                      {" "}
                      · {formatCommissionRate(e)}
                    </span>
                    <p className="text-xs text-muted">
                      Salary {formatEtb(sal)} + commission {formatEtb(comm)}
                    </p>
                  </span>
                  <span className="shrink-0 font-data tabular-nums">
                    {formatEtb(sal + comm)}
                  </span>
                </li>
              );
            })}
            {staff.length === 0 && (
              <li className="text-muted">No staff in selection.</li>
            )}
          </ul>
        </Card>
      </div>

      <Card className="overflow-x-auto p-0">
        <div className="border-b border-border px-4 py-3 text-sm font-semibold">
          Recent sales
        </div>
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[var(--bg-elevated)] text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-3">Receipt</th>
              <th className="px-3 py-3">Shop</th>
              <th className="px-3 py-3">Type</th>
              <th className="px-3 py-3">Total</th>
              <th className="px-3 py-3">When</th>
            </tr>
          </thead>
          <tbody>
            {sales.slice(0, 40).map((s) => (
              <tr key={s.id} className="border-t border-border/50">
                <td className="px-3 py-2 font-mono text-xs">
                  {s.receiptNumber}
                </td>
                <td className="px-3 py-2">{s.branch.name}</td>
                <td className="px-3 py-2">
                  {s.isReturn ? "Return" : "Sale"}
                </td>
                <td className="px-3 py-2 tabular-nums">
                  {formatEtb(toNumber(s.total))}
                </td>
                <td className="px-3 py-2 text-xs text-muted">
                  {s.createdAt.toLocaleString("en-ET")}
                </td>
              </tr>
            ))}
            {sales.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-muted">
                  No sales in this period.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
