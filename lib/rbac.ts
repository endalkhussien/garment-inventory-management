import { getServerSession, type Session } from "next-auth";
import { redirect } from "next/navigation";

import { authOptions } from "@/lib/auth";
import {
  isAdministrator,
  isOrgWideRole,
  isShopScopedRole,
  roleHasPermission,
  type Permission,
} from "@/lib/permissions";

export {
  ROLE_ADMIN,
  ROLE_SHOP_MANAGER,
  isAdminRole,
  isShopRole,
  canAccessPath,
} from "@/lib/rbac-shared";

export type AuthResult =
  | { ok: true; session: Session }
  | { ok: false; error: string };

function hasValidUser(session: Session | null): session is Session {
  return Boolean(session?.user?.id && session.user.role?.name);
}

/** Pages: signed-in user or redirect to login. */
export async function requireSession() {
  const session = await getServerSession(authOptions);
  if (!hasValidUser(session)) {
    redirect("/login?error=SessionEnded");
  }
  return session;
}

/** Pages: user must hold `permission`, otherwise back to the dashboard. */
export async function requirePermission(permission: Permission) {
  const session = await requireSession();
  if (!roleHasPermission(session.user.role.name, permission)) {
    redirect("/");
  }
  return session;
}

/** Pages: full administrator only. */
export async function requireAdmin() {
  const session = await requireSession();
  if (!isAdministrator(session.user.role?.name)) {
    redirect("/");
  }
  return session;
}

/** Pages: anyone who can see the product catalogue. */
export async function requireAdminOrShop() {
  return requirePermission("products.view");
}

/**
 * Server actions: check the signed-in user holds `permission`.
 * Returns an error instead of redirecting so forms can show it.
 */
export async function authorize(permission: Permission): Promise<AuthResult> {
  const session = await getServerSession(authOptions);
  if (!hasValidUser(session)) {
    return { ok: false, error: "Please sign in again." };
  }
  if (!roleHasPermission(session.user.role.name, permission)) {
    return { ok: false, error: "You do not have permission to do this." };
  }
  return { ok: true, session };
}

/** Whether the user may act on `branchId` (org-wide roles may act anywhere). */
export function canUseBranch(session: Session, branchId: string | null | undefined) {
  if (!branchId) return false;
  if (isOrgWideRole(session.user.role.name)) return true;
  return session.user.branches.some((b) => b.id === branchId);
}

/**
 * Which shop an operation applies to.
 * - Shop-scoped users: the requested shop if they have access to it,
 *   otherwise their active shop.
 * - Org-wide users: the requested shop (required).
 */
export function resolveActingBranch(
  session: Session,
  requestedBranchId?: string | null,
): { branchId: string; error?: undefined } | { branchId?: undefined; error: string } {
  const requested = requestedBranchId?.trim() || null;

  if (isShopScopedRole(session.user.role.name)) {
    if (requested && canUseBranch(session, requested)) {
      return { branchId: requested };
    }
    if (requested && !canUseBranch(session, requested)) {
      return { error: "You do not have access to that shop." };
    }
    const active = session.user.branch?.id;
    if (!active) {
      return { error: "Your account is not assigned to a shop." };
    }
    return { branchId: active };
  }

  if (!requested) {
    return { error: "Select a shop." };
  }
  return { branchId: requested };
}

/**
 * Prisma `where` fragment limiting rows to what the user may see:
 * nothing extra for org-wide roles, the active shop for shop-scoped roles.
 * A shop-scoped user without a shop matches nothing (never everything).
 */
export function branchScope(session: Session): { branchId?: string } {
  if (!isShopScopedRole(session.user.role.name)) return {};
  return { branchId: session.user.branch?.id ?? "__no_branch__" };
}

/** Active shop for shop-scoped users; null for org-wide users. */
export function getShopBranchId(session: {
  user: { role: { name: string }; branch: { id: string } | null };
}) {
  if (isShopScopedRole(session.user.role.name)) {
    return session.user.branch?.id ?? null;
  }
  return null;
}
