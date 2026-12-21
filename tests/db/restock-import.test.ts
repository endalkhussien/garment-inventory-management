import { describe, expect, it } from "vitest";

import { restockImport } from "@/lib/actions/restock";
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

describe.skipIf(!testDatabaseUrl())("restock import", () => {
  it("adds stock for a large template in one go", async () => {
    const shop = await createShop();
    await signInAs(await createUser("Stock Manager", [shop.id]));

    const variants: Awaited<ReturnType<typeof createVariant>>[] = [];
    for (let i = 0; i < 150; i++) {
      variants.push(await createVariant({ sellingPrice: 100 }));
    }
    await setStock(variants[0]!.id, shop.id, 5);

    const lines = variants.map((v, i) => ({ code: v.sku, quantity: i + 1 }));
    // Codes match whatever the case, and a repeated code adds up.
    lines[1] = { code: variants[1]!.sku.toLowerCase(), quantity: 2 };
    lines.push({ code: variants[2]!.sku, quantity: 10 });
    lines.push({ code: "NO-SUCH-CODE", quantity: 4 });

    const result = await restockImport({ branchId: shop.id, lines, note: "" });

    expect(result).toMatchObject({
      success: true,
      imported: 151,
      skipped: ["NO-SUCH-CODE"],
    });
    expect(await stockOf(variants[0]!.id, shop.id)).toBe(6);
    expect(await stockOf(variants[1]!.id, shop.id)).toBe(2);
    expect(await stockOf(variants[2]!.id, shop.id)).toBe(13);
    expect(await stockOf(variants[149]!.id, shop.id)).toBe(150);

    const movements = await prisma.finishedGoodsMovement.findMany({
      where: { branchId: shop.id, type: "RESTOCK_IMPORT" },
    });
    expect(movements).toHaveLength(150);
    const first = movements.find((m) => m.variantId === variants[0]!.id)!;
    expect(first).toMatchObject({ delta: 1, quantity: 1, balanceAfter: 6 });
    const merged = movements.find((m) => m.variantId === variants[2]!.id)!;
    expect(merged).toMatchObject({ delta: 13, balanceAfter: 13 });
    expect(merged.note).toContain(variants[2]!.sku);
  });

  it("gives up quickly, with a clear message, when stock is locked by a stuck session", async () => {
    const shop = await createShop();
    const [a, b] = [await createVariant({ sellingPrice: 100 }), await createVariant({ sellingPrice: 100 })];
    await setStock(a.id, shop.id, 5);
    await signInAs(await createUser("Stock Manager", [shop.id]));

    // Another session locks one stock row and leaves its transaction open.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const stuck = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT "quantity" FROM "FinishedGoodsStock"
          WHERE "variantId" = ${a.id} AND "branchId" = ${shop.id} FOR UPDATE`;
        locked();
        await held;
      },
      { timeout: 60_000 },
    );
    await isLocked;

    const started = Date.now();
    const result = await restockImport({
      branchId: shop.id,
      lines: [
        { code: b.sku, quantity: 3 },
        { code: a.sku, quantity: 2 },
      ],
      note: "",
    });
    const took = Date.now() - started;
    release();
    await stuck;

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/locked by another unfinished operation/);
    expect(took).toBeLessThan(15_000);
    // All or nothing: the unlocked product was not restocked either.
    expect(await stockOf(b.id, shop.id)).toBe(0);
    expect(await stockOf(a.id, shop.id)).toBe(5);
  });

  it("changes nothing when no code matches", async () => {
    const shop = await createShop();
    await signInAs(await createUser("Stock Manager", [shop.id]));

    const result = await restockImport({
      branchId: shop.id,
      lines: [{ code: "Product lines", quantity: 12 }],
      note: "",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/No matching products for codes: Product lines/);
    expect(
      await prisma.finishedGoodsMovement.count({ where: { branchId: shop.id } }),
    ).toBe(0);
  });
});
