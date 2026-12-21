import { describe, expect, it } from "vitest";

import { classify, matchesSearch, sortRows } from "@/lib/stock-insights";
import { summarize, trendLabel } from "@/lib/stock-view";

function line(id: string, quantity: number, sold: number, extra: Partial<Parameters<typeof classify>[0][0]> = {}) {
  return {
    stockId: id,
    variantId: id,
    branchId: "shop",
    branchName: "Shop",
    productName: `Shirt ${id}`,
    code: `C${id}`,
    sku: `SKU-${id}`,
    size: "M",
    color: "Blue",
    category: "Men",
    categoryId: "men",
    quantity,
    reorderAt: 5,
    sellingPrice: 100,
    buyingPrice: 50,
    inQty: 0,
    outQty: sold,
    sold,
    soldPrevious: 0,
    lastSoldAt: null,
    ...extra,
  };
}

describe("stock classification", () => {
  it("marks the top fifth of selling lines fast and unsold stock slow", () => {
    const rows = classify(
      [
        line("a", 50, 100),
        line("b", 50, 40),
        line("c", 50, 30),
        line("d", 50, 20),
        line("e", 50, 10),
        line("f", 50, 0),
        line("g", 0, 0),
        line("h", 400, 3),
      ],
      30,
    );
    const by = (id: string) => rows.find((r) => r.stockId === id)!;
    expect(by("a").movement).toBe("fast");
    expect(by("b").movement).toBe("normal");
    expect(by("f").movement).toBe("slow");
    expect(by("g")).toMatchObject({ movement: "idle", status: "out" });
    // 400 units selling 0.1 a day: 4000 days of cover.
    expect(by("h").movement).toBe("slow");
  });

  it("suggests an order when stock runs short", () => {
    const [lasting, short, low] = classify(
      [line("a", 100, 30), line("b", 10, 30), line("c", 5, 0)],
      30,
    );
    expect(lasting.suggestedOrder).toBe(0);
    // 1 a day: 30 days of sales + minimum 5, less 10 in stock.
    expect(short).toMatchObject({ daysOfCover: 10, suggestedOrder: 25 });
    expect(low).toMatchObject({ status: "low", suggestedOrder: 1 });
  });

  it("puts out-of-stock best sellers first", () => {
    const rows = classify([line("ok", 50, 1), line("out-slow", 0, 1), line("out-fast", 0, 9), line("low", 2, 0)], 30);
    expect(sortRows(rows, "urgent").map((r) => r.stockId)).toEqual(["out-fast", "out-slow", "low", "ok"]);
  });

  it("searches every word and summarizes", () => {
    const [row] = classify([line("x1", 4, 2, { soldPrevious: 4, inQty: 6 })], 30);
    expect(matchesSearch(row, "shirt blue")).toBe(true);
    expect(matchesSearch(row, "sku-x1 men")).toBe(true);
    expect(matchesSearch(row, "shirt red")).toBe(false);
    expect(summarize([row])).toMatchObject({ units: 4, low: 1, sold: 2, inQty: 6, valueAtCost: 200, valueAtPrice: 400 });
    expect(trendLabel(2, 4)).toEqual({ label: "−50%", tone: "down" });
    expect(trendLabel(3, 0)).toEqual({ label: "new", tone: "up" });
    expect(trendLabel(0, 0).label).toBe("—");
  });
});
