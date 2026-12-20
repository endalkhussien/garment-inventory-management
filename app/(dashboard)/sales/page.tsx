import Link from "next/link";

import { PosSaleForm } from "@/components/sales/pos-sale-form";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatEtb, toNumber } from "@/lib/format";
import { startOfBusinessDay } from "@/lib/business-time";
import { prisma } from "@/lib/prisma";
import { salesTotals } from "@/lib/sales-metrics";
import {
  branchScope,
  canAccessPath,
  getShopBranchId,
  isAdminRole,
  isShopRole,
  requirePermission,
} from "@/lib/rbac";

export default async function SalesPage() {
  const session = await requirePermission("sales.view");
  const scope = branchScope(session);
  const shopOnly = isShopRole(session.user.role.name);
  const lockedBranchId = getShopBranchId(session);

  const [allBranches, variants, stocks, sales] = await Promise.all([
    prisma.branch.findMany({
      where: { isActive: true, ...(shopOnly ? { isShop: true } : {}) },
      orderBy: { name: "asc" },
    }),
    // Only HQ-priced, active products can be sold.
    prisma.productVariant.findMany({
      where: {
        isActive: true,
        sellingPrice: { gt: 0 },
        product: { isActive: true },
      },
      include: { product: true },
      orderBy: { sku: "asc" },
    }),
    prisma.finishedGoodsStock.findMany({ where: scope }),
    prisma.sale.findMany({
      where: scope,
      include: { branch: true, items: true },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
  ]);

  const branches =
    shopOnly && lockedBranchId
      ? allBranches.filter((b) => b.id === lockedBranchId)
      : allBranches.filter((b) => b.isShop || isAdminRole(session.user.role.name));

  const stockMap: Record<string, Record<string, number>> = {};
  for (const s of stocks) {
    stockMap[s.variantId] ??= {};
    stockMap[s.variantId][s.branchId] = s.quantity;
  }

  // Today's figures for the shops this user sees (all of them, not just the list below).
  const todayTotals = await salesTotals({
    branchIds: scope.branchId
      ? [scope.branchId]
      : allBranches.map((b) => b.id),
    from: startOfBusinessDay(),
  });

  const shop =
    branches.find((b) => b.id === lockedBranchId) ?? branches[0];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Direct sale</h1>
          <p className="mt-1 text-sm text-muted">
            {shopOnly
              ? "Register a sale from your shop — product, quantity, and payment."
              : "Pick shop + product — price filled from pricing."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canAccessPath(session.user.role.name, "/shops/sales") && (
            <Button asChild variant="secondary">
              <Link href="/shops/sales">Bulk sales</Link>
            </Button>
          )}
          <Button asChild variant="secondary">
            <Link href="/shops/stock">Stock</Link>
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Card>
          <p className="text-xs text-muted">Today&apos;s net sales</p>
          <p className="mt-1 text-xl font-semibold">{formatEtb(todayTotals.netSales)}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">Transactions today</p>
          <p className="mt-1 text-xl font-semibold">
            {todayTotals.receipts}
            {todayTotals.returnReceipts > 0 ? (
              <span className="ml-2 text-sm font-normal text-muted">
                + {todayTotals.returnReceipts} returns
              </span>
            ) : null}
          </p>
        </Card>
      </div>

      <Card>
        <PosSaleForm
          branches={branches.map((b) => ({ id: b.id, name: b.name }))}
          defaultBranchId={shop?.id}
          variants={variants.map((v) => ({
            id: v.id,
            label: `${v.product.name} · ${v.size}/${v.color}`,
            sellingPrice: toNumber(v.sellingPrice),
            stockByBranch: stockMap[v.id] ?? {},
          }))}
        />
      </Card>

      <Card className="overflow-x-auto p-0">
        <div className="border-b border-border px-3 py-2 text-sm font-semibold">
          Recent receipts
        </div>
        <table className="min-w-full text-left text-sm">
          <thead className="text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-2">Receipt</th>
              <th className="px-3 py-2">Shop</th>
              <th className="px-3 py-2">Total</th>
              <th className="px-3 py-2">When</th>
            </tr>
          </thead>
          <tbody>
            {sales.map((s) => (
              <tr key={s.id} className="border-t border-border/60">
                <td className="px-3 py-2">
                  <Link
                    href={`/sales/${s.id}`}
                    className="text-secondary hover:underline"
                  >
                    {s.receiptNumber}
                    {s.isReturn ? " (return)" : ""}
                  </Link>
                </td>
                <td className="px-3 py-2 text-muted">{s.branch.name}</td>
                <td className="px-3 py-2">{formatEtb(toNumber(s.total))}</td>
                <td className="px-3 py-2 text-muted">
                  {s.createdAt.toLocaleString("en-ET")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
