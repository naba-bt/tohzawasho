import { describe, expect, it } from "vitest";
import { bestDishes, DISH_RANKING_SIZE, rankDishes } from "@/lib/analytics/dish-ranking";
import { salesByKind } from "@/lib/analytics/dish-sales";
import type { OrderItemDetail } from "@/lib/types/order";

// Best sellers has All, Food and Drinks. Each is ranked from the WHOLE sales list of its kind, and a line placed before
// the kind was recorded counts under All only.

function line(id: string, quantity: number, over: Partial<OrderItemDetail> = {}): OrderItemDetail {
  return {
    menu_item_id: id,
    size_id: `${id}-size`,
    item_name: `Dish ${id}`,
    size_name: "Regular",
    unit_price: 10,
    quantity,
    subtotal: quantity * 10,
    status: "served",
    ...over,
  };
}

const order = (...items: OrderItemDetail[]) => ({ items });
const ids = (dishes: { menu_item_id: string }[]) => dishes.map((d) => d.menu_item_id);

describe("sales by kind", () => {
  it("counts every line under All, and each kind's lines under its own list", () => {
    const sales = salesByKind([
      order(line("momo", 2, { kind_at_order: "food" }), line("tea", 1, { kind_at_order: "drink" })),
      order(line("momo", 1, { kind_at_order: "food" }), line("old", 5)),
    ]);

    expect(Object.fromEntries(sales.all.map((d) => [d.menu_item_id, d.total_quantity_sold]))).toEqual({ momo: 3, tea: 1, old: 5 });
    expect(ids(sales.food)).toEqual(["momo"]);
    expect(ids(sales.drink)).toEqual(["tea"]);
  });

  it("leaves a line with no kind (or one this code does not know) out of Food and Drinks", () => {
    const sales = salesByKind([
      order(line("a", 3), line("b", 2, { kind_at_order: "beer" as unknown as "food" }), line("c", 1, { kind_at_order: "drink" })),
    ]);

    expect(ids(sales.all).sort()).toEqual(["a", "b", "c"]);
    expect(sales.food).toEqual([]);
    expect(ids(sales.drink)).toEqual(["c"]);
  });

  it("adds a dish sold under both kinds in All, and each kind counts only its own, with one name", () => {
    const sales = salesByKind([
      order(line("shake", 4, { kind_at_order: "drink", item_name: "Shake" })),
      order(line("shake", 2, { kind_at_order: "food", item_name: "Shake (dessert)" })),
    ]);

    const name = sales.all[0].item_name;
    expect(sales.all).toEqual([expect.objectContaining({ menu_item_id: "shake", total_quantity_sold: 6, total_revenue: 60 })]);
    expect(sales.drink).toEqual([expect.objectContaining({ menu_item_id: "shake", total_quantity_sold: 4, total_revenue: 40 })]);
    expect(sales.food).toEqual([expect.objectContaining({ menu_item_id: "shake", total_quantity_sold: 2, total_revenue: 20 })]);
    // The same name in all three lists: the name on the dish's latest line.
    expect(name).toBe("Shake (dessert)");
    expect(sales.food[0].item_name).toBe(name);
    expect(sales.drink[0].item_name).toBe(name);
  });

  it("works out the average price and line count of each list from its own lines", () => {
    const sales = salesByKind([
      order(line("x", 2, { kind_at_order: "food", unit_price: 10, subtotal: 20 })),
      order(line("x", 1, { kind_at_order: "food", unit_price: 40, subtotal: 40 })),
    ]);

    expect(sales.food[0]).toMatchObject({ total_quantity_sold: 3, total_revenue: 60, order_count: 2, average_price: 20 });
  });

  it("returns empty lists for no orders", () => {
    expect(salesByKind([])).toEqual({ all: [], food: [], drink: [] });
  });
});

describe("ranking Food and Drinks", () => {
  // Twelve foods outsell every drink, so the overall top 10 holds no drink at all.
  const orders = [
    order(
      ...Array.from({ length: 12 }, (_, i) => line(`food${String(i).padStart(2, "0")}`, 100 - i, { kind_at_order: "food" })),
      line("lassi", 5, { kind_at_order: "drink" }),
      line("tea", 3, { kind_at_order: "drink" }),
    ),
  ];

  it("takes the top 10 AFTER choosing the kind, so a drink outside the overall top 10 still appears in Drinks", () => {
    const sales = salesByKind(orders);

    expect(ids(bestDishes(sales.all)).some((id) => id === "lassi" || id === "tea")).toBe(false);
    expect(ids(bestDishes(sales.drink))).toEqual(["lassi", "tea"]);
    expect(bestDishes(sales.food)).toHaveLength(DISH_RANKING_SIZE);
  });

  it("never puts food in Drinks or a drink in Food", () => {
    const sales = salesByKind(orders);

    expect(ids(bestDishes(sales.food)).every((id) => id.startsWith("food"))).toBe(true);
    expect(ids(bestDishes(sales.drink)).every((id) => id === "lassi" || id === "tea")).toBe(true);
  });

  it("breaks ties the same way every time (revenue, name, then id), whatever order the lines came in", () => {
    const a = salesByKind([order(line("b", 2, { kind_at_order: "drink" }), line("a", 2, { kind_at_order: "drink" }), line("c", 2, { kind_at_order: "drink" }))]);
    const b = salesByKind([order(line("c", 2, { kind_at_order: "drink" }), line("a", 2, { kind_at_order: "drink" }), line("b", 2, { kind_at_order: "drink" }))]);

    expect(ids(bestDishes(a.drink))).toEqual(["a", "b", "c"]);
    expect(ids(bestDishes(b.drink))).toEqual(["a", "b", "c"]);
  });

  it("shows fewer than 10 when fewer sold, and nothing for an empty kind", () => {
    const sales = salesByKind([order(line("only", 1, { kind_at_order: "food" }))]);

    expect(ids(bestDishes(sales.food))).toEqual(["only"]);
    expect(bestDishes(sales.drink)).toEqual([]);
  });

  it("does not change Low performers: it is built from the All list whichever kind is shown", () => {
    const sales = salesByKind(orders);
    const menu = [{ menu_item_id: "never", item_name: "Never sold" }];

    const lowFromAll = rankDishes(sales.all, menu).low;
    // The Food and Drinks lists are only extra lists: ranking All again gives the same Low performers.
    bestDishes(sales.drink);
    bestDishes(sales.food);
    expect(rankDishes(sales.all, menu).low).toEqual(lowFromAll);
    expect(ids(lowFromAll)).toContain("never");
  });
});
