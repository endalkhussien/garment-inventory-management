import { describe, expect, it } from "vitest";

import { nextDocumentNumber } from "@/lib/document-numbers";
import {
  adjustFinishedGoodsWithMovement,
  InsufficientStockError,
} from "@/lib/finished-goods-stock";
import { applyVariantPriceChange } from "@/lib/price-changes";
import { prisma } from "@/lib/prisma";

import { testDatabaseUrl } from "../test-db";
import { createShop, createVariant, setStock, stockOf } from "./fixtures";

describe.skipIf(!testDatabaseUrl())("shop stock", () => {
  it("never sells more than is on hand under concurrent sales", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 100 });
    await setStock(variant.id, shop.id, 5);

    const attempts = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        prisma.$transaction((tx) =>
          adjustFinishedGoodsWithMovement(tx, {
            variantId: variant.id,
            branchId: shop.id,
            delta: -1,
            type: "SALE",
          }),
        ),
      ),
    );

    const ok = attempts.filter((a) => a.status === "fulfilled");
    const refused = attempts.filter(
      (a) => a.status === "rejected" && a.reason instanceof InsufficientStockError,
    );
    expect(ok).toHaveLength(5);
    expect(refused).toHaveLength(7);
    expect(await stockOf(variant.id, shop.id)).toBe(0);
    expect(
      await prisma.finishedGoodsMovement.count({ where: { variantId: variant.id } }),
    ).toBe(5);
  });

  it("creates the stock row on first receipt", async () => {
    const shop = await createShop();
    const variant = await createVariant({ sellingPrice: 100 });
    await Promise.all(
      [3, 4].map((qty) =>
        prisma.$transaction((tx) =>
          adjustFinishedGoodsWithMovement(tx, {
            variantId: variant.id,
            branchId: shop.id,
            delta: qty,
            type: "ADJUSTMENT",
          }),
        ),
      ),
    );
    expect(await stockOf(variant.id, shop.id)).toBe(7);
  });
});

describe.skipIf(!testDatabaseUrl())("document numbers", () => {
  it("hands out unique consecutive numbers under concurrency", async () => {
    const numbers = await Promise.all(
      Array.from({ length: 20 }, () =>
        prisma.$transaction((tx) => nextDocumentNumber(tx, "shopOrder")),
      ),
    );
    expect(new Set(numbers).size).toBe(20);
    const values = numbers.map((n) => Number(n.slice(3))).sort((a, b) => a - b);
    expect(values[values.length - 1] - values[0]).toBe(19);
    expect(numbers[0]).toMatch(/^SO-\d{5}$/);
  });
});

describe.skipIf(!testDatabaseUrl())("HQ price changes", () => {
  it("updates the price and records history per price type", async () => {
    const variant = await createVariant({ sellingPrice: 100, buyingPrice: 60 });
    await prisma.$transaction((tx) =>
      applyVariantPriceChange(tx, {
        variantId: variant.id,
        sellingPrice: 120,
        buyingPrice: 70,
        changedById: null,
        source: "manual",
        reason: "Supplier increase",
      }),
    );

    const updated = await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } });
    expect(Number(updated.sellingPrice)).toBe(120);
    expect(Number(updated.buyingPrice)).toBe(70);

    const history = await prisma.priceHistory.findMany({
      where: { variantId: variant.id },
      orderBy: { priceType: "asc" },
    });
    expect(history.map((h) => [h.priceType, Number(h.oldPrice), Number(h.newPrice)])).toEqual([
      ["SELLING", 100, 120],
      ["STANDARD_COST", 60, 70],
    ]);
    expect(history.every((h) => h.reason === "Supplier increase" && h.source === "manual")).toBe(true);
  });

  it("records nothing when the price does not change", async () => {
    const variant = await createVariant({ sellingPrice: 100 });
    await prisma.$transaction((tx) =>
      applyVariantPriceChange(tx, {
        variantId: variant.id,
        sellingPrice: 100,
        changedById: null,
        source: "manual",
      }),
    );
    expect(await prisma.priceHistory.count({ where: { variantId: variant.id } })).toBe(0);
  });
});
