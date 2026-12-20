"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { recordActionResult } from "@/lib/activity-log";
import { prisma } from "@/lib/prisma";
import { authorize, canUseBranch, resolveActingBranch } from "@/lib/rbac";
import {
  expenseSchema,
  type ExpenseInput,
} from "@/lib/validations/expenses";

export type ActionResult = {
  success: boolean;
  error?: string;
  id?: string;
};

function emptyToNull(value?: string | null) {
  if (!value || value.trim() === "") return null;
  return value;
}

async function resolveExpenseBranch(requestedBranchId: string) {
  const auth = await authorize("expenses.manage");
  if (!auth.ok) {
    return { branchId: "", error: auth.error, userId: null as string | null };
  }
  const resolved = resolveActingBranch(auth.session, requestedBranchId);
  if (resolved.error !== undefined) {
    return { branchId: "", error: resolved.error, userId: auth.session.user.id };
  }
  return { branchId: resolved.branchId, userId: auth.session.user.id };
}

export async function createExpense(
  input: ExpenseInput,
): Promise<ActionResult> {
  const parsed = expenseSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }

  const resolved = await resolveExpenseBranch(parsed.data.branchId);
  if (resolved.error) return { success: false, error: resolved.error };

  try {
    const expense = await prisma.expense.create({
      data: {
        branchId: resolved.branchId,
        category: parsed.data.category,
        title: parsed.data.title,
        amount: new Prisma.Decimal(parsed.data.amount),
        expenseDate: new Date(parsed.data.expenseDate),
        note: emptyToNull(parsed.data.note),
        createdById: resolved.userId,
      },
    });

    revalidatePath("/shops/finance");
    revalidatePath("/central");
    revalidatePath("/");
    return recordActionResult(
      { success: true, id: expense.id },
      {
        action: "CREATE",
        entityType: "Expense",
        entityId: expense.id,
        title: `Expense · ${parsed.data.title}`,
        successMessage: `${parsed.data.category} · ETB ${Number(parsed.data.amount).toLocaleString("en-ET", { minimumFractionDigits: 2 })}`,
        branchId: resolved.branchId,
        href: "/shops/finance",
      },
    );
  } catch {
    return recordActionResult(
      { success: false, error: "Could not save expense." },
      {
        action: "CREATE",
        entityType: "Expense",
        title: "Create expense",
        branchId: resolved.branchId,
      },
    );
  }
}

export async function deleteExpense(id: string): Promise<ActionResult> {
  const auth = await authorize("expenses.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const expense = await prisma.expense.findUnique({ where: { id } });
  if (!expense) {
    return { success: false, error: "Expense not found." };
  }

  if (!canUseBranch(auth.session, expense.branchId)) {
    return { success: false, error: "You do not have access to that shop." };
  }

  try {
    await prisma.expense.delete({ where: { id } });
    revalidatePath("/shops/finance");
    revalidatePath("/central");
    return { success: true, id };
  } catch {
    return { success: false, error: "Could not delete expense." };
  }
}
