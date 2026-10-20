import { describe, expect, it } from "vitest";
import {
  amountsFromPercentages,
  distributeByItem,
  distributeEqual,
  round2,
  toSelectedItems,
  type UniqueOrderItem,
} from "@/lib/utils/split-bill";

const sum = (values: number[]) => round2(values.reduce((a, b) => a + b, 0));

describe("round2", () => {
  it("rounds to two decimals", () => {
    expect(round2(10.005)).toBe(10.01);
    expect(round2(10.004)).toBe(10);
    expect(round2(0.1 + 0.2)).toBe(0.3);
  });
});

describe("distributeEqual", () => {
  it("returns nothing for zero or negative participants", () => {
    expect(distributeEqual(100, 0)).toEqual([]);
    expect(distributeEqual(100, -1)).toEqual([]);
  });

  it("splits evenly when divisible", () => {
    expect(distributeEqual(300, 3)).toEqual([100, 100, 100]);
  });

  it("puts the rounding remainder on the last person and sums exactly", () => {
    const amounts = distributeEqual(100, 3);
    expect(amounts).toEqual([33.33, 33.33, 33.34]);
    expect(sum(amounts)).toBe(100);
  });

  it("sums exactly for awkward totals", () => {
    for (const [total, people] of [
      [1234.57, 7],
      [0.05, 2],
      [999.99, 4],
      [1, 3],
    ] as const) {
      expect(sum(distributeEqual(total, people))).toBe(total);
    }
  });
});

describe("amountsFromPercentages", () => {
  it("returns nothing for no participants", () => {
    expect(amountsFromPercentages(100, [])).toEqual([]);
  });

  it("converts percentages to amounts", () => {
    expect(amountsFromPercentages(200, [50, 25, 25])).toEqual([100, 50, 50]);
  });

  it("absorbs rounding drift on the last person", () => {
    const amounts = amountsFromPercentages(99.99, [33.33, 33.33, 33.34]);
    expect(sum(amounts)).toBe(99.99);
  });
});

describe("distributeByItem", () => {
  it("returns nothing when no one has items", () => {
    expect(distributeByItem([], 100, 110)).toEqual([]);
  });

  it("adds a proportional share of GST/service charge to each person", () => {
    // subtotal 300, extras 30 (10%)
    expect(distributeByItem([100, 200], 300, 330)).toEqual([110, 220]);
  });

  it("sums exactly to the order total", () => {
    const amounts = distributeByItem([33.33, 33.33, 33.34], 100, 115.5);
    expect(sum(amounts)).toBe(115.5);
  });

  it("splits evenly when the subtotal is zero", () => {
    expect(distributeByItem([0, 0], 0, 50)).toEqual([25, 25]);
  });
});

describe("toSelectedItems", () => {
  const items: UniqueOrderItem[] = [
    {
      item_key: "m1::s1",
      menu_item_id: "m1",
      size_id: "s1",
      item_name: "Ema Datshi",
      size_name: "Regular",
      unit_price: 150,
      quantity: 2,
      subtotal: 300,
    },
    {
      item_key: "m2::s2",
      menu_item_id: "m2",
      size_id: "s2",
      item_name: "Suja",
      size_name: "Large",
      unit_price: 45.5,
      quantity: 3,
      subtotal: 136.5,
    },
  ];

  it("keeps only allocated items with their subtotals", () => {
    expect(toSelectedItems(items, { "m2::s2": 2 })).toEqual([
      {
        selection_id: "m2::s2",
        menu_item_id: "m2",
        size_id: "s2",
        item_name: "Suja",
        size_name: "Large",
        unit_price: 45.5,
        quantity: 2,
        subtotal: 91,
      },
    ]);
  });

  it("ignores zero and negative allocations", () => {
    expect(toSelectedItems(items, { "m1::s1": 0, "m2::s2": -1 })).toEqual([]);
  });
});
