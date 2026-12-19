import { describe, expect, it } from "vitest";

import { importExternalSales } from "@/lib/actions/import-sales";
import { createReturn, createSale } from "@/lib/actions/sales";
import { applyVariantPriceChange } from "@/lib/price-changes";
import { prisma } from "@/lib/prisma";

import { testDatabaseUrl } from "../test-db";
import {
  createShop,
  createUser,
  createVariant,
  setStock,
  signInAs,
  stockOf,
} from "./fixtures";

describe.skipIf(!testDatabaseUrl())("direct sales", () => {
  it("charges the current HQ price, not the client's", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 100 });
    await setStock(variant.id, shop.id, 10);
    await signInAs(await createUser("Salesperson", [shop.id]));

    const sale = await createSale({
      branchId: shop.id,
      variantId: variant.id,
      quantity: 2,
      unitPrice: 100,
      paymentMethod: "CASH",
    });
    expect(sale).toMatchObject({ success: true });
    const saved = await prisma.sale.findUniqueOrThrow({ where: { id: sale.id! } });
    expect(Number(saved.total)).toBe(200);

    // HQ raises the price while the cashier's page still shows the old one.
    await prisma.$transaction((tx) =>
      applyVariantPriceChange(tx, {
        variantId: variant.id,
        sellingPrice: 120,
        changedById: null,
        source: "manual",
      }),
    );
    const stale = await createSale({
      branchId: shop.id,
      variantId: variant.id,
      quantity: 1,
      unitPrice: 100,
      paymentMethod: "CASH",
    });
    expect(stale.success).toBe(false);
    expect(stale.error).toMatch(/HQ price/);

    const fresh = await createSale({
      branchId: shop.id,
      variantId: variant.id,
      quantity: 1,
      paymentMethod: "CASH",
    });
    const freshSale = await prisma.sale.findUniqueOrThrow({ where: { id: fresh.id! } });
    expect(Number(freshSale.total)).toBe(120);
    expect(await stockOf(variant.id, shop.id)).toBe(7);
  });

  it("refuses unpriced products and other shops", async () => {
    const shop = await createShop();
    const other = await createShop();
    const unpriced = await createVariant({ sellingPrice: 0 });
    const priced = await createVariant({ sellingPrice: 50 });
    await setStock(unpriced.id, shop.id, 5);
    await setStock(priced.id, other.id, 5);
    await signInAs(await createUser("Salesperson", [shop.id]));

    const awaiting = await createSale({
      branchId: shop.id,
      variantId: unpriced.id,
      quantity: 1,
      paymentMethod: "CASH",
    });
    expect(awaiting.error).toMatch(/awaiting an HQ price/);

    const elsewhere = await createSale({
      branchId: other.id,
      variantId: priced.id,
      quantity: 1,
      paymentMethod: "CASH",
    });
    expect(elsewhere.success).toBe(false);
    expect(await stockOf(priced.id, other.id)).toBe(5);
  });
});

describe.skipIf(!testDatabaseUrl())("returns", () => {
  it("returns a sale only once, even when submitted twice at the same time", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 80 });
    await setStock(variant.id, shop.id, 4);
    await signInAs(await createUser("Shop Manager", [shop.id]));

    const sale = await createSale({
      branchId: shop.id,
      variantId: variant.id,
      quantity: 3,
      paymentMethod: "CASH",
    });
    expect(await stockOf(variant.id, shop.id)).toBe(1);

    const results = await Promise.all([
      createReturn({ saleId: sale.id!, reason: "Wrong size" }),
      createReturn({ saleId: sale.id!, reason: "Wrong size" }),
    ]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(await stockOf(variant.id, shop.id)).toBe(4);

    const again = await createReturn({ saleId: sale.id!, reason: "Again" });
    expect(again.error).toMatch(/already been returned/);
  });

  it("is not allowed for salespeople", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 80 });
    await setStock(variant.id, shop.id, 2);
    await signInAs(await createUser("Salesperson", [shop.id]));
    const sale = await createSale({
      branchId: shop.id,
      variantId: variant.id,
      quantity: 1,
      paymentMethod: "CASH",
    });
    const result = await createReturn({ saleId: sale.id!, reason: "x" });
    expect(result.success).toBe(false);
  });
});

describe.skipIf(!testDatabaseUrl())("sales import", () => {
  it("skips receipts already imported for the shop", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 60 });
    await setStock(variant.id, shop.id, 10);
    await signInAs(await createUser("Shop Manager", [shop.id]));

    const file = {
      branchId: shop.id,
      lines: [
        { code: variant.sku, quantity: 1, externalReceipt: "R-100" },
        { code: variant.sku, quantity: 2, externalReceipt: "R-101" },
      ],
    };
    const first = await importExternalSales(file);
    expect(first).toMatchObject({ success: true, imported: 2 });

    const second = await importExternalSales(file);
    expect(second.success).toBe(false);
    expect(second.error).toMatch(/already imported/);

    const mixed = await importExternalSales({
      ...file,
      lines: [...file.lines, { code: variant.sku, quantity: 1, externalReceipt: "R-102" }],
    });
    expect(mixed).toMatchObject({ success: true, imported: 1 });
    expect(mixed.duplicates?.sort()).toEqual(["R-100", "R-101"]);
    expect(await stockOf(variant.id, shop.id)).toBe(6);
  });

  it("is refused without the import permission", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 60 });
    await signInAs(await createUser("Salesperson", [shop.id]));
    const result = await importExternalSales({
      branchId: shop.id,
      lines: [{ code: variant.sku, quantity: 1, externalReceipt: "R-1" }],
    });
    expect(result.success).toBe(false);
  });
});
