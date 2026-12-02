import { beforeEach, describe, expect, it, vi } from "vitest";

// The customer menu is cached (ISR + unstable_cache). These tests pin the parts the
// caching relies on: failures are reported as { success: false } and thrown inside
// the cached function (so they are never stored), and the cache key/tags are the ones
// the menu, table and profile actions invalidate.

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  cacheCalls: [] as { key: string[]; options: { tags?: string[]; revalidate?: number } }[],
  // What the popular-dishes count query returns: [menu item id, live order lines].
  popularCounts: [] as Array<{ menu_item_id: string; n: number }>,
  popularSql: [] as Array<{ text: string; params: unknown[] }>,
  // Every table read, in order.
  reads: [] as string[],
  // Tables whose read fails as a database error would.
  failing: [] as string[],
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  // Run the function directly, and record how it was cached.
  unstable_cache: (
    fn: () => Promise<unknown>,
    key: string[],
    options: { tags?: string[]; revalidate?: number },
  ) => {
    state.cacheCalls.push({ key, options });
    return fn;
  },
}));
vi.mock("@/lib/auth/business", () => ({ getOwnedBusinessId: vi.fn() }));
vi.mock("@/lib/db", () => ({
  query: async (text: string, params: unknown[]) => {
    state.popularSql.push({ text, params });
    return state.popularCounts;
  },
}));
vi.mock("@/lib/supabase/server", () => {
  const makeClient = () => ({
    from(table: string) {
      state.reads.push(table);
      const filters: Record<string, unknown> = {};
      let inFilter: [string, unknown[]] | null = null;
      let gteFilter: [string, string] | null = null;
      const rows = () =>
        (state.tables[table] ?? []).filter(
          (row) =>
            Object.entries(filters).every(([col, val]) => row[col] === val) &&
            (!inFilter || inFilter[1].includes(row[inFilter[0]])) &&
            (!gteFilter || String(row[gteFilter[0]]) >= gteFilter[1]),
        );
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          return query;
        },
        in: (column: string, values: unknown[]) => {
          inFilter = [column, values];
          return query;
        },
        gte: (column: string, value: string) => {
          gteFilter = [column, value];
          return query;
        },
        order: () => query,
        single: async () => {
          if (state.failing.includes(table)) return { data: null, error: new Error(`${table}: connection timeout`) };
          const found = rows()[0];
          return found
            ? { data: found, error: null }
            : { data: null, error: { message: "no rows" } };
        },
        // no row is not an error; a failed read is
        maybeSingle: async () =>
          state.failing.includes(table)
            ? { data: null, error: new Error(`${table}: connection timeout`) }
            : { data: rows()[0] ?? null, error: null },
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve({ data: rows(), error: null }).then(resolve, reject),
      };
      return query;
    },
  });
  return {
    createSupabaseServerClient: async () => makeClient(),
    supabaseAdmin: makeClient(),
  };
});

import { getPublicMenuData } from "@/lib/actions/table/actions";

const BUSINESS = "biz-1";
const TABLE = "table-1";

function seed() {
  state.cacheCalls = [];
  state.popularCounts = [];
  state.popularSql = [];
  state.reads = [];
  state.failing = [];
  state.tables = {
    business_information: [
      {
        id: BUSINESS,
        user_id: "owner-1",
        business_type: "Cafe",
        location: "Thimphu",
        description: "Tea house",
        logo_url: "https://example.com/logo.jpg",
        cover_photo_url: null,
        gst_rate: "5",
        service_charge_rate: "10",
      },
    ],
    user_profiles: [{ id: "owner-1", business_name: "The Mellow Mug" }],
    restaurant_tables: [
      { id: TABLE, business_id: BUSINESS, table_number: "1", is_active: true },
      { id: "table-off", business_id: BUSINESS, table_number: "9", is_active: false },
    ],
    menu_categories: [
      { id: "cat-1", business_id: BUSINESS, name: "Hot Beverages", description: null, display_order: 1, is_active: true },
      { id: "cat-hidden", business_id: BUSINESS, name: "Hidden", description: null, display_order: 2, is_active: false },
    ],
    menu_items: [
      { id: "item-1", category_id: "cat-1", name: "Black Tea", description: "Tea", image_url: null, is_available: true, is_hidden: false, is_vegetarian: true, display_order: 1 },
      { id: "item-2", category_id: "cat-1", name: "Milk Tea", description: "Tea", image_url: null, is_available: false, is_hidden: false, is_vegetarian: true, display_order: 2 },
      { id: "item-3", category_id: "cat-1", name: "Winter Soup", description: "Seasonal", image_url: null, is_available: true, is_hidden: true, is_vegetarian: true, display_order: 3 },
    ],
    menu_item_sizes: [
      { id: "size-1", item_id: "item-1", size_name: "Regular", price: 50, display_order: 1 },
      { id: "size-2", item_id: "item-2", size_name: "Regular", price: 55, display_order: 1 },
      { id: "size-3", item_id: "item-3", size_name: "Regular", price: 80, display_order: 1 },
    ],
  };
}

beforeEach(seed);

describe("getPublicMenuData", () => {
  it("returns the restaurant, table and the menu grouped by category", async () => {
    const result = await getPublicMenuData(BUSINESS, TABLE);
    expect(result.success).toBe(true);
    expect(result.data?.restaurant).toMatchObject({
      id: BUSINESS,
      business_name: "The Mellow Mug",
      location: "Thimphu",
      // For the order summary; numeric columns arrive as strings and are read as numbers.
      gst_rate: 5,
      service_charge_rate: 10,
      // No settings row: phone ordering is off, so the guest's list is "Your picks".
      ordering_enabled: false,
    });
    expect(result.data?.table).toEqual({ id: TABLE, table_number: "1" });

    const categories = result.data?.menu.categories ?? [];
    expect(categories.map((c) => c.name)).toEqual(["Hot Beverages"]); // inactive category hidden
    expect(categories[0].items.map((i) => i.name)).toEqual(["Black Tea", "Milk Tea"]);
    expect(categories[0].items[0].sizes).toEqual([
      { id: "size-1", size_name: "Regular", price: 50 },
    ]);
    // Unavailable items are still listed so the page can mark them unavailable.
    expect(categories[0].items[1].is_available).toBe(false);
  });

  it("leaves a hidden dish off the guest menu (a sold-out one stays, marked)", async () => {
    const items = (await getPublicMenuData(BUSINESS, TABLE)).data?.menu.categories[0].items ?? [];
    expect(items.map((i) => i.name)).toEqual(["Black Tea", "Milk Tea"]);
    expect(items.map((i) => i.name)).not.toContain("Winter Soup");
  });

  it("tags the dishes the database counts as most ordered", async () => {
    // The query only returns dishes with enough recent live lines; the menu ranks them.
    state.popularCounts = [{ menu_item_id: "item-1", n: 3 }];
    const items = (await getPublicMenuData(BUSINESS, TABLE)).data?.menu.categories[0].items ?? [];
    expect(items.map((i) => [i.name, i.is_popular])).toEqual([
      ["Black Tea", true],
      ["Milk Tea", false],
    ]);
    // Counted in the database for this restaurant, from live lines of the last 30 days, at least 3.
    const { text, params } = state.popularSql[0];
    expect(text).toMatch(/GROUP BY menu_item_id/);
    expect(text).toMatch(/status IN \('pending', 'preparing', 'ready', 'served'\)/);
    expect(params).toEqual([BUSINESS, 30, 3]);
  });

  it("still loads the menu when the popular count fails", async () => {
    state.popularCounts = null as unknown as typeof state.popularCounts;
    const result = await getPublicMenuData(BUSINESS, TABLE);
    expect(result.success).toBe(true);
    expect(result.data?.menu.categories[0].items.every((i) => !i.is_popular)).toBe(true);
  });

  it("says when guests can send orders from their phones", async () => {
    state.tables.business_settings = [{ business_id: BUSINESS, customer_ordering_enabled: true }];
    const result = await getPublicMenuData(BUSINESS, TABLE);
    expect(result.data?.restaurant.ordering_enabled).toBe(true);
  });

  it("reports an unknown restaurant as not found", async () => {
    const result = await getPublicMenuData("nope", TABLE);
    expect(result).toEqual({ success: false, error: "Restaurant not found" });
  });

  it("reports an unknown or switched-off table as not found", async () => {
    expect(await getPublicMenuData(BUSINESS, "missing")).toEqual({
      success: false,
      error: "Table not found or inactive",
    });
    expect(await getPublicMenuData(BUSINESS, "table-off")).toEqual({
      success: false,
      error: "Table not found or inactive",
    });
  });

  it("never reports a database error as 'not found' (review of #170)", async () => {
    // the table read fails: the error is passed on, and is not a 404 message
    state.failing = ["restaurant_tables"];
    expect(await getPublicMenuData(BUSINESS, TABLE)).toEqual({ success: false, error: "restaurant_tables: connection timeout" });
    // the table is missing and the restaurant read fails: still the error, not "Restaurant not found"
    state.failing = ["business_information"];
    expect(await getPublicMenuData(BUSINESS, "missing")).toEqual({ success: false, error: "business_information: connection timeout" });
    // the table is there and the restaurant read (the menu build) fails: the error, not "Restaurant not found"
    expect(await getPublicMenuData(BUSINESS, TABLE)).toEqual({ success: false, error: "business_information: connection timeout" });
  });

  it("checks the table before loading the menu, so a switched-off table's QR costs no menu load", async () => {
    expect(await getPublicMenuData(BUSINESS, "table-off")).toEqual({ success: false, error: "Table not found or inactive" });
    expect(state.reads[0]).toBe("restaurant_tables");
    expect(state.reads).not.toContain("menu_categories");
    expect(state.reads).not.toContain("menu_items");
    expect(state.popularSql).toHaveLength(0);
  });

  it("caches under the key and tags that the owner's edits invalidate", async () => {
    await getPublicMenuData(BUSINESS, TABLE);
    // The menu is cached per table; popular counts are cached per restaurant, separately.
    const menuCaches = state.cacheCalls.filter((c) => c.key[0].startsWith("public-menu-"));
    expect(menuCaches).toHaveLength(1);
    const { key, options } = menuCaches[0];
    expect(state.cacheCalls.map((c) => c.key[0])).toContain(`popular-dishes-v1-${BUSINESS}`);
    expect(key).toEqual([`public-menu-v4-${BUSINESS}-${TABLE}`]);
    expect(options.tags).toEqual(
      expect.arrayContaining([`menu-${BUSINESS}`, `table-${TABLE}`]),
    );
    expect(options.revalidate).toBe(900);
  });
});
