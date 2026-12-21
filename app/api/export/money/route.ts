import { getServerSession } from "next-auth";
import { NextResponse, type NextRequest } from "next/server";

import { logSuccess } from "@/lib/activity-log";
import { authOptions } from "@/lib/auth";
import {
  addSheet,
  createWorkbook,
  moneyNumber,
  writeWorkbookBuffer,
} from "@/lib/export/workbook";
import { moneyHistory, signedAmount } from "@/lib/money";
import { parseMoneyFilters } from "@/lib/money-filters";
import { roleHasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { expenseCategoryLabels } from "@/lib/validations/expenses";
import { moneyEntryTypeLabels } from "@/lib/validations/money";

/** Money movements for the filters on the movements page, as .xlsx. */
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!roleHasPermission(session.user.role?.name, "finance.view")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const params = Object.fromEntries(request.nextUrl.searchParams.entries());
  const { filter, fromKey, toKey } = parseMoneyFilters(params);
  const [accounts, history] = await Promise.all([
    prisma.moneyAccount.findMany({ select: { id: true, name: true } }),
    moneyHistory(filter, 100_000),
  ]);
  const name = new Map(accounts.map((a) => [a.id, a.name]));

  const headers = [
    "Date",
    "Number",
    "Type",
    "Account",
    "To account",
    "Amount",
    "Description",
    "Reference",
    "Recorded by",
    "Voided",
    "Void reason",
  ];
  const shopNames = new Map(
    (await prisma.branch.findMany({ select: { id: true, name: true } })).map((b) => [b.id, b.name]),
  );
  const rows = history.rows.map((r) =>
    r.kind === "expense"
      ? {
          Date: r.day,
          Number: "",
          Type: `Expense · ${expenseCategoryLabels[r.category]}`,
          Account: name.get(r.accountId) ?? "",
          "To account": "",
          Amount: moneyNumber(-r.amount),
          Description: `${r.title} (${shopNames.get(r.branchId) ?? ""})`,
          Reference: "",
          "Recorded by": r.createdBy ?? "",
          Voided: r.voidedAt ? "Yes" : "",
          "Void reason": r.voidReason ?? "",
        }
      : r.kind === "sales"
      ? {
          Date: r.day,
          Number: "",
          Type: "Sale receipts",
          Account: name.get(r.accountId) ?? "",
          "To account": "",
          Amount: moneyNumber(r.amount),
          Description: `${r.payments} payments, after returns`,
          Reference: "",
          "Recorded by": "",
          Voided: "",
          "Void reason": "",
        }
      : {
          Date: r.day,
          Number: r.number,
          Type: moneyEntryTypeLabels[r.type],
          Account: name.get(r.accountId) ?? "",
          "To account": r.toAccountId ? (name.get(r.toAccountId) ?? "") : "",
          // Transfers show their full amount unless one account is selected.
          Amount: moneyNumber(
            r.type === "TRANSFER" && !filter.accountId ? r.amount : signedAmount(r, filter.accountId),
          ),
          Description: r.description,
          Reference: r.reference ?? "",
          "Recorded by": r.createdBy ?? "",
          Voided: r.voidedAt ? "Yes" : "",
          "Void reason": r.voidReason ?? "",
        },
  );

  const workbook = createWorkbook();
  addSheet(workbook, "Movements", headers, rows);
  const filename = `money-movements-${fromKey}-to-${toKey}.xlsx`;

  await logSuccess({
    action: "EXPORT",
    entityType: "MoneyEntry",
    title: "Money movements exported",
    message: `${filename} · ${rows.length} rows`,
    userId: session.user.id,
    href: "/finance/money",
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
