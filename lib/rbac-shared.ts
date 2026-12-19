/**
 * Edge-safe role helpers (used by middleware and client components).
 * The role/permission model itself lives in `lib/permissions.ts`.
 */
import {
  ROLES,
  canAccessPath,
  isAdministrator,
  isOrgWideRole,
  isShopScopedRole,
} from "@/lib/permissions";

export const ROLE_ADMIN = ROLES.ADMIN;
export const ROLE_SHOP_MANAGER = ROLES.SHOP_MANAGER;

/**
 * Organisation-wide role (Admin, Accountant): sees data for every shop.
 * Use for data scoping only — check authority with permissions.
 */
export function isAdminRole(roleName?: string | null) {
  return isOrgWideRole(roleName);
}

/** Shop-scoped role (Shop Manager, Salesperson, Stock Manager). */
export function isShopRole(roleName?: string | null) {
  return isShopScopedRole(roleName);
}

export { canAccessPath, isAdministrator };
