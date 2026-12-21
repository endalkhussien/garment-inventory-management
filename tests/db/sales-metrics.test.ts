import { describe, expect, it } from "vitest";

import { importExternalSales } from "@/lib/actions/import-sales";
import { createReturn, createSale } from "@/lib/actions/sales";
import { prisma } from "@/lib/prisma";
import {
  addTotals,
  salesByDay,
  salesByProduct,
  salesTotals,
  salesTotalsByBranch,
} from "@/lib/sales-metrics";

import { testDatabaseUrl } from "../test-db";
import {
  createShop,
  createUser,
  createVariant,
  setStock,
  signInAs,
  uniq,
} from "./fixtures";

const EPOCH = new Date(0);

async function sell(branchId: string, variantId: string, quantity: number) {
  const result = await createSale({
    branchId,
    variantId,
    quantity,
    paymentMethod: "CASH",
  });
  expect(result.success).toBe(true);
  return result.id as string;
}

describe.skipIf(!testDatabaseUrl())("sale cost snapshot", () => {
  it("keeps the cost at the time of sale when the cost price changes later", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 100, buyingPrice: 60 });
    await setStock(variant.id, shop.id, 10);
    await signInAs(await createUser("Admin"));

    const saleId = await sell(shop.id, variant.id, 3);
    await prisma.productVariant.update({
      where: { id: variant.id },
      data: { buyingPrice: 80 },
    });

    const item = await prisma.saleItem.findFirstOrThrow({ where: { saleId } });
    expect(Number(item.unitCost)).toBe(60);

    const t = await salesTotals({ branchIds: [shop.id], from: EPOCH });
    expect(t).toMatchObject({
      grossSales: 300,
      returns: 0,
      netSales: 300,
      cogs: 180,
      grossProfit: 120,
      unitsSold: 3,
      receipts: 1,
    });
  });

  it("a return reverses sales, units and the original cost", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 100, buyingPrice: 60 });
    await setStock(variant.id, shop.id, 10);
    await signInAs(await createUser("Admin"));

    const saleId = await sell(shop.id, variant.id, 2);
    await sell(shop.id, variant.id, 1);
    // Cost changes before the return: the return must still use 60.
    await prisma.productVariant.update({
      where: { id: variant.id },
      data: { buyingPrice: 90 },
    });
    expect((await createReturn({ saleId, reason: "Wrong size" })).success).toBe(true);

    const t = await salesTotals({ branchIds: [shop.id], from: EPOCH });
    expect(t).toMatchObject({
      grossSales: 300,
      returns: 200,
      netSales: 100,
      cogs: 60,
      grossProfit: 40,
      unitsSold: 1,
      receipts: 2,
      returnReceipts: 1,
    });
  });

  it("imported sales record the cost too", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 50, buyingPrice: 20 });
    await setStock(variant.id, shop.id, 10);
    await signInAs(await createUser("Admin"));

    const result = await importExternalSales({
      branchId: shop.id,
      lines: [{ code: variant.sku, quantity: 4, externalReceipt: uniq("R") }],
    });
    expect(result.success).toBe(true);

    const t = await salesTotals({ branchIds: [shop.id], from: EPOCH });
    expect(t).toMatchObject({ netSales: 200, cogs: 80, grossProfit: 120, unitsSold: 4 });
  });
});

describe.skipIf(!testDatabaseUrl())("shared sales figures", () => {
  it("splits by shop, filters by category and adds up across shops", async () => {
    const shopA = await createShop("A");
    const shopB = await createShop("B");
    const empty = await createShop("C");
    const shirts = await prisma.productCategory.create({ data: { name: uniq("Shirts") } });
    const shirt = await createVariant({ sellingPrice: 100, buyingPrice: 40 });
    await prisma.product.update({
      where: { id: shirt.productId },
      data: { categoryId: shirts.id },
    });
    const trousers = await createVariant({ sellingPrice: 200, buyingPrice: 120 });
    for (const shop of [shopA, shopB]) {
      await setStock(shirt.id, shop.id, 20);
      await setStock(trousers.id, shop.id, 20);
    }
    await signInAs(await createUser("Admin"));

    await sell(shopA.id, shirt.id, 2);
    await sell(shopA.id, trousers.id, 1);
    await sell(shopB.id, shirt.id, 5);

    const ids = [shopA.id, shopB.id, empty.id];
    const byShop = await salesTotalsByBranch({ branchIds: ids, from: EPOCH });
    expect(byShop.get(shopA.id)).toMatchObject({ netSales: 400, cogs: 200, receipts: 2 });
    expect(byShop.get(shopB.id)).toMatchObject({ netSales: 500, cogs: 200, receipts: 1 });
    expect(byShop.get(empty.id)).toMatchObject({ netSales: 0, receipts: 0 });

    const all = await salesTotals({ branchIds: ids, from: EPOCH });
    expect(addTotals(byShop.values())).toEqual(all);

    const onlyShirts = await salesTotals({
      branchIds: ids,
      from: EPOCH,
      categoryId: shirts.id,
    });
    expect(onlyShirts).toMatchObject({ netSales: 700, unitsSold: 7, cogs: 280 });

    const top = await salesByProduct({ branchIds: ids, from: EPOCH });
    expect(top.map((p) => [p.productId, p.unitsSold])).toEqual([
      [shirt.productId, 7],
      [trousers.productId, 1],
    ]);

    expect(await salesTotals({ branchIds: [], from: EPOCH })).toMatchObject({ netSales: 0 });
  });

  it("puts sales on the shop's calendar day, not the server's", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 10, buyingPrice: 5 });
    await setStock(variant.id, shop.id, 10);
    await signInAs(await createUser("Admin"));

    const late = await sell(shop.id, variant.id, 1);
    const early = await sell(shop.id, variant.id, 2);
    // 20:30 UTC = 23:30 in Addis Ababa (19th); 21:30 UTC = 00:30 on the 20th.
    await prisma.sale.update({
      where: { id: late },
      data: { createdAt: new Date("2026-12-19T20:30:00Z") },
    });
    await prisma.sale.update({
      where: { id: early },
      data: { createdAt: new Date("2026-12-19T21:30:00Z") },
    });

    const days = await salesByDay({ branchIds: [shop.id], from: EPOCH });
    expect(days.get("2026-12-19")?.netSales).toBe(10);
    expect(days.get("2026-12-20")?.netSales).toBe(20);
  });
});
