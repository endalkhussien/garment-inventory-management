import Link from "next/link";
import { notFound } from "next/navigation";

import { MoneyAccountForm } from "@/components/finance/money-account-form";
import { Card } from "@/components/ui/card";
import { businessDayKey } from "@/lib/business-time";
import { formatEtb } from "@/lib/format";
import { accountBalances } from "@/lib/money";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/rbac";

export default async function EditMoneyAccountPage({ params }: { params: { id: string } }) {
  await requirePermission("money.manage");

  const [account, shops, balances] = await Promise.all([
    prisma.moneyAccount.findUnique({ where: { id: params.id } }),
    prisma.branch.findMany({
      where: { isActive: true, isShop: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    accountBalances(),
  ]);
  if (!account) notFound();

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div>
          <h1 className="page-title">{account.name}</h1>
          <p className="page-subtitle">
            Balance {formatEtb(balances.get(account.id)?.balance ?? 0)} ·{" "}
            <Link href={`/finance/money?account=${account.id}`} className="hover:underline">
              see movements
            </Link>
          </p>
        </div>
        <Link href="/finance/accounts" className="text-sm text-muted hover:underline">
          Back to accounts
        </Link>
      </div>
      <Card>
        <MoneyAccountForm
          shops={shops}
          today={businessDayKey(new Date())}
          account={{
            id: account.id,
            name: account.name,
            kind: account.kind,
            branchId: account.branchId,
            paymentMethod: account.paymentMethod,
            accountNumber: account.accountNumber,
            openingBalance: Number(account.openingBalance),
            openingDate: businessDayKey(account.openingDate),
            isActive: account.isActive,
          }}
        />
      </Card>
    </div>
  );
}
