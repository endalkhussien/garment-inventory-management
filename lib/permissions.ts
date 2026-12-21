/**
 * Roles, permissions and route access rules.
 *
 * Pure module (no Prisma / Node APIs) so it can run in middleware (edge),
 * server components, server actions and client components alike.
 *
 * Two kinds of role:
 * - Organisation-wide (Admin, Accountant): see every shop.
 * - Shop-scoped (Shop Manager, Salesperson, Stock Manager): only the shops
 *   granted through UserBranchAccess.
 */

export const ROLES = {
  ADMIN: "Admin",
  ACCOUNTANT: "Accountant",
  SHOP_MANAGER: "Shop Manager",
  SALESPERSON: "Salesperson",
  STOCK_MANAGER: "Stock Manager",
} as const;

export type RoleName = (typeof ROLES)[keyof typeof ROLES];

/** Legacy role names still present in older databases. */
const ROLE_ALIASES: Record<string, RoleName> = {
  Manager: ROLES.ADMIN,
  Shop: ROLES.SHOP_MANAGER,
};

export const ALL_ROLES: RoleName[] = Object.values(ROLES);

export const ROLE_DESCRIPTIONS: Record<RoleName, string> = {
  [ROLES.ADMIN]: "System administrator — full access to every shop",
  [ROLES.ACCOUNTANT]: "Finance, expenses, payroll and reports across all shops",
  [ROLES.SHOP_MANAGER]: "Runs assigned shops — sales, stock, staff, expenses",
  [ROLES.SALESPERSON]: "Sells in assigned shops",
  [ROLES.STOCK_MANAGER]: "Receives and manages stock in assigned shops",
};

export const PERMISSIONS = [
  "dashboard.view",
  "activity.view",
  "products.view",
  "products.create",
  "products.manage",
  "pricing.manage",
  "categories.manage",
  "stock.view",
  "stock.receive",
  "stock.transfer",
  "orders.request",
  "orders.review",
  "sales.view",
  "sales.create",
  "sales.return",
  "sales.import",
  "staff.view",
  "staff.manage",
  "expenses.manage",
  "finance.view",
  "money.manage",
  "inventory.central",
  "reports.view",
  "payroll.manage",
  "users.manage",
  "shops.manage",
  "settings.manage",
  "approvals.review",
  "data.export",
  "factory.manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<RoleName, readonly Permission[]> = {
  [ROLES.ADMIN]: PERMISSIONS,
  [ROLES.ACCOUNTANT]: [
    "dashboard.view",
    "activity.view",
    "products.view",
    "stock.view",
    "sales.view",
    "staff.view",
    "expenses.manage",
    "finance.view",
    "money.manage",
    "inventory.central",
    "reports.view",
    "payroll.manage",
    "data.export",
  ],
  [ROLES.SHOP_MANAGER]: [
    "dashboard.view",
    "activity.view",
    "products.view",
    "products.create",
    "stock.view",
    "stock.receive",
    "orders.request",
    "sales.view",
    "sales.create",
    "sales.return",
    "sales.import",
    "staff.view",
    "staff.manage",
    "expenses.manage",
    "data.export",
  ],
  [ROLES.STOCK_MANAGER]: [
    "dashboard.view",
    "activity.view",
    "products.view",
    "products.create",
    "stock.view",
    "stock.receive",
    "orders.request",
    "sales.view",
  ],
  [ROLES.SALESPERSON]: [
    "dashboard.view",
    "products.view",
    "stock.view",
    "sales.view",
    "sales.create",
  ],
};

const ORG_WIDE_ROLES: readonly RoleName[] = [ROLES.ADMIN, ROLES.ACCOUNTANT];

/** Map a stored role name (including legacy aliases) to a known role. */
export function normalizeRole(roleName?: string | null): RoleName | null {
  if (!roleName) return null;
  if ((ALL_ROLES as string[]).includes(roleName)) return roleName as RoleName;
  return ROLE_ALIASES[roleName] ?? null;
}

export function roleHasPermission(
  roleName: string | null | undefined,
  permission: Permission,
): boolean {
  const role = normalizeRole(roleName);
  if (!role) return false;
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function permissionsForRole(roleName?: string | null): Permission[] {
  const role = normalizeRole(roleName);
  return role ? [...ROLE_PERMISSIONS[role]] : [];
}

/** Admin / Accountant: data across every shop. */
export function isOrgWideRole(roleName?: string | null): boolean {
  const role = normalizeRole(roleName);
  return role !== null && ORG_WIDE_ROLES.includes(role);
}

/** Shop Manager / Salesperson / Stock Manager: limited to assigned shops. */
export function isShopScopedRole(roleName?: string | null): boolean {
  const role = normalizeRole(roleName);
  return role !== null && !ORG_WIDE_ROLES.includes(role);
}

/** Full administrator (also the legacy "Manager" role). */
export function isAdministrator(roleName?: string | null): boolean {
  return normalizeRole(roleName) === ROLES.ADMIN;
}

type RouteRule = {
  match: (path: string) => boolean;
  permission: Permission | null;
};

function prefix(p: string) {
  return (path: string) => path === p || path.startsWith(`${p}/`);
}

/**
 * First matching rule wins, so list specific paths before their parents.
 * `permission: null` means any signed-in user.
 */
const ROUTE_RULES: RouteRule[] = [
  { match: (p) => p === "/", permission: "dashboard.view" },
  { match: prefix("/account"), permission: null },
  { match: prefix("/activity"), permission: "activity.view" },

  {
    match: (p) => /^\/products\/[^/]+\/variants\/[^/]+\/pricing(\/|$)/.test(p),
    permission: "pricing.manage",
  },
  { match: prefix("/products/new"), permission: "products.create" },
  { match: prefix("/products"), permission: "products.view" },

  { match: prefix("/shops/finance"), permission: "finance.view" },
  { match: prefix("/finance"), permission: "finance.view" },
  { match: prefix("/api/export/money"), permission: "finance.view" },
  { match: prefix("/shops/expenses"), permission: "expenses.manage" },
  { match: prefix("/api/export/expenses"), permission: "expenses.manage" },
  { match: prefix("/shops/stock"), permission: "stock.view" },
  { match: prefix("/api/export/stock"), permission: "stock.view" },
  { match: prefix("/api/sales/products"), permission: "sales.create" },
  { match: prefix("/shops/restock"), permission: "stock.receive" },
  { match: prefix("/shops/sales"), permission: "sales.import" },
  { match: prefix("/shops/import"), permission: "sales.import" },
  { match: prefix("/shops/staff"), permission: "staff.view" },
  { match: prefix("/shops/orders"), permission: "orders.review" },
  { match: prefix("/shops/transfers"), permission: "stock.transfer" },

  { match: prefix("/sales"), permission: "sales.view" },
  { match: prefix("/central"), permission: "inventory.central" },

  { match: prefix("/setup/shops"), permission: "shops.manage" },
  { match: prefix("/setup/branches"), permission: "shops.manage" },
  { match: prefix("/setup/categories"), permission: "categories.manage" },
  { match: prefix("/setup"), permission: "settings.manage" },
  { match: prefix("/users"), permission: "users.manage" },

  { match: prefix("/approvals"), permission: "approvals.review" },
  { match: prefix("/payroll"), permission: "payroll.manage" },
  { match: prefix("/reports"), permission: "reports.view" },

  // Manufacturing modules: frozen, administrator only.
  { match: prefix("/production"), permission: "factory.manage" },
  { match: prefix("/inventory"), permission: "factory.manage" },

  { match: prefix("/api/export/data"), permission: "data.export" },
  { match: prefix("/api/export/restock-template"), permission: "stock.receive" },
  { match: prefix("/api/health"), permission: null },
];

/** Permission a path needs; undefined when no rule matches (left to the page). */
export function permissionForPath(path: string): Permission | null | undefined {
  const rule = ROUTE_RULES.find((r) => r.match(path));
  return rule ? rule.permission : undefined;
}

export function canAccessPath(
  roleName: string | null | undefined,
  path: string,
): boolean {
  if (!normalizeRole(roleName)) return false;
  const permission = permissionForPath(path);
  if (permission === undefined || permission === null) return true;
  return roleHasPermission(roleName, permission);
}
