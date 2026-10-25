import { beforeEach, describe, expect, it, vi } from "vitest";

// The customer menu is cached (ISR + unstable_cache). These tests pin the parts the
// caching relies on: failures are reported as { success: false } and thrown inside
// the cached function (so they are never stored), and the cache key/tags are the ones
// the menu, table and profile actions invalidate.

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  cacheCalls: [] as { key: string[]; options: { tags?: string[]; revalidate?: number } }[],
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
vi.mock("@/lib/supabase/server", () => {
  const makeClient = () => ({
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let inFilter: [string, unknown[]] | null = null;
      const rows = () =>
        (state.tables[table] ?? []).filter(
          (row) =>
            Object.entries(filters).every(([col, val]) => row[col] === val) &&
            (!inFilter || inFilter[1].includes(row[inFilter[0]])),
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
        order: () => query,
        single: async () => {
          const found = rows()[0];
          return found
            ? { data: found, error: null }
            : { data: null, error: { message: "no rows" } };
        },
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
      { id: "item-1", category_id: "cat-1", name: "Black Tea", description: "Tea", image_url: null, is_available: true, is_vegetarian: true, display_order: 1 },
      { id: "item-2", category_id: "cat-1", name: "Milk Tea", description: "Tea", image_url: null, is_available: false, is_vegetarian: true, display_order: 2 },
    ],
    menu_item_sizes: [
      { id: "size-1", item_id: "item-1", size_name: "Regular", price: 50, display_order: 1 },
      { id: "size-2", item_id: "item-2", size_name: "Regular", price: 55, display_order: 1 },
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

  it("caches under the key and tags that the owner's edits invalidate", async () => {
    await getPublicMenuData(BUSINESS, TABLE);
    expect(state.cacheCalls).toHaveLength(1);
    const { key, options } = state.cacheCalls[0];
    expect(key).toEqual([`public-menu-v2-${BUSINESS}-${TABLE}`]);
    expect(options.tags).toEqual(
      expect.arrayContaining([`menu-${BUSINESS}`, `table-${TABLE}`]),
    );
    expect(options.revalidate).toBe(900);
  });
});
