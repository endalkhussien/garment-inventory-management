import Link from "next/link";
import { FileSpreadsheet, Package, ShoppingCart } from "lucide-react";

import { ImportPricesForm } from "@/components/products/import-prices-form";
import { ImportSalesForm } from "@/components/shops/import-sales-form";
import { RestockForms } from "@/components/shops/restock-forms";
import { Card } from "@/components/ui/card";
import { prisma } from "@/lib/prisma";
import {
  getShopBranchId,
  isAdminRole,
  isShopRole,
  requireSession,
} from "@/lib/rbac";
import { cn } from "@/lib/utils";

export default async function BulkImportPage({
  searchParams,
}: {
  searchParams?: { type?: string };
}) {
  const session = await requireSession();
  const shopOnly = isShopRole(session.user.role.name);
  const admin = isAdminRole(session.user.role.name);
  const lockedBranchId = getShopBranchId(session);

  if (!shopOnly && !admin) {
    return <p className="text-sm text-danger">Not allowed.</p>;
  }

  const rawType = searchParams?.type;
  const type =
    rawType === "sales"
      ? "sales"
      : rawType === "prices" && admin
        ? "prices"
        : "restock";

  const branches = await prisma.branch.findMany({
    where: shopOnly
      ? { id: lockedBranchId ?? "__none__" }
      : { isActive: true, isShop: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });

  const variants = await prisma.productVariant.findMany({
    where: { isActive: true, product: { isActive: true } },
    include: { product: true },
    orderBy: [{ product: { name: "asc" } }, { size: "asc" }],
    take: 500,
  });

  const options = variants.map((v) => ({
    id: v.id,
    code: v.product.code ?? v.sku,
    label: `${v.product.code ?? v.sku} · ${v.product.name}`,
  }));

  const tabs = [
    {
      key: "restock" as const,
      href: "/shops/import?type=restock",
      label: "Restock",
      icon: Package,
    },
    {
      key: "sales" as const,
      href: "/shops/import?type=sales",
      label: "Sales",
      icon: ShoppingCart,
    },
    ...(admin
      ? [
          {
            key: "prices" as const,
            href: "/shops/import?type=prices",
            label: "Prices",
            icon: FileSpreadsheet,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Import</h1>

      <div className="flex flex-wrap gap-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = type === tab.key;
          return (
            <Link
              key={tab.key}
              href={tab.href}
              className={cn(
                "inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium",
                active
                  ? "bg-primary text-on-primary"
                  : "border border-border text-secondary",
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {tab.label}
            </Link>
          );
        })}
      </div>

      <Card className="max-w-2xl">
        {type === "restock" ? (
          <RestockForms
            branches={branches}
            variants={options}
            lockedBranchId={shopOnly ? lockedBranchId : null}
            defaultBranchId={branches[0]?.id}
            shopMode={shopOnly}
          />
        ) : type === "prices" ? (
          <ImportPricesForm />
        ) : (
          <ImportSalesForm
            branches={branches}
            lockedBranchId={shopOnly ? lockedBranchId : null}
            defaultBranchId={branches[0]?.id}
          />
        )}
      </Card>
    </div>
  );
}
