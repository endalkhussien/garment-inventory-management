import { describe, expect, it } from "vitest";

import { importProductPrices } from "@/lib/actions/import-prices";
import { importExternalSales } from "@/lib/actions/import-sales";
import { prisma } from "@/lib/prisma";

import { testDatabaseUrl } from "../test-db";
import {
  createShop,
  createUser,
  createVariant,
  setStock,
  signInAs,
  stockOf,
  uniq,
} from "./fixtures";

async function variants(count: number, prices = { sellingPrice: 100, buyingPrice: 40 }) {
  const list: Awaited<ReturnType<typeof createVariant>>[] = [];
  for (let i = 0; i < count; i++) list.push(await createVariant(prices));
  return list;
}

describe.skipIf(!testDatabaseUrl())("sales import, large file", () => {
  it("saves every sale, item, payment and stock movement", async () => {
    const shop = await createShop();
    const items = await variants(60);
    for (const v of items) await setStock(v.id, shop.id, 10);
    await signInAs(await createUser("Shop Manager", [shop.id]));

    const lines = [
      // 30 receipts with two lines each
      ...items.slice(0, 30).flatMap((v, i) => [
        { code: v.sku, quantity: 1, externalReceipt: `R-${i}` },
        { code: items[i + 30]!.sku, quantity: 2, externalReceipt: `R-${i}` },
      ]),
      // 40 lines without a receipt: one sale each
      ...items.slice(0, 40).map((v) => ({ code: v.sku.toLowerCase(), quantity: 3, unitPrice: 90 })),
    ];

    const result = await importExternalSales({ branchId: shop.id, lines });

    expect(result).toMatchObject({ success: true, imported: 70, lineCount: 100 });
    expect(result.totalRevenue).toBe(30 * (100 + 200) + 40 * 270);

    const sales = await prisma.sale.findMany({
      where: { branchId: shop.id },
      include: { items: true, payments: true },
    });
    expect(sales).toHaveLength(70);
    for (const sale of sales) {
      const sum = sale.items.reduce((s, i) => s + Number(i.lineTotal), 0);
      expect(Number(sale.total)).toBe(sum);
      expect(sale.payments).toHaveLength(1);
      expect(Number(sale.payments[0]!.amount)).toBe(sum);
      for (const item of sale.items) expect(Number(item.unitCost)).toBe(40);
    }
    const generated = sales.filter((s) => s.receiptNumber.startsWith("IMP-"));
    expect(new Set(generated.map((s) => s.receiptNumber)).size).toBe(40);
    const receipt = sales.find((s) => s.externalRef === "R-0")!;
    expect(receipt.items).toHaveLength(2);

    // items[0]: 1 on R-0, then 3 on its own sale → 6 left.
    expect(await stockOf(items[0]!.id, shop.id)).toBe(6);
    expect(await stockOf(items[30]!.id, shop.id)).toBe(5);
    expect(await stockOf(items[59]!.id, shop.id)).toBe(8);
    const moves = await prisma.finishedGoodsMovement.findMany({
      where: { branchId: shop.id, variantId: items[0]!.id, type: "SALE" },
      orderBy: { balanceAfter: "desc" },
    });
    expect(moves.map((m) => [m.delta, m.balanceAfter])).toEqual([
      [-1, 9],
      [-3, 6],
    ]);
    expect(moves.every((m) => m.referenceType === "Sale" && m.referenceId)).toBe(true);
  });

  it("saves nothing when one product is short", async () => {
    const shop = await createShop();
    const [a, b] = await variants(2);
    await setStock(a!.id, shop.id, 10);
    await setStock(b!.id, shop.id, 1);
    await signInAs(await createUser("Shop Manager", [shop.id]));

    const result = await importExternalSales({
      branchId: shop.id,
      lines: [
        { code: a!.sku, quantity: 2 },
        { code: b!.sku, quantity: 1, externalReceipt: "X-1" },
        { code: b!.sku, quantity: 1, externalReceipt: "X-2" },
      ],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain(`${b!.sku} (needs 2, has 1)`);
    expect(await prisma.sale.count({ where: { branchId: shop.id } })).toBe(0);
    expect(await stockOf(a!.id, shop.id)).toBe(10);
    expect(await stockOf(b!.id, shop.id)).toBe(1);
  });
});

describe.skipIf(!testDatabaseUrl())("price import, large sheet", () => {
  it("updates, audits and creates products in one go", async () => {
    await signInAs(await createUser("Admin"));
    const existing = await variants(120);
    const styleCode = uniq("STYLE");
    const style = await prisma.product.create({
      data: {
        name: styleCode,
        code: styleCode,
        variants: {
          create: [
            { size: "S", color: "Red", sku: uniq("V"), sellingPrice: 100, buyingPrice: 40 },
            { size: "M", color: "Red", sku: uniq("V"), sellingPrice: 100, buyingPrice: 40 },
          ],
        },
      },
      include: { variants: true },
    });
    const newCode = uniq("NEW");

    const result = await importProductPrices({
      createMissing: true,
      lines: [
        ...existing.map((v) => ({ code: v.sku, sellingPrice: 150 })),
        // Same variant again: ends at the last price, both changes audited.
        { code: existing[0]!.sku, sellingPrice: 175, buyingPrice: 50 },
        // A product code updates all its variants and names the product.
        { code: styleCode.toLowerCase(), sellingPrice: 300, name: "Linen shirt" },
        // A new code, listed twice.
        { code: newCode, buyingPrice: 20, sellingPrice: 60 },
        { code: newCode, sellingPrice: 65 },
      ],
    });

    expect(result).toMatchObject({ success: true, created: 1, updated: 125 });

    const first = await prisma.productVariant.findUniqueOrThrow({ where: { id: existing[0]!.id } });
    expect(Number(first.sellingPrice)).toBe(175);
    expect(Number(first.buyingPrice)).toBe(50);
    expect(Number(first.totalCostCached)).toBe(50);
    const firstHistory = await prisma.priceHistory.findMany({
      where: { variantId: existing[0]!.id, source: "bulk_import" },
      orderBy: { newPrice: "asc" },
    });
    expect(
      firstHistory.map((h) => [h.priceType, Number(h.oldPrice), Number(h.newPrice)]),
    ).toEqual([
      ["STANDARD_COST", 40, 50],
      ["SELLING", 100, 150],
      ["SELLING", 150, 175],
    ]);

    const last = await prisma.productVariant.findUniqueOrThrow({ where: { id: existing[119]!.id } });
    expect(Number(last.sellingPrice)).toBe(150);
    expect(Number(last.buyingPrice)).toBe(40);

    const styled = await prisma.product.findUniqueOrThrow({
      where: { id: style.id },
      include: { variants: true },
    });
    expect(styled.name).toBe("Linen shirt");
    expect(styled.variants.map((v) => Number(v.sellingPrice))).toEqual([300, 300]);

    const created = await prisma.product.findFirstOrThrow({
      where: { code: newCode },
      include: { variants: true, category: true },
    });
    expect(created.productNo).toBeGreaterThan(0);
    expect(created.category).not.toBeNull();
    expect(created.variants).toHaveLength(1);
    expect(Number(created.variants[0]!.sellingPrice)).toBe(65);
    expect(Number(created.variants[0]!.buyingPrice)).toBe(20);
    const createdHistory = await prisma.priceHistory.count({
      where: { variantId: created.variants[0]!.id },
    });
    expect(createdHistory).toBe(3); // opening sell + cost, then 60 → 65
  });

  it("changes nothing when no code matches and creating is off", async () => {
    await signInAs(await createUser("Admin"));
    const result = await importProductPrices({
      lines: [{ code: uniq("NOPE"), sellingPrice: 10 }],
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/No matching products/);
  });
});
