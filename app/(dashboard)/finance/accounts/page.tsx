import Link from "next/link";

import { MoneyAccountForm } from "@/components/finance/money-account-form";
import { MoneyNav } from "@/components/finance/money-nav";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { businessDayKey } from "@/lib/business-time";
import { formatEtb } from "@/lib/format";
import { accountBalances, unassignedPayments } from "@/lib/money";
import { roleHasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/rbac";
import { moneyAccountKindLabels } from "@/lib/validations/money";
import { paymentMethodLabels } from "@/lib/validations/sales";

export default async function MoneyAccountsPage() {
  const session = await requirePermission("finance.view");
  const canManage = roleHasPermission(session.user.role.name, "money.manage");

  const [accounts, balances, unassigned, shops] = await Promise.all([
    prisma.moneyAccount.findMany({
      include: { branch: { select: { name: true } } },
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
    }),
    accountBalances(),
    unassignedPayments(),
    prisma.branch.findMany({
      where: { isActive: true, isShop: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const shopName = new Map(shops.map((s) => [s.id, s.name]));
  const total = accounts
    .filter((a) => a.isActive)
    .reduce((sum, a) => sum + (balances.get(a.id)?.balance ?? 0), 0);
  const today = businessDayKey(new Date());

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div>
          <h1 className="page-title">Money accounts</h1>
          <p className="page-subtitle">Cash boxes, bank and mobile money · total {formatEtb(total)}</p>
        </div>
        <MoneyNav active="/finance/accounts" />
      </div>

      {unassigned.length > 0 && (
        <Card className="space-y-2 border-warning/40">
          <p className="text-sm font-semibold text-warning">
            Some sale payments do not land in any account
          </p>
          <ul className="space-y-1 text-sm">
            {unassigned.map((u) => (
              <li key={`${u.branchId}-${u.method}`}>
                {shopName.get(u.branchId) ?? "A closed shop"} ·{" "}
                {paymentMethodLabels[u.method as keyof typeof paymentMethodLabels] ?? u.method}:{" "}
                <span className="tabular-nums">{formatEtb(u.amount)}</span>{" "}
                <span className="text-muted">({u.payments} payments)</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted">
            Add an account that receives that payment method for the shop (or for the whole business).
          </p>
        </Card>
      )}

      <Card className="overflow-x-auto p-0">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[var(--bg-elevated)] text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-3">Account</th>
              <th className="px-3 py-3">Shop</th>
              <th className="px-3 py-3">Receives</th>
              <th className="px-3 py-3 text-right">Opening</th>
              <th className="px-3 py-3 text-right">Sale receipts</th>
              <th className="px-3 py-3 text-right">Money in</th>
              <th className="px-3 py-3 text-right">Money out</th>
              <th className="px-3 py-3 text-right">Expenses</th>
              <th className="px-3 py-3 text-right">Balance</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((a) => {
              const b = balances.get(a.id)!;
              return (
                <tr key={a.id} className={`border-t border-border/50 ${a.isActive ? "" : "opacity-60"}`}>
                  <td className="px-3 py-2">
                    {canManage ? (
                      <Link href={`/finance/accounts/${a.id}`} className="font-medium hover:underline">
                        {a.name}
                      </Link>
                    ) : (
                      <span className="font-medium">{a.name}</span>
                    )}
                    <div className="text-xs text-muted">
                      {moneyAccountKindLabels[a.kind]}
                      {a.accountNumber ? ` · ${a.accountNumber}` : ""}
                      {!a.isActive && (
                        <Badge variant="secondary" className="ml-2">
                          Closed
                        </Badge>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2">{a.branch?.name ?? "Whole business"}</td>
                  <td className="px-3 py-2">{a.paymentMethod ? paymentMethodLabels[a.paymentMethod] : "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatEtb(b.openingBalance)}
                    <div className="text-xs text-muted">{businessDayKey(a.openingDate)}</div>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatEtb(b.salesReceipts)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatEtb(b.moneyIn)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatEtb(-b.moneyOut || 0)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatEtb(-b.expensesPaid || 0)}</td>
                  <td className={`px-3 py-2 text-right font-semibold tabular-nums ${b.balance < 0 ? "text-danger" : ""}`}>
                    <Link href={`/finance/money?account=${a.id}`} className="hover:underline">
                      {formatEtb(b.balance)}
                    </Link>
                  </td>
                </tr>
              );
            })}
            {accounts.length === 0 && (
              <tr>
                <td colSpan={9} className="px-3 py-6 text-muted">
                  No accounts yet. Add each shop&apos;s cash box, your bank accounts and mobile money.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      {canManage && (
        <Card className="space-y-3">
          <h2 className="text-sm font-semibold">Add an account</h2>
          <MoneyAccountForm shops={shops} today={today} />
        </Card>
      )}
    </div>
  );
}
