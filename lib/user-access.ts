import type { Prisma } from "@prisma/client";

import { ROLES, type RoleName } from "@/lib/permissions";

/** Stored names that count as each role (legacy names included). */
const STORED_NAMES: Record<RoleName, string[]> = {
  [ROLES.ADMIN]: [ROLES.ADMIN, "Manager"],
  [ROLES.ACCOUNTANT]: [ROLES.ACCOUNTANT],
  [ROLES.SHOP_MANAGER]: [ROLES.SHOP_MANAGER, "Shop"],
  [ROLES.SALESPERSON]: [ROLES.SALESPERSON],
  [ROLES.STOCK_MANAGER]: [ROLES.STOCK_MANAGER],
};

export const ORG_WIDE_STORED_ROLE_NAMES = [
  ...STORED_NAMES[ROLES.ADMIN],
  ...STORED_NAMES[ROLES.ACCOUNTANT],
];

/** Find a role row by canonical name, accepting legacy names. */
export async function findRoleByName(
  tx: Prisma.TransactionClient,
  role: RoleName,
) {
  return tx.role.findFirst({
    where: { name: { in: STORED_NAMES[role] } },
    orderBy: { name: "asc" },
  });
}

/**
 * Shop-scoped users whose every shop is in `branchIds` (and who have at
 * least one of them) — i.e. users left with no shop if those shops go away.
 */
export function usersOnlyInBranches(branchIds: string[]): Prisma.UserWhereInput {
  return {
    role: { name: { notIn: ORG_WIDE_STORED_ROLE_NAMES } },
    branchAccess: {
      some: { branchId: { in: branchIds } },
      every: { branchId: { in: branchIds } },
    },
  };
}
