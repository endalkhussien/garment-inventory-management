import { describe, expect, it } from "vitest";

import { importExternalSales } from "@/lib/actions/import-sales";
import {
  createMoneyAccount,
  createMoneyEntry,
  setMoneyAccountActive,
  updateMoneyAccount,
  voidMoneyEntry,
} from "@/lib/actions/money";
import { createReturn, createSale } from "@/lib/actions/sales";
import { businessDayKey, startOfBusinessDay } from "@/lib/business-time";
import { accountBalances, moneyHistory, signedAmount, unassignedPayments } from "@/lib/money";
import { prisma } from "@/lib/prisma";

import { testDatabaseUrl } from "../test-db";
import { createShop, createUser, createVariant, setStock, signInAs, uniq } from "./fixtures";

const today = () => businessDayKey(new Date());
const daysAgo = (n: number) => businessDayKey(startOfBusinessDay(n));

async function account(input: {
  kind?: "CASH" | "BANK" | "MOBILE_MONEY";
  branchId?: string | null;
  paymentMethod?: "CASH" | "MOBILE_MONEY" | "BANK_TRANSFER" | null;
  openingBalance?: number;
  openingDate?: string;
}) {
  const result = await createMoneyAccount({
    name: uniq("Acc "),
    kind: input.kind ?? "CASH",
    branchId: input.branchId ?? null,
    paymentMethod: input.paymentMethod ?? null,
    openingBalance: input.openingBalance ?? 0,
    openingDate: input.openingDate ?? daysAgo(10),
  });
  expect(result).toMatchObject({ success: true });
  return result.id!;
}

async function balanceOf(id: string) {
  return (await accountBalances()).get(id)!;
}

/** Pay-method routing is global per method, so clear method links left by other tests. */
async function clearPaymentRouting() {
  await prisma.moneyAccount.updateMany({ data: { paymentMethod: null } });
}

describe.skipIf(!testDatabaseUrl())("money accounts", () => {
  it("balances count the opening balance and every movement after it", async () => {
    await signInAs(await createUser("Accountant"));
    const cash = await account({ openingBalance: 1000 });
    const bank = await account({ kind: "BANK", openingBalance: 5000 });

    const add = (input: Parameters<typeof createMoneyEntry>[0]) => createMoneyEntry(input);
    expect(await add({ type: "CAPITAL_IN", accountId: bank, amount: 20000, entryDate: daysAgo(5), description: "Owner investment" })).toMatchObject({ success: true });
    await add({ type: "OTHER_INCOME", accountId: cash, amount: 150, entryDate: daysAgo(4), description: "Hanger resale" });
    await add({ type: "OWNER_DRAWING", accountId: cash, amount: 300, entryDate: daysAgo(3), description: "Owner took cash" });
    await add({ type: "TRANSFER", accountId: cash, toAccountId: bank, amount: 500, entryDate: daysAgo(2), description: "Deposit" });
    const mistake = await add({ type: "CAPITAL_IN", accountId: cash, amount: 9999, entryDate: today(), description: "Typo" });

    expect((await balanceOf(cash)).balance).toBe(1000 + 150 - 300 - 500 + 9999);
    expect(await voidMoneyEntry({ id: mistake.id!, reason: "Typed wrong amount" })).toMatchObject({ success: true });
    expect(await voidMoneyEntry({ id: mistake.id!, reason: "again" })).toMatchObject({ success: false });

    expect(await balanceOf(cash)).toMatchObject({ moneyIn: 150, moneyOut: 800, balance: 350 });
    expect(await balanceOf(bank)).toMatchObject({ moneyIn: 20500, moneyOut: 0, balance: 25500 });

    const voided = await prisma.moneyEntry.findUniqueOrThrow({ where: { id: mistake.id! } });
    expect(voided.voidReason).toBe("Typed wrong amount");
    expect(voided.number).toMatch(/^MOV-\d{6}$/);

    // Balance as of a past day leaves later movements out.
    const asOf = (await accountBalances(startOfBusinessDay(2))).get(cash)!;
    expect(asOf.balance).toBe(1000 + 150 - 300);
  });

  it("refuses bad movements", async () => {
    await signInAs(await createUser("Accountant"));
    const cash = await account({ openingDate: daysAgo(3) });
    const closed = await account({});
    await setMoneyAccountActive(closed, false);

    const base = { accountId: cash, amount: 10, entryDate: daysAgo(1), description: "x" };
    expect((await createMoneyEntry({ ...base, type: "TRANSFER", toAccountId: cash })).error).toMatch(/two different accounts/);
    expect((await createMoneyEntry({ ...base, type: "TRANSFER" })).error).toMatch(/goes to/);
    expect((await createMoneyEntry({ ...base, type: "CAPITAL_IN", amount: -5 })).error).toMatch(/greater than 0/);
    expect((await createMoneyEntry({ ...base, type: "CAPITAL_IN", entryDate: daysAgo(5) })).error).toMatch(/opening balance/);
    expect((await createMoneyEntry({ ...base, type: "CAPITAL_IN", accountId: closed })).error).toMatch(/closed/);
    expect((await createMoneyEntry({ ...base, type: "CAPITAL_IN", entryDate: "2999-01-01" })).error).toMatch(/future/);

    // A transfer on a non-transfer type never keeps a target account.
    const income = await createMoneyEntry({ ...base, type: "OTHER_INCOME", toAccountId: closed });
    expect(income.success).toBe(true);
    expect((await prisma.moneyEntry.findUniqueOrThrow({ where: { id: income.id! } })).toAccountId).toBeNull();

    // The database refuses what the form would never send.
    await expect(
      prisma.moneyEntry.create({
        data: { number: uniq("X"), type: "CAPITAL_IN", accountId: cash, amount: 0, entryDate: new Date(), description: "zero" },
      }),
    ).rejects.toThrow();

    // Moving the opening date past existing movements is refused.
    const move = await updateMoneyAccount(cash, {
      name: (await prisma.moneyAccount.findUniqueOrThrow({ where: { id: cash } })).name,
      kind: "CASH",
      openingBalance: 0,
      openingDate: today(),
    });
    expect(move.error).toMatch(/dated before/);
  });

  it("is limited to finance roles", async () => {
    const shop = await createShop();
    await signInAs(await createUser("Shop Manager", [shop.id]));
    const result = await createMoneyAccount({
      name: uniq("Nope "),
      kind: "CASH",
      branchId: shop.id,
      openingBalance: 0,
      openingDate: today(),
    });
    expect(result.success).toBe(false);
  });

  it("puts sale payments in the shop's account for that method, else the business-wide one", async () => {
    await clearPaymentRouting();
    const shopA = await createShop("A");
    const shopB = await createShop("B");
    const variant = await createVariant({ sellingPrice: 115, buyingPrice: 50 });
    await setStock(variant.id, shopA.id, 20);
    await setStock(variant.id, shopB.id, 20);

    await signInAs(await createUser("Admin"));
    const cashA = await account({ branchId: shopA.id, paymentMethod: "CASH", openingBalance: 100 });
    const bank = await account({ kind: "BANK", paymentMethod: "BANK_TRANSFER" });
    // Same method twice at the same place is refused.
    const clash = await createMoneyAccount({
      name: uniq("Clash "),
      kind: "CASH",
      branchId: shopA.id,
      paymentMethod: "CASH",
      openingBalance: 0,
      openingDate: today(),
    });
    expect(clash.error).toMatch(/already go to/);

    // The business-wide account also receives bank payments from other shops in
    // the shared test database, so measure what this test adds.
    const bankBefore = (await balanceOf(bank)).salesReceipts;
    const sell = async (branchId: string, paymentMethod: "CASH" | "BANK_TRANSFER") => {
      const r = await createSale({ branchId, variantId: variant.id, quantity: 1, paymentMethod });
      expect(r.success).toBe(true);
      return r.id!;
    };
    const s1 = await sell(shopA.id, "CASH");
    await sell(shopA.id, "CASH");
    await sell(shopA.id, "BANK_TRANSFER");
    await sell(shopB.id, "BANK_TRANSFER");
    await sell(shopB.id, "CASH"); // shop B has no cash account
    expect((await createReturn({ saleId: s1, reason: "Wrong size" })).success).toBe(true);

    expect(await balanceOf(cashA)).toMatchObject({ salesReceipts: 115, balance: 215 });
    expect((await balanceOf(bank)).salesReceipts - bankBefore).toBe(230);

    const unassigned = await unassignedPayments();
    expect(unassigned.find((u) => u.branchId === shopB.id && u.method === "CASH")).toMatchObject({ amount: 115, payments: 1 });
    expect(unassigned.some((u) => u.branchId === shopA.id)).toBe(false);

    // History shows one sale-receipts line per account per day.
    const history = await moneyHistory({ from: startOfBusinessDay(0), to: new Date(Date.now() + 864e5), accountId: cashA });
    const salesRows = history.rows.filter((r) => r.kind === "sales");
    expect(salesRows).toHaveLength(1);
    expect(signedAmount(salesRows[0]!, cashA)).toBe(115);
  });

  it("leaves out sale payments from before the account's opening date", async () => {
    await clearPaymentRouting();
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 100 });
    await setStock(variant.id, shop.id, 5);
    await signInAs(await createUser("Admin"));
    await importExternalSales({
      branchId: shop.id,
      lines: [{ code: variant.sku, quantity: 1, soldAt: startOfBusinessDay(20).toISOString(), paymentMethod: "CASH" }],
    });
    const cash = await account({ branchId: shop.id, paymentMethod: "CASH", openingBalance: 40, openingDate: daysAgo(10) });
    expect((await balanceOf(cash)).balance).toBe(40);
  });
});

describe.skipIf(!testDatabaseUrl())("VAT on sales", () => {
  it("saves the VAT inside each sale and gives it back on a return", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 115 });
    await setStock(variant.id, shop.id, 10);
    await signInAs(await createUser("Shop Manager", [shop.id]));

    const sale = await createSale({ branchId: shop.id, variantId: variant.id, quantity: 2, paymentMethod: "CASH" });
    const saved = await prisma.sale.findUniqueOrThrow({ where: { id: sale.id! } });
    expect(Number(saved.total)).toBe(230);
    expect(Number(saved.vatAmount)).toBe(30);

    await signInAs(await createUser("Admin"));
    await prisma.appSetting.update({ where: { id: "default" }, data: { vatRatePercent: 10 } });
    try {
      const ret = await createReturn({ saleId: sale.id!, reason: "Faulty" });
      const returned = await prisma.sale.findUniqueOrThrow({ where: { id: ret.id! } });
      // The return gives back what was charged, not the new rate.
      expect(Number(returned.vatAmount)).toBe(-30);
      // The original sale keeps its VAT.
      expect(Number((await prisma.sale.findUniqueOrThrow({ where: { id: sale.id! } })).vatAmount)).toBe(30);

      const imported = await importExternalSales({
        branchId: shop.id,
        lines: [{ code: variant.sku, quantity: 1, unitPrice: 110 }],
      });
      expect(imported.success).toBe(true);
      const last = await prisma.sale.findFirstOrThrow({ where: { branchId: shop.id, receiptNumber: { startsWith: "IMP-" } } });
      expect(Number(last.vatAmount)).toBe(10);
    } finally {
      await prisma.appSetting.update({ where: { id: "default" }, data: { vatRatePercent: 15 } });
    }
  });
});
