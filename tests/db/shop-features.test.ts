import { describe, expect, it } from "vitest";

import { commissionForPeriod, createExpense, voidExpense } from "@/lib/actions/expenses";
import { createMoneyAccount } from "@/lib/actions/money";
import { createSale } from "@/lib/actions/sales";
import { businessDayKey, startOfBusinessDay } from "@/lib/business-time";
import { expensesByBranch, expensesByBranchAndCategory } from "@/lib/expense-metrics";
import { accountBalances, moneyHistory } from "@/lib/money";
import { prisma } from "@/lib/prisma";
import { searchSellableProducts } from "@/lib/product-search";
import { stockInsights } from "@/lib/stock-insights";

import { testDatabaseUrl } from "../test-db";
import { createShop, createUser, createVariant, setStock, signInAs, uniq } from "./fixtures";

const today = () => businessDayKey(new Date());
const daysAgo = (n: number) => businessDayKey(startOfBusinessDay(n));
const thisMonth = () => ({ branchIds: [] as string[], from: startOfBusinessDay(40) });

describe.skipIf(!testDatabaseUrl())("shop expenses", () => {
  it("shop users record and void only their own shop's expenses", async () => {
    const mine = await createShop("Mine");
    const other = await createShop("Other");
    const manager = await createUser("Shop Manager", [mine.id]);
    await signInAs(manager);

    const base = { category: "RENT" as const, title: "Rent", amount: 5000, expenseDate: daysAgo(1) };
    const rent = await createExpense({ ...base, branchId: mine.id });
    expect(rent).toMatchObject({ success: true });
    expect(await createExpense({ ...base, branchId: other.id })).toMatchObject({
      success: false,
      error: "You do not have access to that shop.",
    });
    expect(await createExpense({ ...base, branchId: mine.id, expenseDate: "2999-01-01" })).toMatchObject({
      success: false,
      error: expect.stringMatching(/future/),
    });
    for (const category of ["COMMISSION", "PETTY_CASH", "LABOR"] as const) {
      expect(await createExpense({ ...base, category, amount: 100, branchId: mine.id })).toMatchObject({ success: true });
    }

    // Saved on the business day chosen, not shifted by the server's time zone.
    const saved = await prisma.expense.findUniqueOrThrow({ where: { id: rent.id! } });
    expect(businessDayKey(saved.expenseDate)).toBe(daysAgo(1));

    // Another shop's expense cannot be voided by this manager.
    await signInAs(await createUser("Accountant"));
    const theirs = await createExpense({ ...base, branchId: other.id });
    expect(theirs).toMatchObject({ success: true });
    await signInAs(manager);
    expect(await voidExpense({ id: theirs.id!, reason: "not mine" })).toMatchObject({ success: false });

    const filter = { ...thisMonth(), branchIds: [mine.id] };
    expect((await expensesByBranch(filter)).get(mine.id)).toBe(5300);
    expect(await voidExpense({ id: rent.id!, reason: "Entered twice" })).toMatchObject({ success: true });
    expect(await voidExpense({ id: rent.id!, reason: "again" })).toMatchObject({ success: false });
    expect((await expensesByBranch(filter)).get(mine.id)).toBe(300);

    const voided = await prisma.expense.findUniqueOrThrow({ where: { id: rent.id! } });
    expect(voided).toMatchObject({ voidReason: "Entered twice", voidedById: manager.id });

    const cells = await expensesByBranchAndCategory({ ...thisMonth(), branchIds: [mine.id, other.id] });
    expect(cells.find((c) => c.branchId === other.id && c.category === "RENT")?.amount).toBe(5000);
    expect(cells.find((c) => c.branchId === mine.id && c.category === "RENT")).toBeUndefined();
  });

  it("an expense paid from a money account lowers its balance", async () => {
    const shop = await createShop("Paying");
    const other = await createShop("Elsewhere");
    await signInAs(await createUser("Accountant"));
    const cash = await createMoneyAccount({
      name: uniq("Cash "),
      kind: "CASH",
      branchId: shop.id,
      paymentMethod: null,
      openingBalance: 1000,
      openingDate: daysAgo(5),
    });
    const otherCash = await createMoneyAccount({
      name: uniq("Cash "),
      kind: "CASH",
      branchId: other.id,
      paymentMethod: null,
      openingBalance: 0,
      openingDate: daysAgo(5),
    });

    await signInAs(await createUser("Shop Manager", [shop.id]));
    const base = { branchId: shop.id, category: "PETTY_CASH" as const, title: "Cleaning", amount: 120 };
    const paid = await createExpense({ ...base, expenseDate: daysAgo(1), moneyAccountId: cash.id });
    expect(paid).toMatchObject({ success: true });
    expect(await createExpense({ ...base, expenseDate: daysAgo(1), moneyAccountId: otherCash.id })).toMatchObject({
      success: false,
      error: expect.stringMatching(/own account/),
    });
    expect(await createExpense({ ...base, expenseDate: daysAgo(9), moneyAccountId: cash.id })).toMatchObject({
      success: false,
      error: expect.stringMatching(/opening balance/),
    });

    expect((await accountBalances()).get(cash.id!)).toMatchObject({ expensesPaid: 120, balance: 880 });
    const history = await moneyHistory({ from: startOfBusinessDay(5), to: new Date(Date.now() + 86_400_000), accountId: cash.id });
    expect(history.rows).toEqual([expect.objectContaining({ kind: "expense", amount: 120, category: "PETTY_CASH" })]);

    await voidExpense({ id: paid.id!, reason: "Wrong shop" });
    expect((await accountBalances()).get(cash.id!)).toMatchObject({ expensesPaid: 0, balance: 1000 });
  });

  it("works out sales commission from the shop's sales", async () => {
    const shop = await createShop("Commission");
    await prisma.employee.createMany({
      data: [
        { name: uniq("Abebe "), branchId: shop.id, commissionMode: "PERCENT_OF_REVENUE", commissionPercent: 10 },
        { name: uniq("Sara "), branchId: shop.id, commissionMode: "PER_PIECE", pieceRatePerUnit: 5 },
        { name: uniq("Gone "), branchId: shop.id, commissionPercent: 50, isActive: false },
      ],
    });
    const variant = await createVariant({ sellingPrice: 230 });
    await setStock(variant.id, shop.id, 10);
    await signInAs(await createUser("Shop Manager", [shop.id]));
    expect(await createSale({ branchId: shop.id, variantId: variant.id, quantity: 2, paymentMethod: "CASH" })).toMatchObject({
      success: true,
    });

    const result = await commissionForPeriod({ branchId: shop.id, from: daysAgo(3), to: today() });
    expect(result).toMatchObject({ success: true, netSales: 460, unitsSold: 2, total: 46 + 10 });
    expect(result.staff).toHaveLength(2);
  });
});

describe.skipIf(!testDatabaseUrl())("direct sale product search", () => {
  it("finds sellable products by any word, with the shop's stock", async () => {
    const shop = await createShop("Search");
    const variant = await createVariant({ sellingPrice: 450 });
    await prisma.product.update({
      where: { id: variant.productId },
      data: { name: `Linen ${variant.sku} shirt`, code: `C-${variant.sku}` },
    });
    await setStock(variant.id, shop.id, 7);
    const unpriced = await createVariant({ sellingPrice: 0 });

    const byWords = await searchSellableProducts(`linen ${variant.sku.toLowerCase()} blue`, shop.id);
    expect(byWords).toEqual([expect.objectContaining({ id: variant.id, stock: 7, price: 450, exact: false })]);

    const scanned = await searchSellableProducts(variant.sku, shop.id);
    expect(scanned[0]).toMatchObject({ id: variant.id, exact: true });
    expect((await searchSellableProducts(`c-${variant.sku}`, shop.id))[0]).toMatchObject({ exact: true });

    // Not priced by HQ: not sellable. Other shop: no stock there.
    expect(await searchSellableProducts(unpriced.sku, shop.id)).toEqual([]);
    const elsewhere = await createShop("No stock");
    expect((await searchSellableProducts(variant.sku, elsewhere.id))[0]).toMatchObject({ stock: 0 });

    // LIKE wildcards in the search text are matched literally.
    expect(await searchSellableProducts(`%${variant.sku}%_`, shop.id)).toEqual([]);
    expect(await searchSellableProducts("   ", shop.id)).toEqual([]);
  });
});

describe.skipIf(!testDatabaseUrl())("stock insights", () => {
  it("flags out-of-stock, fast and slow lines and suggests orders", async () => {
    const shop = await createShop("Insights");
    const [fast, slow, empty] = await Promise.all([
      createVariant({ sellingPrice: 100, buyingPrice: 60 }),
      createVariant({ sellingPrice: 200, buyingPrice: 120 }),
      createVariant({ sellingPrice: 300 }),
    ]);
    await setStock(fast.id, shop.id, 12);
    await setStock(slow.id, shop.id, 10);
    await setStock(empty.id, shop.id, 0);

    await signInAs(await createUser("Shop Manager", [shop.id]));
    expect(await createSale({ branchId: shop.id, variantId: fast.id, quantity: 9, paymentMethod: "CASH" })).toMatchObject({
      success: true,
    });

    const rows = await stockInsights([shop.id], 30);
    const row = (id: string) => rows.find((r) => r.variantId === id)!;

    expect(row(fast.id)).toMatchObject({
      quantity: 3,
      status: "low",
      sold: 9,
      outQty: 9,
      movement: "fast",
      valueAtCost: 180,
      valueAtPrice: 300,
      suggestedOrder: 9 + 5 - 3,
    });
    expect(row(fast.id).daysOfCover).toBeCloseTo(10);
    expect(row(fast.id).lastSoldAt).not.toBeNull();
    expect(row(slow.id)).toMatchObject({ status: "ok", sold: 0, movement: "slow", suggestedOrder: 0, daysOfCover: null });
    expect(row(empty.id)).toMatchObject({ status: "out", movement: "idle", suggestedOrder: 6 });
  });
});
