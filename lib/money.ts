import { Prisma, type ExpenseCategory, type MoneyEntryType } from "@prisma/client";

import { BUSINESS_TIME_ZONE, businessDayKey } from "@/lib/business-time";
import { prisma } from "@/lib/prisma";
import { utcTimestamp } from "@/lib/sql-time";

/**
 * Money accounts: balances and history.
 *
 * Nothing is recorded twice. An account's balance is its opening balance plus,
 * from its opening date on:
 * - money movements (capital in, other income and transfers in; drawings and
 *   transfers out), voided ones left out;
 * - the sale payments that land in it (returns are negative payments);
 * - shop expenses paid from it, voided ones left out.
 *
 * A sale payment lands in the account set up for its payment method at the
 * sale's shop, or else in the business-wide account for that method. Payments
 * with no matching account are "not assigned" and shown separately.
 */

const IN_TYPES: MoneyEntryType[] = ["CAPITAL_IN", "OTHER_INCOME"];

/** Each sale payment with the account it lands in (null: none set up). */
const ROUTED_PAYMENTS = Prisma.sql`
  SELECT p."amount", p."method", s."createdAt", s."branchId",
         COALESCE(shop_acc."id", any_acc."id") AS "accountId"
  FROM "Payment" p
  JOIN "Sale" s ON s."id" = p."saleId"
  LEFT JOIN "MoneyAccount" shop_acc
    ON shop_acc."paymentMethod" = p."method" AND shop_acc."branchId" = s."branchId"
  LEFT JOIN "MoneyAccount" any_acc
    ON any_acc."paymentMethod" = p."method" AND any_acc."branchId" IS NULL
`;

export type AccountBalance = {
  openingBalance: number;
  /** Capital, other income and transfers in. */
  moneyIn: number;
  /** Drawings and transfers out. */
  moneyOut: number;
  /** Net sale payments (after returns). */
  salesReceipts: number;
  /** Shop expenses paid from the account. */
  expensesPaid: number;
  balance: number;
};

/** Balance of every account, counting up to (not including) `before`. */
export async function accountBalances(before?: Date): Promise<Map<string, AccountBalance>> {
  const until = before ? Prisma.sql`AND e."entryDate" < ${utcTimestamp(before)}` : Prisma.empty;
  const untilSale = before ? Prisma.sql`AND r."createdAt" < ${utcTimestamp(before)}` : Prisma.empty;

  const untilExpense = before ? Prisma.sql`AND x."expenseDate" < ${utcTimestamp(before)}` : Prisma.empty;

  const [accounts, entries, receipts, expenses] = await Promise.all([
    prisma.moneyAccount.findMany({ select: { id: true, openingBalance: true } }),
    prisma.$queryRaw<{ id: string; moneyIn: Prisma.Decimal; moneyOut: Prisma.Decimal }[]>`
      SELECT a."id",
        COALESCE(SUM(CASE
          WHEN e."accountId" = a."id" AND e."type"::text IN (${Prisma.join(IN_TYPES)}) THEN e."amount"
          WHEN e."toAccountId" = a."id" THEN e."amount"
          ELSE 0 END), 0) AS "moneyIn",
        COALESCE(SUM(CASE
          WHEN e."accountId" = a."id" AND e."type"::text NOT IN (${Prisma.join(IN_TYPES)}) THEN e."amount"
          ELSE 0 END), 0) AS "moneyOut"
      FROM "MoneyAccount" a
      JOIN "MoneyEntry" e
        ON (e."accountId" = a."id" OR e."toAccountId" = a."id")
       AND e."voidedAt" IS NULL
       AND e."entryDate" >= a."openingDate"
       ${until}
      GROUP BY a."id"
    `,
    prisma.$queryRaw<{ id: string; receipts: Prisma.Decimal }[]>`
      SELECT a."id", COALESCE(SUM(r."amount"), 0) AS "receipts"
      FROM (${ROUTED_PAYMENTS}) r
      JOIN "MoneyAccount" a ON a."id" = r."accountId"
      WHERE r."createdAt" >= a."openingDate" ${untilSale}
      GROUP BY a."id"
    `,
    prisma.$queryRaw<{ id: string; paid: Prisma.Decimal }[]>`
      SELECT a."id", COALESCE(SUM(x."amount"), 0) AS "paid"
      FROM "Expense" x
      JOIN "MoneyAccount" a ON a."id" = x."moneyAccountId"
      WHERE x."voidedAt" IS NULL AND x."expenseDate" >= a."openingDate" ${untilExpense}
      GROUP BY a."id"
    `,
  ]);

  const entryMap = new Map(entries.map((e) => [e.id, e]));
  const receiptMap = new Map(receipts.map((r) => [r.id, Number(r.receipts)]));
  const expenseMap = new Map(expenses.map((x) => [x.id, Number(x.paid)]));
  const result = new Map<string, AccountBalance>();
  for (const account of accounts) {
    const opening = Number(account.openingBalance);
    const e = entryMap.get(account.id);
    const moneyIn = e ? Number(e.moneyIn) : 0;
    const moneyOut = e ? Number(e.moneyOut) : 0;
    const salesReceipts = receiptMap.get(account.id) ?? 0;
    const expensesPaid = expenseMap.get(account.id) ?? 0;
    result.set(account.id, {
      openingBalance: opening,
      moneyIn,
      moneyOut,
      salesReceipts,
      expensesPaid,
      balance: round2(opening + moneyIn - moneyOut + salesReceipts - expensesPaid),
    });
  }
  return result;
}

export type UnassignedPayments = {
  branchId: string;
  method: string;
  amount: number;
  payments: number;
};

/** Sale payments that land in no account, by shop and method (from `since`). */
export async function unassignedPayments(since?: Date): Promise<UnassignedPayments[]> {
  const from = since ? Prisma.sql`AND r."createdAt" >= ${utcTimestamp(since)}` : Prisma.empty;
  const rows = await prisma.$queryRaw<
    { branchId: string; method: string; amount: Prisma.Decimal; payments: bigint }[]
  >`
    SELECT r."branchId", r."method"::text AS "method",
           SUM(r."amount") AS "amount", COUNT(*) AS "payments"
    FROM (${ROUTED_PAYMENTS}) r
    WHERE r."accountId" IS NULL ${from}
    GROUP BY r."branchId", r."method"
    ORDER BY SUM(r."amount") DESC
  `;
  return rows.map((r) => ({
    branchId: r.branchId,
    method: r.method,
    amount: Number(r.amount),
    payments: Number(r.payments),
  }));
}

export type MoneyHistoryType = MoneyEntryType | "SALES" | "EXPENSES";

export type MoneyHistoryFilter = {
  /** Inclusive start (start of a business day). */
  from: Date;
  /** Exclusive end. */
  to: Date;
  accountId?: string;
  /** A movement type, "SALES" for daily sale receipts or "EXPENSES" for shop expenses paid. */
  type?: MoneyHistoryType;
  includeVoided?: boolean;
};

export type MoneyHistoryRow =
  | {
      kind: "entry";
      id: string;
      day: string;
      number: string;
      type: MoneyEntryType;
      accountId: string;
      toAccountId: string | null;
      amount: number;
      description: string;
      reference: string | null;
      createdBy: string | null;
      createdAt: Date;
      voidedAt: Date | null;
      voidReason: string | null;
    }
  | {
      kind: "sales";
      id: string;
      day: string;
      accountId: string;
      amount: number;
      payments: number;
    }
  | {
      kind: "expense";
      id: string;
      day: string;
      accountId: string;
      amount: number;
      category: ExpenseCategory;
      title: string;
      branchId: string;
      createdBy: string | null;
      createdAt: Date;
      voidedAt: Date | null;
      voidReason: string | null;
    };

const HISTORY_LIMIT = 500;

/**
 * Movements plus one "sale receipts" line per account per business day,
 * newest first. Sale receipts before an account's opening date are left out,
 * as they are in its balance.
 */
export async function moneyHistory(
  f: MoneyHistoryFilter,
  limit = HISTORY_LIMIT,
): Promise<{ rows: MoneyHistoryRow[]; truncated: boolean }> {
  const wantEntries = f.type !== "SALES" && f.type !== "EXPENSES";
  const wantSales = f.type === undefined || f.type === "SALES";
  const wantExpenses = f.type === undefined || f.type === "EXPENSES";

  const [entries, sales, expenses] = await Promise.all([
    wantEntries
      ? prisma.moneyEntry.findMany({
          where: {
            entryDate: { gte: f.from, lt: f.to },
            ...(f.type ? { type: f.type as MoneyEntryType } : {}),
            ...(f.accountId
              ? { OR: [{ accountId: f.accountId }, { toAccountId: f.accountId }] }
              : {}),
            ...(f.includeVoided ? {} : { voidedAt: null }),
          },
          include: { createdBy: { select: { name: true, username: true } } },
          orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }],
          take: limit + 1,
        })
      : Promise.resolve([]),
    wantSales
      ? prisma.$queryRaw<
          { day: string; accountId: string; amount: Prisma.Decimal; payments: bigint }[]
        >`
          SELECT to_char((r."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${BUSINESS_TIME_ZONE}, 'YYYY-MM-DD') AS "day",
                 r."accountId", SUM(r."amount") AS "amount", COUNT(*) AS "payments"
          FROM (${ROUTED_PAYMENTS}) r
          JOIN "MoneyAccount" a ON a."id" = r."accountId"
          WHERE r."createdAt" >= ${utcTimestamp(f.from)} AND r."createdAt" < ${utcTimestamp(f.to)}
            AND r."createdAt" >= a."openingDate"
            ${f.accountId ? Prisma.sql`AND r."accountId" = ${f.accountId}` : Prisma.empty}
          GROUP BY 1, r."accountId"
        `
      : Promise.resolve([]),
    wantExpenses
      ? prisma.expense.findMany({
          where: {
            expenseDate: { gte: f.from, lt: f.to },
            moneyAccountId: f.accountId ?? { not: null },
            ...(f.includeVoided ? {} : { voidedAt: null }),
          },
          include: { createdBy: { select: { name: true, username: true } } },
          orderBy: [{ expenseDate: "desc" }, { createdAt: "desc" }],
          take: limit + 1,
        })
      : Promise.resolve([]),
  ]);

  const rows: MoneyHistoryRow[] = [
    ...entries.slice(0, limit).map(
      (e): MoneyHistoryRow => ({
        kind: "entry",
        id: e.id,
        day: businessDayKey(e.entryDate),
        number: e.number,
        type: e.type,
        accountId: e.accountId,
        toAccountId: e.toAccountId,
        amount: Number(e.amount),
        description: e.description,
        reference: e.reference,
        createdBy: e.createdBy?.name ?? e.createdBy?.username ?? null,
        createdAt: e.createdAt,
        voidedAt: e.voidedAt,
        voidReason: e.voidReason,
      }),
    ),
    ...expenses.slice(0, limit).map(
      (x): MoneyHistoryRow => ({
        kind: "expense",
        id: x.id,
        day: businessDayKey(x.expenseDate),
        accountId: x.moneyAccountId!,
        amount: Number(x.amount),
        category: x.category,
        title: x.title,
        branchId: x.branchId,
        createdBy: x.createdBy?.name ?? x.createdBy?.username ?? null,
        createdAt: x.createdAt,
        voidedAt: x.voidedAt,
        voidReason: x.voidReason,
      }),
    ),
    ...sales.map(
      (s): MoneyHistoryRow => ({
        kind: "sales",
        id: `sales-${s.day}-${s.accountId}`,
        day: s.day,
        accountId: s.accountId,
        amount: Number(s.amount),
        payments: Number(s.payments),
      }),
    ),
  ];
  rows.sort((a, b) => (a.day === b.day ? (a.kind === "sales" ? 1 : -1) : a.day < b.day ? 1 : -1));
  return { rows, truncated: entries.length > limit || expenses.length > limit };
}

/**
 * Signed effect of a history row on an account: positive in, negative out.
 * Without an account, transfers count as 0 (money stays in the business).
 */
export function signedAmount(row: MoneyHistoryRow, accountId?: string): number {
  if (row.kind === "sales") return row.amount;
  if (row.kind === "expense") return -row.amount;
  if (row.type === "TRANSFER") {
    if (!accountId) return 0;
    return row.toAccountId === accountId ? row.amount : -row.amount;
  }
  return IN_TYPES.includes(row.type) ? row.amount : -row.amount;
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
