import { MoneyEntryForm } from "@/components/finance/money-entry-form";
import { MoneyNav } from "@/components/finance/money-nav";
import { VoidMoneyEntryButton } from "@/components/finance/void-money-entry-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { businessDayKey } from "@/lib/business-time";
import { formatEtb } from "@/lib/format";
import { moneyHistory, signedAmount } from "@/lib/money";
import { parseMoneyFilters, type MoneyFilterParams } from "@/lib/money-filters";
import { roleHasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/rbac";
import { expenseCategoryLabels } from "@/lib/validations/expenses";
import { MONEY_ENTRY_TYPES, moneyEntryTypeLabels } from "@/lib/validations/money";

export default async function MoneyMovementsPage({
  searchParams,
}: {
  searchParams?: MoneyFilterParams;
}) {
  const session = await requirePermission("finance.view");
  const canManage = roleHasPermission(session.user.role.name, "money.manage");
  const { filter, fromKey, toKey } = parseMoneyFilters(searchParams);

  const [accounts, history] = await Promise.all([
    prisma.moneyAccount.findMany({
      select: { id: true, name: true, isActive: true },
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
    }),
    moneyHistory(filter),
  ]);
  const accountName = new Map(accounts.map((a) => [a.id, a.name]));
  const selectedAccount = filter.accountId ? accountName.get(filter.accountId) : undefined;

  const live = history.rows.filter((r) => r.kind === "sales" || !r.voidedAt);
  const shopNames = new Map(
    (await prisma.branch.findMany({ select: { id: true, name: true } })).map((b) => [b.id, b.name]),
  );
  const sumOf = (pick: (r: (typeof live)[number]) => boolean) =>
    live.filter(pick).reduce((s, r) => s + r.amount, 0);
  const summary = [
    { label: "Sale receipts", value: sumOf((r) => r.kind === "sales") },
    { label: "Capital in", value: sumOf((r) => r.kind === "entry" && r.type === "CAPITAL_IN") },
    { label: "Other income", value: sumOf((r) => r.kind === "entry" && r.type === "OTHER_INCOME") },
    { label: "Owner drawings", value: -sumOf((r) => r.kind === "entry" && r.type === "OWNER_DRAWING") || 0 },
    { label: "Expenses paid", value: -sumOf((r) => r.kind === "expense") || 0 },
  ];
  const net = live.reduce((s, r) => s + signedAmount(r, filter.accountId), 0);

  const exportQuery = new URLSearchParams({
    from: fromKey,
    to: toKey,
    ...(filter.accountId ? { account: filter.accountId } : {}),
    ...(filter.type ? { type: filter.type } : {}),
    ...(filter.includeVoided ? { voided: "1" } : {}),
  }).toString();
  const today = businessDayKey(new Date());

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div>
          <h1 className="page-title">Money movements</h1>
          <p className="page-subtitle">
            {selectedAccount ?? "All accounts"} · {fromKey} to {toKey}
          </p>
        </div>
        <MoneyNav active="/finance/money" />
      </div>

      <Card>
        <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 lg:items-end">
          <div className="space-y-1">
            <Label htmlFor="from">From</Label>
            <Input id="from" name="from" type="date" defaultValue={fromKey} max={today} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="to">To</Label>
            <Input id="to" name="to" type="date" defaultValue={toKey} max={today} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="account">Account</Label>
            <Select id="account" name="account" defaultValue={filter.accountId ?? ""}>
              <option value="">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.isActive ? "" : " (closed)"}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="type">Type</Label>
            <Select id="type" name="type" defaultValue={filter.type ?? ""}>
              <option value="">Everything</option>
              <option value="SALES">Sale receipts</option>
              <option value="EXPENSES">Shop expenses</option>
              {MONEY_ENTRY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {moneyEntryTypeLabels[t]}
                </option>
              ))}
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="voided" value="1" defaultChecked={filter.includeVoided} />
            Show voided
          </label>
          <div className="flex gap-2">
            <Button type="submit">Apply</Button>
            <Button asChild variant="secondary">
              <a href={`/api/export/money?${exportQuery}`}>Export</a>
            </Button>
          </div>
        </form>
      </Card>

      <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {summary.map((s) => (
          <Card key={s.label}>
            <p className="text-xs font-medium uppercase text-muted">{s.label}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">{formatEtb(s.value)}</p>
          </Card>
        ))}
        <Card>
          <p className="text-xs font-medium uppercase text-muted">
            {selectedAccount ? "Net change" : "Net change (transfers excluded)"}
          </p>
          <p className={`mt-1 text-xl font-semibold tabular-nums ${net < 0 ? "text-danger" : ""}`}>
            {formatEtb(net)}
          </p>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        <Card className="overflow-x-auto p-0">
          {history.truncated && (
            <p className="border-b border-border px-4 py-2 text-xs text-warning">
              Showing the latest 500 movements. Narrow the dates or export for everything.
            </p>
          )}
          <table className="min-w-full text-left text-sm">
            <thead className="bg-[var(--bg-elevated)] text-xs uppercase text-muted">
              <tr>
                <th className="px-3 py-3">Date</th>
                <th className="px-3 py-3">What</th>
                <th className="px-3 py-3">Account</th>
                <th className="px-3 py-3 text-right">Amount</th>
                {canManage && <th className="px-3 py-3" />}
              </tr>
            </thead>
            <tbody>
              {history.rows.map((r) => {
                const amount = signedAmount(r, filter.accountId);
                const voided = r.kind !== "sales" && r.voidedAt;
                return (
                  <tr key={r.id} className={`border-t border-border/50 align-top ${voided ? "opacity-60" : ""}`}>
                    <td className="whitespace-nowrap px-3 py-2 text-xs">{r.day}</td>
                    <td className="px-3 py-2">
                      {r.kind === "sales" ? (
                        <>
                          <span className="font-medium">Sale receipts</span>
                          <div className="text-xs text-muted">{r.payments} payments, after returns</div>
                        </>
                      ) : r.kind === "expense" ? (
                        <>
                          <span className="font-medium">Expense · {expenseCategoryLabels[r.category]}</span>
                          {voided && (
                            <Badge variant="danger" className="ml-2">
                              Voided
                            </Badge>
                          )}
                          <div className="text-xs">{r.title}</div>
                          <div className="text-xs text-muted">
                            {[shopNames.get(r.branchId), r.createdBy ? `by ${r.createdBy}` : null].filter(Boolean).join(" · ")}
                          </div>
                          {voided && <div className="text-xs text-danger">Voided: {r.voidReason}</div>}
                        </>
                      ) : (
                        <>
                          <span className="font-medium">{moneyEntryTypeLabels[r.type]}</span>{" "}
                          <span className="font-mono text-xs text-muted">{r.number}</span>
                          {voided && (
                            <Badge variant="danger" className="ml-2">
                              Voided
                            </Badge>
                          )}
                          <div className="text-xs">{r.description}</div>
                          <div className="text-xs text-muted">
                            {[r.reference, r.createdBy ? `by ${r.createdBy}` : null].filter(Boolean).join(" · ")}
                          </div>
                          {voided && <div className="text-xs text-danger">Voided: {r.voidReason}</div>}
                        </>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {r.kind === "entry" && r.type === "TRANSFER"
                        ? `${accountName.get(r.accountId)} → ${accountName.get(r.toAccountId ?? "")}`
                        : accountName.get(r.accountId)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${
                        voided ? "line-through" : amount < 0 ? "text-danger" : amount > 0 ? "text-success" : ""
                      }`}
                    >
                      {r.kind === "entry" && r.type === "TRANSFER" && !filter.accountId
                        ? formatEtb(r.amount)
                        : formatEtb(amount)}
                    </td>
                    {canManage && (
                      <td className="px-3 py-2">
                        {r.kind === "entry" && !voided && <VoidMoneyEntryButton id={r.id} number={r.number} />}
                      </td>
                    )}
                  </tr>
                );
              })}
              {history.rows.length === 0 && (
                <tr>
                  <td colSpan={canManage ? 5 : 4} className="px-3 py-6 text-muted">
                    Nothing in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>

        {canManage && (
          <Card className="h-fit space-y-3">
            <h2 className="text-sm font-semibold">Record money movement</h2>
            <MoneyEntryForm
              accounts={accounts.filter((a) => a.isActive).map((a) => ({ id: a.id, name: a.name }))}
              today={today}
            />
          </Card>
        )}
      </div>
    </div>
  );
}
