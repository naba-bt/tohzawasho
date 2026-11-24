import { describe, expect, it } from "vitest";
import { DISH_RANKING_SIZE, rankDishes } from "@/lib/analytics/dish-ranking";
import type { MenuItemAnalytics } from "@/lib/types/order";

const sold = (id: string, qty: number, revenue = qty * 100, name = id): MenuItemAnalytics => ({
  menu_item_id: id,
  item_name: name,
  total_quantity_sold: qty,
  total_revenue: revenue,
  order_count: qty,
  average_price: qty ? revenue / qty : 0,
});
const dish = (id: string, name = id) => ({ menu_item_id: id, item_name: name });
const ids = (list: MenuItemAnalytics[]) => list.map((d) => d.menu_item_id);

describe("best and low performing dishes", () => {
  it("lists the best dishes by quantity sold, highest first, at most ten", () => {
    const many = Array.from({ length: 14 }, (_, i) => sold(`d${i}`, i + 1));
    const { best } = rankDishes(many, many.map((d) => dish(d.menu_item_id)));
    expect(best).toHaveLength(DISH_RANKING_SIZE);
    expect(ids(best)).toEqual(["d13", "d12", "d11", "d10", "d9", "d8", "d7", "d6", "d5", "d4"]);
  });

  it("lists the low dishes lowest first and leaves out dishes already in the best list", () => {
    const many = Array.from({ length: 14 }, (_, i) => sold(`d${i}`, i + 1));
    const { best, low } = rankDishes(many, many.map((d) => dish(d.menu_item_id)));
    expect(ids(low)).toEqual(["d0", "d1", "d2", "d3"]);
    expect(low.filter((d) => ids(best).includes(d.menu_item_id))).toEqual([]);
  });

  it("puts dishes that sold nothing at the bottom, ahead of dishes that sold a little", () => {
    const { low } = rankDishes([sold("momo", 5), sold("tea", 1)], [dish("momo"), dish("tea"), dish("soup", "Soup")], 1);
    expect(low).toEqual([sold("soup", 0, 0, "Soup")]);
  });

  it("never calls a dish that sold nothing a best seller", () => {
    const { best } = rankDishes([sold("momo", 0, 0)], [dish("momo")]);
    expect(best).toEqual([]);
  });

  it("does not list a dish that is not on the menu any more as low", () => {
    // "old" sold twice but is switched off or in a hidden category, so it is not in the menu list.
    const { best, low } = rankDishes([sold("old", 2), sold("tea", 9)], [dish("tea"), dish("soup")], 1);
    expect(ids(best)).toEqual(["tea"]);
    expect(ids(low)).toEqual(["soup"]);
    const { low: lowAll } = rankDishes([sold("old", 2), sold("tea", 9)], [dish("tea"), dish("soup")]);
    expect(ids(lowAll)).toEqual(["soup"]);
  });

  it("breaks ties by revenue, then name, the same way every time", () => {
    const list = [sold("b", 3, 300, "Beta"), sold("a", 3, 300, "Alpha"), sold("c", 3, 500, "Gamma")];
    const menu = list.map((d) => dish(d.menu_item_id, d.item_name));
    expect(ids(rankDishes(list, menu, 3).best)).toEqual(["c", "a", "b"]);
    expect(ids(rankDishes([...list].reverse(), [...menu].reverse(), 3).best)).toEqual(["c", "a", "b"]);

    const zero = [dish("z", "Zed"), dish("y", "Yam"), dish("x", "Xo")];
    expect(ids(rankDishes([], zero).low)).toEqual(["x", "y", "z"]);
  });

  it("returns empty lists for a restaurant with no dishes and no sales", () => {
    expect(rankDishes([], [])).toEqual({ best: [], low: [] });
  });
});
