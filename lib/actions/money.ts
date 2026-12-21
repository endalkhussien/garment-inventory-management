"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { recordActionResult } from "@/lib/activity-log";
import { businessDayKey, startOfBusinessDayKey } from "@/lib/business-time";
import { nextDocumentNumber } from "@/lib/document-numbers";
import { formatEtb } from "@/lib/format";
import { prisma } from "@/lib/prisma";
import { authorize } from "@/lib/rbac";
import {
  moneyAccountSchema,
  moneyEntrySchema,
  moneyEntryTypeLabels,
  voidMoneyEntrySchema,
  type MoneyAccountInput,
  type MoneyEntryInput,
} from "@/lib/validations/money";
import { paymentMethodLabels } from "@/lib/validations/sales";

export type MoneyActionResult = {
  success: boolean;
  error?: string;
  id?: string;
};

function refresh() {
  revalidatePath("/finance/money");
  revalidatePath("/finance/accounts");
}

function fail(error: string, title: string) {
  return recordActionResult(
    { success: false, error },
    { action: "UPDATE", entityType: "MoneyAccount", title },
  );
}

/** Another account already receiving this payment method at this shop (or business-wide). */
async function paymentMethodTaken(
  method: string | null,
  branchId: string | null,
  exceptId?: string,
) {
  if (!method) return null;
  return prisma.moneyAccount.findFirst({
    where: {
      paymentMethod: method as Prisma.MoneyAccountWhereInput["paymentMethod"],
      branchId,
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { name: true },
  });
}

async function checkAccountInput(
  data: ReturnType<typeof moneyAccountSchema.parse>,
  exceptId?: string,
): Promise<{ openingDate?: Date; error?: string }> {
  const openingDate = startOfBusinessDayKey(data.openingDate);
  if (!openingDate) return { error: "Pick a valid opening date." };
  if (openingDate > new Date()) return { error: "The opening date cannot be in the future." };

  if (data.branchId) {
    const shop = await prisma.branch.findFirst({
      where: { id: data.branchId, isActive: true },
      select: { id: true },
    });
    if (!shop) return { error: "Shop not found or inactive." };
  }

  const taken = await paymentMethodTaken(data.paymentMethod, data.branchId, exceptId);
  if (taken) {
    const method = paymentMethodLabels[data.paymentMethod!];
    return {
      error: `${method} payments ${data.branchId ? "at this shop" : "for the whole business"} already go to "${taken.name}". Each payment method can go to one account per shop.`,
    };
  }
  return { openingDate };
}

export async function createMoneyAccount(
  input: MoneyAccountInput,
): Promise<MoneyActionResult> {
  const auth = await authorize("money.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const parsed = moneyAccountSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }
  const data = parsed.data;
  const checked = await checkAccountInput(data);
  if (checked.error) return fail(checked.error, "Create money account");

  try {
    const account = await prisma.moneyAccount.create({
      data: {
        name: data.name,
        kind: data.kind,
        branchId: data.branchId,
        paymentMethod: data.paymentMethod,
        accountNumber: data.accountNumber,
        openingBalance: new Prisma.Decimal(data.openingBalance),
        openingDate: checked.openingDate!,
      },
    });
    refresh();
    return recordActionResult(
      { success: true, id: account.id },
      {
        action: "CREATE",
        entityType: "MoneyAccount",
        entityId: account.id,
        title: `Money account · ${account.name}`,
        successMessage: `Opening balance ${formatEtb(data.openingBalance)} on ${data.openingDate}`,
        branchId: data.branchId,
        userId: auth.session.user.id,
        href: "/finance/accounts",
      },
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return fail("An account with this name already exists.", "Create money account");
    }
    return fail("Could not save the account.", "Create money account");
  }
}

export async function updateMoneyAccount(
  id: string,
  input: MoneyAccountInput,
): Promise<MoneyActionResult> {
  const auth = await authorize("money.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const parsed = moneyAccountSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }
  const data = parsed.data;
  const existing = await prisma.moneyAccount.findUnique({ where: { id } });
  if (!existing) return { success: false, error: "Account not found." };

  const checked = await checkAccountInput(data, id);
  if (checked.error) return fail(checked.error, `Edit money account · ${existing.name}`);

  // Movements dated before a later opening date would silently drop out of the balance.
  if (checked.openingDate! > existing.openingDate) {
    const earlier = await prisma.moneyEntry.count({
      where: {
        voidedAt: null,
        entryDate: { lt: checked.openingDate! },
        OR: [{ accountId: id }, { toAccountId: id }],
      },
    });
    if (earlier > 0) {
      return fail(
        `${earlier} movement(s) on this account are dated before ${data.openingDate}. Keep an earlier opening date, or void those movements first.`,
        `Edit money account · ${existing.name}`,
      );
    }
  }

  try {
    await prisma.moneyAccount.update({
      where: { id },
      data: {
        name: data.name,
        kind: data.kind,
        branchId: data.branchId,
        paymentMethod: data.paymentMethod,
        accountNumber: data.accountNumber,
        openingBalance: new Prisma.Decimal(data.openingBalance),
        openingDate: checked.openingDate!,
      },
    });
    refresh();
    const changes: string[] = [];
    if (!existing.openingBalance.equals(data.openingBalance)) {
      changes.push(
        `opening balance ${formatEtb(Number(existing.openingBalance))} → ${formatEtb(data.openingBalance)}`,
      );
    }
    if (businessDayKey(existing.openingDate) !== data.openingDate) {
      changes.push(`opening date ${businessDayKey(existing.openingDate)} → ${data.openingDate}`);
    }
    if (existing.paymentMethod !== data.paymentMethod) {
      changes.push(
        `receives ${existing.paymentMethod ? paymentMethodLabels[existing.paymentMethod] : "nothing"} → ${data.paymentMethod ? paymentMethodLabels[data.paymentMethod] : "nothing"}`,
      );
    }
    return recordActionResult(
      { success: true, id },
      {
        action: "UPDATE",
        entityType: "MoneyAccount",
        entityId: id,
        title: `Money account · ${data.name}`,
        successMessage: changes.length ? changes.join("; ") : "Details updated",
        branchId: data.branchId,
        userId: auth.session.user.id,
        href: "/finance/accounts",
        metadata: { changes },
      },
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return fail("An account with this name already exists.", `Edit money account · ${existing.name}`);
    }
    return fail("Could not save the account.", `Edit money account · ${existing.name}`);
  }
}

export async function setMoneyAccountActive(
  id: string,
  isActive: boolean,
): Promise<MoneyActionResult> {
  const auth = await authorize("money.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const account = await prisma.moneyAccount.findUnique({ where: { id } });
  if (!account) return { success: false, error: "Account not found." };
  if (!isActive && account.paymentMethod) {
    return {
      success: false,
      error: `${paymentMethodLabels[account.paymentMethod]} payments still land in this account. Move them to another account first.`,
    };
  }

  await prisma.moneyAccount.update({ where: { id }, data: { isActive } });
  refresh();
  return recordActionResult(
    { success: true, id },
    {
      action: "UPDATE",
      entityType: "MoneyAccount",
      entityId: id,
      title: `Money account · ${account.name} ${isActive ? "reopened" : "closed"}`,
      userId: auth.session.user.id,
      href: "/finance/accounts",
    },
  );
}

export async function createMoneyEntry(
  input: MoneyEntryInput,
): Promise<MoneyActionResult> {
  const auth = await authorize("money.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const parsed = moneyEntrySchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }
  const data = parsed.data;
  const label = moneyEntryTypeLabels[data.type];
  const title = `Money · ${label}`;

  const entryDate = startOfBusinessDayKey(data.entryDate);
  if (!entryDate) return fail("Pick a valid date.", title);
  if (entryDate > new Date()) return fail("The date cannot be in the future.", title);

  const ids = [data.accountId, data.toAccountId].filter((v): v is string => Boolean(v));
  const accounts = await prisma.moneyAccount.findMany({ where: { id: { in: ids } } });
  for (const id of ids) {
    const account = accounts.find((a) => a.id === id);
    if (!account || !account.isActive) return fail("Account not found or closed.", title);
    if (entryDate < account.openingDate) {
      return fail(
        `"${account.name}" starts on ${businessDayKey(account.openingDate)}; money before that is part of its opening balance.`,
        title,
      );
    }
  }
  const from = accounts.find((a) => a.id === data.accountId)!;
  const to = data.toAccountId ? accounts.find((a) => a.id === data.toAccountId)! : null;

  try {
    const entry = await prisma.$transaction(async (tx) =>
      tx.moneyEntry.create({
        data: {
          number: await nextDocumentNumber(tx, "moneyEntry"),
          type: data.type,
          accountId: data.accountId,
          toAccountId: data.toAccountId,
          amount: new Prisma.Decimal(data.amount),
          entryDate,
          description: data.description,
          reference: data.reference,
          createdById: auth.session.user.id,
        },
      }),
    );
    refresh();
    return recordActionResult(
      { success: true, id: entry.id },
      {
        action: "CREATE",
        entityType: "MoneyEntry",
        entityId: entry.id,
        title: `${entry.number} · ${label} · ${formatEtb(data.amount)}`,
        successMessage: to ? `${from.name} → ${to.name} · ${data.description}` : `${from.name} · ${data.description}`,
        branchId: from.branchId,
        userId: auth.session.user.id,
        href: "/finance/money",
      },
    );
  } catch {
    return fail("Could not save the movement.", title);
  }
}

export async function voidMoneyEntry(input: {
  id: string;
  reason: string;
}): Promise<MoneyActionResult> {
  const auth = await authorize("money.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const parsed = voidMoneyEntrySchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }

  // Conditional update: two people voiding at once cannot both succeed.
  const done = await prisma.moneyEntry.updateMany({
    where: { id: parsed.data.id, voidedAt: null },
    data: {
      voidedAt: new Date(),
      voidReason: parsed.data.reason,
      voidedById: auth.session.user.id,
    },
  });
  if (done.count === 0) {
    return { success: false, error: "Movement not found or already voided." };
  }
  const entry = await prisma.moneyEntry.findUniqueOrThrow({ where: { id: parsed.data.id } });
  refresh();
  return recordActionResult(
    { success: true, id: entry.id },
    {
      action: "UPDATE",
      entityType: "MoneyEntry",
      entityId: entry.id,
      title: `${entry.number} voided · ${formatEtb(Number(entry.amount))}`,
      successMessage: parsed.data.reason,
      userId: auth.session.user.id,
      href: "/finance/money",
    },
  );
}
