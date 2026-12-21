import type { ExpenseCategory, Prisma } from "@prisma/client";
import type { Session } from "next-auth";

import { businessDayKey, startOfBusinessDayKey, startOfBusinessMonth } from "@/lib/business-time";
import type { ExpenseFilter } from "@/lib/expense-metrics";
import { isShopScopedRole } from "@/lib/permissions";
import { expenseCategories } from "@/lib/validations/expenses";

export type ExpenseFilterParams = {
  from?: string;
  to?: string;
  shop?: string;
  category?: string;
  voided?: string;
};

export type ParsedExpenseFilters = {
  fromKey: string;
  toKey: string;
  /** Shops in scope: the user's own shop, or the selected / all shops for HQ. */
  branchIds: string[];
  /** Selected shop (HQ only); undefined = all shops. */
  shopId?: string;
  category?: ExpenseCategory;
  includeVoided: boolean;
  metrics: ExpenseFilter;
};

const nextDay = (key: string) =>
  startOfBusinessDayKey(businessDayKey(new Date(startOfBusinessDayKey(key)!.getTime() + 36 * 3600_000)))!;

/**
 * Expense filters from the URL, limited to what the user may see:
 * shop users always get their active shop, whatever the URL says.
 */
export function parseExpenseFilters(
  session: Session,
  allShopIds: string[],
  params: ExpenseFilterParams = {},
): ParsedExpenseFilters {
  const today = businessDayKey(new Date());
  let fromKey =
    params.from && startOfBusinessDayKey(params.from) ? params.from : businessDayKey(startOfBusinessMonth());
  let toKey = params.to && startOfBusinessDayKey(params.to) ? params.to : today;
  if (fromKey > toKey) [fromKey, toKey] = [toKey, fromKey];

  let branchIds: string[];
  let shopId: string | undefined;
  if (isShopScopedRole(session.user.role.name)) {
    branchIds = [session.user.branch?.id ?? "__no_branch__"];
  } else if (params.shop && allShopIds.includes(params.shop)) {
    shopId = params.shop;
    branchIds = [params.shop];
  } else {
    branchIds = allShopIds;
  }

  const category = (expenseCategories as readonly string[]).includes(params.category ?? "")
    ? (params.category as ExpenseCategory)
    : undefined;

  return {
    fromKey,
    toKey,
    branchIds,
    shopId,
    category,
    includeVoided: params.voided === "1",
    metrics: { branchIds, from: startOfBusinessDayKey(fromKey)!, to: nextDay(toKey), category },
  };
}

/** Where clause for listing expenses (voided ones only when asked for). */
export function expenseListWhere(f: ParsedExpenseFilters): Prisma.ExpenseWhereInput {
  return {
    branchId: { in: f.branchIds },
    expenseDate: { gte: f.metrics.from, lt: f.metrics.to },
    ...(f.category ? { category: f.category } : {}),
    ...(f.includeVoided ? {} : { voidedAt: null }),
  };
}
