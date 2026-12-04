import { describe, expect, it } from "vitest";
import type { OrderItemDetail } from "@/lib/types/order";
import {
  countCombinations,
  parseCombinationLimit,
  parseCombinationSize,
} from "@/lib/analytics/combinations";

// One line of an order: dish, quantity and size are the only things the counting looks at.
function line(id: string, over: Partial<OrderItemDetail> = {}): OrderItemDetail {
  return {
    menu_item_id: id,
    size_id: `${id}-regular`,
    item_name: id.toUpperCase(),
    size_name: "Regular",
    unit_price: 50,
    quantity: 1,
    subtotal: 50,
    status: "served",
    ...over,
  };
}
const order = (...ids: string[]) => ({ items: ids.map((id) => line(id)) });
const names = (list: ReturnType<typeof countCombinations>) => list.map((c) => c.items.map((i) => i.id).join("+"));

describe("countCombinations", () => {
  it("counts a pair once however many lines repeat it (the 400% case)", () => {
    const [only, ...rest] = countCombinations([order("tea", "momo", "tea", "momo")], 2, 10);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ combination_count: 1, percentage: 100 });
  });

  it("never pairs a dish with itself, however often it was ordered", () => {
    expect(countCombinations([order("tea", "tea", "tea")], 2, 10)).toEqual([]);
    expect(countCombinations([order("tea", "tea", "tea")], 3, 10)).toEqual([]);
  });

  it("counts two sizes of a dish, and a quantity above 1, as one dish", () => {
    const items = [
      line("tea", { size_id: "small", quantity: 3 }),
      line("tea", { size_id: "large", quantity: 2 }),
      line("momo", { quantity: 4 }),
    ];
    const result = countCombinations([{ items }], 2, 10);
    expect(result).toHaveLength(1);
    expect(result[0].combination_count).toBe(1);
  });

  it("gives three pairs and one triple for an order of three dishes", () => {
    const orders = [order("a", "b", "c")];
    expect(names(countCombinations(orders, 2, 10))).toEqual(["a+b", "a+c", "b+c"]);
    expect(names(countCombinations(orders, 3, 10))).toEqual(["a+b+c"]);
  });

  it("counts a pair on an order of five dishes once, and finds every triple", () => {
    const orders = [order("a", "b", "c", "d", "e")];
    const pairs = countCombinations(orders, 2, 50);
    expect(pairs).toHaveLength(10);
    expect(pairs.every((p) => p.combination_count === 1)).toBe(true);
    expect(countCombinations(orders, 3, 50)).toHaveLength(10);
  });

  it("is the same combination whatever order the lines came in", () => {
    const result = countCombinations([order("momo", "tea"), order("tea", "momo")], 2, 10);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ key: "momo+tea", combination_count: 2, percentage: 100 });
  });

  it("ignores held and cancelled lines", () => {
    const items = [
      line("tea"),
      line("momo", { status: "cancelled" as unknown as OrderItemDetail["status"] }),
      line("soup", { status: "held" as unknown as OrderItemDetail["status"] }),
    ];
    expect(countCombinations([{ items }], 2, 10)).toEqual([]);
  });

  it("is a percentage of all paid orders, and never passes 100", () => {
    const orders = [order("a", "b"), order("a", "b", "a", "b"), order("c"), order("a")];
    const [top] = countCombinations(orders, 2, 10);
    expect(top).toMatchObject({ key: "a+b", combination_count: 2, percentage: 50 });
    for (const size of [2, 3] as const) {
      expect(countCombinations(orders, size, 10).every((c) => c.percentage <= 100)).toBe(true);
    }
  });

  it("never combines dishes of different orders (so different tables)", () => {
    expect(countCombinations([order("tea"), order("momo")], 2, 10)).toEqual([]);
  });

  it("keeps a fixed order for ties, and sorts by count first", () => {
    const orders = [order("c", "d"), order("a", "b"), order("e", "f"), order("e", "f")];
    expect(names(countCombinations(orders, 2, 10))).toEqual(["e+f", "a+b", "c+d"]);
    expect(names(countCombinations([...orders].reverse(), 2, 10))).toEqual(["e+f", "a+b", "c+d"]);
  });

  it("keeps the name each dish was ordered under, and applies the limit", () => {
    const orders = [
      { items: [line("a", { item_name: "Tea" }), line("b", { item_name: "Momo" })] },
      order("c", "d"),
      order("c", "d"),
    ];
    const [first] = countCombinations(orders, 2, 1);
    expect(countCombinations(orders, 2, 1)).toHaveLength(1);
    expect(first.items).toEqual([
      { id: "c", name: "C" },
      { id: "d", name: "D" },
    ]);
    expect(countCombinations(orders, 2, 10).find((c) => c.key === "a+b")?.items.map((i) => i.name)).toEqual(["Tea", "Momo"]);
  });

  it("has nothing for no orders, or orders with too few dishes for the size", () => {
    expect(countCombinations([], 2, 10)).toEqual([]);
    expect(countCombinations([order("a", "b")], 3, 10)).toEqual([]);
  });

  it("does not drop dishes from a large order", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `d${String(i).padStart(2, "0")}`);
    expect(countCombinations([order(...ids)], 3, 5000)).toHaveLength(1140);
    expect(countCombinations([order(...ids)], 2, 5000)).toHaveLength(190);
  });
});

describe("request values", () => {
  it("accepts only 2 or 3 as a size, and 2 when none is given", () => {
    expect(parseCombinationSize(null)).toBe(2);
    expect(parseCombinationSize("2")).toBe(2);
    expect(parseCombinationSize("3")).toBe(3);
    for (const bad of ["1", "4", "", "two", "3.0", "03", "2 "]) expect(parseCombinationSize(bad)).toBeNull();
  });

  it("accepts a limit of 1 to 50 whole, and the fallback when none is given", () => {
    expect(parseCombinationLimit(null, 5)).toBe(5);
    expect(parseCombinationLimit("1", 5)).toBe(1);
    expect(parseCombinationLimit("50", 5)).toBe(50);
    for (const bad of ["0", "51", "-1", "2.5", "abc", "", "1e2"]) expect(parseCombinationLimit(bad, 5)).toBeNull();
  });
});
