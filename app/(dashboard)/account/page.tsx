import {
  ChangePasswordForm,
  ProfileForm,
} from "@/components/account/account-forms";
import { ExportDataCard } from "@/components/setup/export-data-card";
import { Card } from "@/components/ui/card";
import { roleHasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { isShopRole, requireSession } from "@/lib/rbac";

export default async function AccountPage() {
  const session = await requireSession();
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    include: { role: true },
  });

  if (!user) {
    return <p className="text-sm text-danger">User not found.</p>;
  }

  const shopUser = isShopRole(user.role.name);
  const activeShop = session.user.branch;
  const canExport = roleHasPermission(user.role.name, "data.export");

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">My account</h1>
        <p className="mt-1 text-sm text-muted">
          Change your username or password anytime.{" "}
          {shopUser && activeShop
            ? `You are working in ${activeShop.name}.`
            : null}
        </p>
      </div>

      <Card>
        <h2 className="mb-3 text-sm font-semibold">Profile</h2>
        <ProfileForm
          name={user.name ?? ""}
          username={user.username ?? ""}
        />
      </Card>

      <Card>
        <h2 className="mb-3 text-sm font-semibold">Change password</h2>
        <ChangePasswordForm />
      </Card>

      {shopUser && canExport ? (
        <Card>
          <ExportDataCard
            mode="shop"
            shopLabel={activeShop?.name ?? undefined}
          />
        </Card>
      ) : null}
    </div>
  );
}
