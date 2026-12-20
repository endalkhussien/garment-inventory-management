import { ProductForm } from "@/components/products/product-form";
import { Card } from "@/components/ui/card";
import { roleHasPermission } from "@/lib/permissions";
import { getShopBranchId, isShopRole, requireAdminOrShop } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";

export default async function NewProductPage() {
  const session = await requireAdminOrShop();
  // Without pricing.manage the product is created unpriced, awaiting HQ.
  const shopMode = !roleHasPermission(session.user.role.name, "pricing.manage");
  const shopScoped = isShopRole(session.user.role.name);
  const lockedBranchId = getShopBranchId(session);

  const [categories, branches] = await Promise.all([
    prisma.productCategory.findMany({
      where: {
        isActive: true,
        name: { in: ["Male", "Ladies", "Kids"] },
      },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    shopScoped
      ? Promise.resolve(
          lockedBranchId
            ? await prisma.branch.findMany({
                where: { id: lockedBranchId },
                select: { id: true, name: true },
              })
            : [],
        )
      : prisma.branch.findMany({
          where: { isActive: true, isShop: true },
          orderBy: { name: "asc" },
          select: { id: true, name: true },
        }),
  ]);

  return (
    <div className="space-y-4">
      <h1 className="page-title">New product</h1>
      <Card>
        <ProductForm
          mode="create"
          categories={categories}
          shopMode={shopMode}
          branches={branches}
          defaultBranchId={lockedBranchId ?? branches[0]?.id}
        />
      </Card>
    </div>
  );
}
