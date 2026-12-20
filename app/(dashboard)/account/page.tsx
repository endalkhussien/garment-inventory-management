import {
  ChangePasswordForm,
  ProfileForm,
} from "@/components/account/account-forms";
import { SessionList } from "@/components/account/session-list";
import { ExportDataCard } from "@/components/setup/export-data-card";
import { Card } from "@/components/ui/card";
import { roleHasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { isShopRole, requireSession } from "@/lib/rbac";
import { listOpenSessions } from "@/lib/user-sessions";

/** "Chrome on Windows" from a user-agent string. */
function describeDevice(ua: string | null): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad/.test(ua)
        ? "iOS"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : null;
  return os ? `${browser} on ${os}` : browser;
}

export default async function AccountPage() {
  const session = await requireSession();
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    include: { role: true },
  });

  if (!user) {
    return <p className="text-sm text-danger">User not found.</p>;
  }

  const sessions = (await listOpenSessions(user.id)).map((s) => ({
    id: s.id,
    device: describeDevice(s.userAgent),
    ipAddress: s.ipAddress,
    createdAt: s.createdAt.toISOString(),
    lastSeenAt: s.lastSeenAt.toISOString(),
    current: s.id === session.sessionId,
  }));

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
        <p className="mt-2 text-xs text-muted">
          Changing your password signs you out on every other device.
        </p>
      </Card>

      <Card>
        <h2 className="mb-3 text-sm font-semibold">Where you are signed in</h2>
        <SessionList sessions={sessions} />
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
