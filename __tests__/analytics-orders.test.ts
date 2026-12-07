import { beforeEach, describe, expect, it, vi } from "vitest";

// The dashboard asks for revenue, best sellers, peak hours and combinations at once.
// These tests pin that the three order-based analytics share one database read and
// only select the columns they use.

const state = vi.hoisted(() => ({
  orderSelects: [] as string[],
  orders: [] as unknown[],
  ordersError: null as { message: string } | null,
  kindSince: null as string | null,
}));

vi.mock("next/cache", () => ({
  // Run the function directly: the caching itself is not under test here.
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
// The dishes on the menu come from the database; here they are a fixed list (the real query has its own test).
vi.mock("@/lib/analytics/dish-catalog", () => ({
  readMenuDishes: async () => [
    { menu_item_id: "tea", item_name: "Tea" },
    { menu_item_id: "momo", item_name: "Momo" },
    { menu_item_id: "soup", item_name: "Soup" },
  ],
  readKindSince: async () => state.kindSince,
}));
// Who is signed in: an owner of biz-1. (Who may read analytics at all is tested in analytics-access.test.ts.)
vi.mock("@/lib/auth/business", () => ({
  getCurrentUserContext: async () => ({ userId: "u1", role: "restaurant-owner", businessId: "biz-1" }),
}));

vi.mock("@/lib/supabase/server", () => {
  const admin = {
    from(table: string) {
      const query = {
        select: (columns: string) => {
          if (table === "orders") state.orderSelects.push(columns);
          return query;
        },
        eq: () => query,
        gte: () => query,
        lte: () => query,
        single: async () => ({ data: { id: "biz-1" }, error: null }),
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          // Resolve on a later tick so concurrent callers overlap.
          new Promise((r) => setTimeout(r, 5))
            .then(() => ({ data: state.orders, error: state.ordersError }))
            .then(resolve, reject),
      };
      return query;
    },
    rpc: async () => ({ data: [], error: null }),
  };
  return { supabaseAdmin: admin };
});

import {
  getItemCombinations,
  getMenuItemAnalytics,
  getRevenueAnalytics,
} from "@/lib/actions/analytics/actions";

const range = { period: "yearly" as const };

function order(items: { id: string; name: string; qty: number; subtotal: number; kind?: "food" | "drink" }[]) {
  return {
    total: items.reduce((sum, i) => sum + i.subtotal, 0),
    subtotal: items.reduce((sum, i) => sum + i.subtotal, 0),
    gst_rate: 0,
    service_charge_rate: 0,
    items: items.map((i) => ({
      menu_item_id: i.id,
      item_name: i.name,
      quantity: i.qty,
      subtotal: i.subtotal,
      ...(i.kind ? { kind_at_order: i.kind } : {}),
    })),
    // The join comes back as an object or a one-element array. What was received is on the payment row.
    payments: { created_at: new Date().toISOString(), total_amount: items.reduce((sum, i) => sum + i.subtotal, 0) },
  };
}

beforeEach(() => {
  state.orderSelects = [];
  state.ordersError = null;
  state.kindSince = null;
  state.orders = [
    order([
      { id: "tea", name: "Tea", qty: 2, subtotal: 100 },
      { id: "momo", name: "Momo", qty: 1, subtotal: 150 },
    ]),
    { ...order([{ id: "tea", name: "Tea", qty: 1, subtotal: 50 }]), payments: [{ created_at: new Date().toISOString(), total_amount: 50 }] },
  ];
});

describe("analytics order reads", () => {
  it("shares one database read between revenue, best sellers and combinations", async () => {
    const [revenue, menu, combos] = await Promise.all([
      getRevenueAnalytics(range),
      getMenuItemAnalytics(range),
      getItemCombinations(range),
    ]);

    expect(state.orderSelects).toHaveLength(1);
    expect(revenue.analytics?.total_orders).toBe(2);
    expect(revenue.analytics?.total_revenue).toBe(300);
    expect(menu.best_sellers?.[0]).toMatchObject({ menu_item_id: "tea", total_quantity_sold: 3 });
    expect(combos.combinations).toHaveLength(1);
  });

  it("counts the take away orders among the orders, and reads the order's kind", async () => {
    state.orders = [
      { ...order([{ id: "tea", name: "Tea", qty: 1, subtotal: 50 }]), kind: "takeaway" },
      { ...order([{ id: "tea", name: "Tea", qty: 1, subtotal: 50 }]), kind: "table" },
      order([{ id: "tea", name: "Tea", qty: 1, subtotal: 50 }]), // no kind: counts as dine in
    ];
    const { analytics } = await getRevenueAnalytics(range);

    expect(analytics?.current_period_orders).toBe(3);
    expect(analytics?.current_period_takeaway_orders).toBe(1);
    expect(state.orderSelects[0]).toContain("kind");
  });

  it("reads pairs by default, and triples when asked for size 3", async () => {
    state.orders = [
      order([
        { id: "tea", name: "Tea", qty: 1, subtotal: 50 },
        { id: "momo", name: "Momo", qty: 1, subtotal: 150 },
        { id: "soup", name: "Soup", qty: 1, subtotal: 80 },
      ]),
    ];
    const pairs = await getItemCombinations(range);
    const triples = await getItemCombinations(range, 10, 3);

    expect(pairs.combinations).toHaveLength(3);
    expect(triples.combinations).toHaveLength(1);
    expect(triples.combinations?.[0].items.map((i) => i.name)).toEqual(["Momo", "Soup", "Tea"]);
    expect(triples.combinations?.[0]).toMatchObject({ combination_count: 1, percentage: 100 });
  });

  it("returns All, Food and Drinks best sellers together, with Low performers built from All", async () => {
    state.kindSince = "2000-01-01T00:00:00.000Z";
    state.orders = [
      order([
        { id: "momo", name: "Momo", qty: 3, subtotal: 300, kind: "food" },
        { id: "tea", name: "Tea", qty: 1, subtotal: 40, kind: "drink" },
        { id: "soup", name: "Soup", qty: 2, subtotal: 100 }, // placed before the kind was recorded
      ]),
    ];
    const menu = await getMenuItemAnalytics(range);

    expect(menu.best_sellers?.map((d) => d.menu_item_id)).toEqual(["momo", "soup", "tea"]);
    expect(menu.best_sellers_food?.map((d) => d.menu_item_id)).toEqual(["momo"]);
    expect(menu.best_sellers_drink?.map((d) => d.menu_item_id)).toEqual(["tea"]);
    expect(menu.worst_sellers).toEqual([]); // every dish on the menu is in the All best sellers
    // The period starts after Food and Drinks began, so they hold every sale of it.
    expect(menu.kind_record).toEqual({ since: "2000-01-01T00:00:00.000Z", covers_period: true });
  });

  it("says Food and Drinks do not cover the period when it starts before the kind was recorded, or nothing was recorded", async () => {
    state.kindSince = "2999-01-01T00:00:00.000Z";
    expect((await getMenuItemAnalytics(range)).kind_record).toEqual({ since: "2999-01-01T00:00:00.000Z", covers_period: false });

    state.kindSince = null;
    expect((await getMenuItemAnalytics({ period: "weekly" })).kind_record).toEqual({ since: null, covers_period: false });
  });

  it("adds money received, GST and service charge from the payment rows: a snapshot's saved amounts, and the order's own calculation for a payment without one", async () => {
    const withRates = (subtotal: number, payment: Record<string, unknown>) => ({
      ...order([{ id: "tea", name: "Tea", qty: 1, subtotal }]),
      gst_rate: 5,
      service_charge_rate: 10,
      payments: { created_at: new Date().toISOString(), ...payment },
    });
    state.orders = [
      // an old payment: no snapshot; GST 5 and service charge 10 are worked out from the order
      withRates(100, { total_amount: 115 }),
      // a snapshot: 1,000 less 100 off; GST 45 (not 50) and service charge 90 (not 100) on the discounted subtotal
      withRates(1000, {
        total_amount: 1035,
        calc_policy_version: 1,
        subtotal_before_discount: 1000,
        discount_amount: 100,
        gst_amount: 45,
        service_charge_amount: 90,
        net_due: 1035,
      }),
      // two tables paid together: each has its own payment row, and each is counted once
      withRates(200, { total_amount: 230, payment_group_id: "g1", calc_policy_version: 1, subtotal_before_discount: 200, discount_amount: 0, gst_amount: 10, service_charge_amount: 20, net_due: 230 }),
      withRates(100, { total_amount: 115, payment_group_id: "g1", calc_policy_version: 1, subtotal_before_discount: 100, discount_amount: 0, gst_amount: 5, service_charge_amount: 10, net_due: 115 }),
    ];

    const { analytics } = await getRevenueAnalytics(range);

    expect(analytics?.total_orders).toBe(4);
    expect(analytics?.total_revenue).toBe(115 + 1035 + 230 + 115);
    expect(analytics?.total_tax_collected).toBe(5 + 45 + 10 + 5);
    expect(analytics?.total_service_charge_collected).toBe(10 + 90 + 20 + 10);
    expect(analytics?.revenue_breakdown.subtotal).toBe(100 + 1000 + 200 + 100); // item sales before any discount
    expect(analytics?.current_period_revenue).toBe(115 + 1035 + 230 + 115);
  });

  it("splits the revenue into cash and bank app, and the two always add up to the revenue", async () => {
    const paid = (subtotal: number, bank_name: string | null) => ({
      ...order([{ id: "tea", name: "Tea", qty: 1, subtotal }]),
      payments: { created_at: new Date().toISOString(), total_amount: subtotal, bank_name },
    });
    state.orders = [paid(100, "Cash"), paid(250, "mBOB"), paid(40, "Cash"), paid(60, "DK Bank")];

    const { analytics } = await getRevenueAnalytics(range);

    expect(analytics?.current_period_revenue).toBe(450);
    expect(analytics?.current_period_cash).toBe(140);
    expect(analytics?.current_period_bank).toBe(310);
  });

  it("counts a split bill paid with different methods by what each person paid", async () => {
    const split = (total: number, people: Array<[string, number]>, bank_name: string | null = null) => ({
      ...order([{ id: "tea", name: "Tea", qty: 1, subtotal: total }]),
      payments: {
        created_at: new Date().toISOString(),
        total_amount: total,
        bank_name, // empty when the people used different methods
        participants_json: people.map(([bank, amount]) => ({ bank_name: bank, amount })),
      },
    });
    state.orders = [
      split(200, [["Cash", 100], ["mBOB", 100]]), // half and half
      split(300, [["Cash", 300]], "Cash"), // one person, cash
      split(100, [["DK Bank", 40], ["Cash", 20], ["mBOB", 40]]), // three people, one paid cash
    ];

    const { analytics } = await getRevenueAnalytics(range);

    expect(analytics?.current_period_revenue).toBe(600);
    expect(analytics?.current_period_cash).toBe(100 + 300 + 20);
    expect(analytics?.current_period_bank).toBe(100 + 80);
  });

  it("lists a dish that sold nothing as a low performer, and not as a best seller", async () => {
    const menu = await getMenuItemAnalytics(range);

    expect(menu.best_sellers?.map((d) => d.menu_item_id)).toEqual(["tea", "momo"]);
    expect(menu.worst_sellers).toEqual([
      { menu_item_id: "soup", item_name: "Soup", total_quantity_sold: 0, total_revenue: 0, order_count: 0, average_price: 0 },
    ]);
  });

  it("selects only the columns the analytics use", async () => {
    await getRevenueAnalytics(range);
    const [columns] = state.orderSelects;
    expect(columns).not.toContain("*");
    expect(columns).toContain("payments!inner(created_at, bank_name, participants_json, total_amount, calc_policy_version");
    expect(columns).not.toContain("special_note");
  });

  it("reads again once the previous read has finished", async () => {
    await getRevenueAnalytics(range);
    await getRevenueAnalytics(range);
    expect(state.orderSelects).toHaveLength(2);
  });

  it("does not remember a failed read", async () => {
    state.ordersError = { message: "boom" };
    expect((await getRevenueAnalytics(range)).success).toBe(false);

    state.ordersError = null;
    expect((await getRevenueAnalytics(range)).success).toBe(true);
  });
});
