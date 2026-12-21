"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { recordActionResult } from "@/lib/activity-log";
import { businessDayKey, startOfBusinessDayKey } from "@/lib/business-time";
import { computeShopCommission, formatCommissionRate } from "@/lib/commission";
import { formatEtb } from "@/lib/format";
import { prisma } from "@/lib/prisma";
import { authorize, canUseBranch, resolveActingBranch } from "@/lib/rbac";
import { salesTotals } from "@/lib/sales-metrics";
import {
  commissionPeriodSchema,
  expenseCategoryLabels,
  expenseSchema,
  voidExpenseSchema,
  type ExpenseInput,
} from "@/lib/validations/expenses";

export type ActionResult = {
  success: boolean;
  error?: string;
  id?: string;
};

function refresh() {
  for (const path of ["/shops/expenses", "/shops/finance", "/central", "/", "/finance/money", "/finance/accounts"]) {
    revalidatePath(path);
  }
}

export async function createExpense(input: ExpenseInput): Promise<ActionResult> {
  const auth = await authorize("expenses.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const parsed = expenseSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }
  const data = parsed.data;

  const resolved = resolveActingBranch(auth.session, data.branchId);
  if (resolved.error !== undefined) return { success: false, error: resolved.error };
  const branchId = resolved.branchId;

  const shop = await prisma.branch.findUnique({ where: { id: branchId } });
  if (!shop || !shop.isActive) return { success: false, error: "Shop not found or closed." };

  const expenseDate = startOfBusinessDayKey(data.expenseDate);
  if (!expenseDate) return { success: false, error: "Enter a valid date." };
  if (data.expenseDate > businessDayKey(new Date())) {
    return { success: false, error: "The expense date cannot be in the future." };
  }

  if (data.moneyAccountId) {
    const account = await prisma.moneyAccount.findUnique({ where: { id: data.moneyAccountId } });
    if (!account || !account.isActive) {
      return { success: false, error: "That money account was not found or is closed." };
    }
    if (account.branchId && account.branchId !== branchId) {
      return { success: false, error: "Pay from this shop's own account or a business-wide one." };
    }
    if (expenseDate < account.openingDate) {
      return {
        success: false,
        error: `${account.name} starts on ${businessDayKey(account.openingDate)}; earlier payments are part of its opening balance.`,
      };
    }
  }

  const label = expenseCategoryLabels[data.category];
  try {
    const expense = await prisma.expense.create({
      data: {
        branchId,
        category: data.category,
        title: data.title,
        amount: new Prisma.Decimal(data.amount),
        expenseDate,
        note: data.note?.trim() || null,
        moneyAccountId: data.moneyAccountId,
        createdById: auth.session.user.id,
      },
    });
    refresh();
    return recordActionResult(
      { success: true, id: expense.id },
      {
        action: "CREATE",
        entityType: "Expense",
        entityId: expense.id,
        title: `Expense · ${data.title}`,
        successMessage: `${label} · ${formatEtb(data.amount)} · ${shop.name}`,
        branchId,
        href: "/shops/expenses",
      },
    );
  } catch {
    return recordActionResult(
      { success: false, error: "Could not save expense." },
      { action: "CREATE", entityType: "Expense", title: "Create expense", branchId },
    );
  }
}

/** Expenses are never deleted: a mistake is voided with a reason and stays visible. */
export async function voidExpense(input: { id: string; reason: string }): Promise<ActionResult> {
  const auth = await authorize("expenses.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const parsed = voidExpenseSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message };

  const expense = await prisma.expense.findUnique({ where: { id: parsed.data.id } });
  if (!expense || !canUseBranch(auth.session, expense.branchId)) {
    return { success: false, error: "Expense not found." };
  }

  const { count } = await prisma.expense.updateMany({
    where: { id: expense.id, voidedAt: null },
    data: { voidedAt: new Date(), voidReason: parsed.data.reason, voidedById: auth.session.user.id },
  });
  if (count === 0) return { success: false, error: "Expense not found or already voided." };

  refresh();
  return recordActionResult(
    { success: true, id: expense.id },
    {
      action: "UPDATE",
      entityType: "Expense",
      entityId: expense.id,
      title: `Expense voided · ${expense.title}`,
      successMessage: `${formatEtb(Number(expense.amount))} · ${parsed.data.reason}`,
      branchId: expense.branchId,
      href: "/shops/expenses",
    },
  );
}

export type CommissionPreview = {
  success: boolean;
  error?: string;
  total?: number;
  unitsSold?: number;
  netSales?: number;
  staff?: { name: string; rate: string; amount: number }[];
};

/**
 * Commission due for a shop's active staff over a period, from that shop's
 * sales (see lib/commission.ts). Used to fill in a "Sales commission" expense.
 */
export async function commissionForPeriod(input: {
  branchId: string;
  from: string;
  to: string;
}): Promise<CommissionPreview> {
  const auth = await authorize("expenses.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const parsed = commissionPeriodSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message };

  const resolved = resolveActingBranch(auth.session, parsed.data.branchId);
  if (resolved.error !== undefined) return { success: false, error: resolved.error };

  const from = startOfBusinessDayKey(parsed.data.from);
  const toDay = startOfBusinessDayKey(parsed.data.to);
  if (!from || !toDay || from > toDay) return { success: false, error: "Pick a valid period." };
  // Inclusive end day: up to the start of the following business day.
  const to = startOfBusinessDayKey(businessDayKey(new Date(toDay.getTime() + 36 * 3600_000)))!;

  const [staff, totals] = await Promise.all([
    prisma.employee.findMany({
      where: { branchId: resolved.branchId, isActive: true },
      orderBy: { name: "asc" },
    }),
    salesTotals({ branchIds: [resolved.branchId], from, to }),
  ]);

  const sales = { unitsSold: totals.unitsSold, revenue: totals.netSales };
  const rows = staff
    .map((e) => ({ name: e.name, rate: formatCommissionRate(e), amount: computeShopCommission(e, sales) }))
    .filter((r) => r.amount !== 0);
  const total = Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100;

  return { success: true, total, unitsSold: totals.unitsSold, netSales: totals.netSales, staff: rows };
}
