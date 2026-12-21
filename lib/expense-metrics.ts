/** Expense totals per shop, category and business day, summed in the database. */
import { Prisma } from "@prisma/client";

import { BUSINESS_TIME_ZONE } from "@/lib/business-time";
import { prisma } from "@/lib/prisma";
import { utcTimestamp } from "@/lib/sql-time";

export type ExpenseFilter = { branchIds: string[]; from: Date; to?: Date };

const round2 = (n: number) => Math.round(n * 100) / 100;

function where(f: ExpenseFilter): Prisma.ExpenseWhereInput {
  return {
    branchId: { in: f.branchIds },
    expenseDate: { gte: f.from, ...(f.to ? { lt: f.to } : {}) },
  };
}

export async function expensesByBranch(f: ExpenseFilter): Promise<Map<string, number>> {
  const result = new Map<string, number>(f.branchIds.map((id) => [id, 0]));
  if (f.branchIds.length === 0) return result;
  const rows = await prisma.expense.groupBy({
    by: ["branchId"],
    where: where(f),
    _sum: { amount: true },
  });
  for (const r of rows) result.set(r.branchId, round2(Number(r._sum.amount ?? 0)));
  return result;
}

export async function expensesByCategory(f: ExpenseFilter): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (f.branchIds.length === 0) return result;
  const rows = await prisma.expense.groupBy({
    by: ["category"],
    where: where(f),
    _sum: { amount: true },
  });
  for (const r of rows) result.set(r.category, round2(Number(r._sum.amount ?? 0)));
  return result;
}

/** Expenses per business day ("YYYY-MM-DD"). */
export async function expensesByDay(f: ExpenseFilter): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (f.branchIds.length === 0) return result;
  const rows = await prisma.$queryRaw<{ day: string; amount: unknown }[]>`
    SELECT to_char((e."expenseDate" AT TIME ZONE 'UTC') AT TIME ZONE ${BUSINESS_TIME_ZONE}, 'YYYY-MM-DD') AS "day",
           COALESCE(SUM(e."amount"), 0) AS "amount"
    FROM "Expense" e
    WHERE e."branchId" IN (${Prisma.join(f.branchIds)})
      AND e."expenseDate" >= ${utcTimestamp(f.from)}
      ${f.to ? Prisma.sql`AND e."expenseDate" < ${utcTimestamp(f.to)}` : Prisma.empty}
    GROUP BY 1`;
  for (const r of rows) result.set(r.day, round2(Number(r.amount)));
  return result;
}
