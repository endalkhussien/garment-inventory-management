import { getServerSession } from "next-auth";
import { NextResponse, type NextRequest } from "next/server";

import { logSuccess } from "@/lib/activity-log";
import { authOptions } from "@/lib/auth";
import { businessDayKey } from "@/lib/business-time";
import { expenseListWhere, parseExpenseFilters } from "@/lib/expense-filters";
import { addSheet, createWorkbook, moneyNumber, writeWorkbookBuffer } from "@/lib/export/workbook";
import { isShopScopedRole, roleHasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { expenseCategoryLabels } from "@/lib/validations/expenses";

/** Expenses for the filters on the expenses page, as .xlsx (one sheet of entries, one summary). */
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!roleHasPermission(session.user.role?.name, "expenses.manage")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const shops = await prisma.branch.findMany({
    where: isShopScopedRole(session.user.role.name)
      ? { id: session.user.branch?.id ?? "__none__" }
      : { isShop: true, isActive: true },
    select: { id: true, name: true },
  });
  const f = parseExpenseFilters(
    session,
    shops.map((s) => s.id),
    Object.fromEntries(request.nextUrl.searchParams.entries()),
  );

  const expenses = await prisma.expense.findMany({
    where: expenseListWhere(f),
    include: {
      branch: { select: { name: true } },
      createdBy: { select: { name: true, username: true } },
      moneyAccount: { select: { name: true } },
    },
    orderBy: [{ expenseDate: "asc" }, { createdAt: "asc" }],
  });

  const headers = ["Date", "Shop", "Category", "Title", "Amount", "Paid from", "Note", "Recorded by", "Voided", "Void reason"];
  const rows = expenses.map((e) => ({
    Date: businessDayKey(e.expenseDate),
    Shop: e.branch.name,
    Category: expenseCategoryLabels[e.category],
    Title: e.title,
    Amount: moneyNumber(e.amount),
    "Paid from": e.moneyAccount?.name ?? "",
    Note: e.note ?? "",
    "Recorded by": e.createdBy?.name || e.createdBy?.username || "",
    Voided: e.voidedAt ? "Yes" : "",
    "Void reason": e.voidReason ?? "",
  }));

  // Summary: shop x category, voided entries left out.
  const summary = new Map<string, number>();
  for (const e of expenses) {
    if (e.voidedAt) continue;
    const key = `${e.branch.name}\u0000${expenseCategoryLabels[e.category]}`;
    summary.set(key, (summary.get(key) ?? 0) + Number(e.amount));
  }
  const summaryRows = Array.from(summary.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, amount]) => {
      const [shop, category] = key.split("\u0000");
      return { Shop: shop, Category: category, Amount: Math.round(amount * 100) / 100 };
    });

  const workbook = createWorkbook();
  addSheet(workbook, "Summary", ["Shop", "Category", "Amount"], summaryRows);
  addSheet(workbook, "Expenses", headers, rows);
  const filename = `expenses-${f.fromKey}-to-${f.toKey}.xlsx`;

  await logSuccess({
    action: "EXPORT",
    entityType: "Expense",
    title: "Expenses exported",
    message: `${filename} · ${rows.length} rows`,
    userId: session.user.id,
    branchId: session.user.branch?.id,
    href: "/shops/expenses",
  });

  return new NextResponse(new Uint8Array(writeWorkbookBuffer(workbook)), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
