import { beforeEach, describe, expect, it, vi } from "vitest";

// A category's kind (food or drink) decides which page of the customer menu it is on. These pin
// the rules in the owner's menu actions: only "food" and "drink" are accepted, and a category made
// from a beverage template starts as a drink.

const state = vi.hoisted(() => ({
  inserts: [] as Array<Record<string, unknown>>,
  updates: [] as Array<Record<string, unknown>>,
  highestOrder: undefined as number | undefined, // the highest display_order the business has now
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
// The signed-in owner of biz-1. (Who may use the menu actions at all is tested in menu-access.test.ts.)
vi.mock("@/lib/auth/roles", () => ({
  requirePermission: vi.fn(async () => ({ ok: true, userId: "u1", businessId: "biz-1", role: "restaurant-owner" })),
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn() }));
vi.mock("@/lib/menu/availability", () => ({ invalidateAvailability: vi.fn() }));
vi.mock("@/lib/storage/local", () => ({ extractStoragePath: vi.fn() }));
vi.mock("@/lib/supabase/storage", () => ({
  deleteFileFromSupabase: vi.fn(),
  generateUniqueFileName: vi.fn(),
  uploadFileToSupabase: vi.fn(),
  validateMenuItemImage: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => {
  // Every query finds the category (so the ownership check passes) and records what is written.
  const client = () => ({
    from() {
      let written: Record<string, unknown> = {};
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        insert: (row: Record<string, unknown>) => {
          state.inserts.push(row);
          written = row;
          return query;
        },
        update: (row: Record<string, unknown>) => {
          state.updates.push(row);
          written = row;
          return query;
        },
        single: async () => ({ data: { id: "cat-1", ...written }, error: null }),
        maybeSingle: async () => ({ data: { id: "cat-1", display_order: state.highestOrder }, error: null }),
      };
      return query;
    },
  });
  return { createSupabaseServerClient: async () => client(), supabaseAdmin: client() };
});

import { createMenuCategory, createMenuItem, updateMenuCategory, updateMenuItem } from "@/lib/actions/menu/actions";

beforeEach(() => {
  state.inserts = [];
  state.updates = [];
  state.highestOrder = undefined;
});

describe("createMenuCategory kind", () => {
  it("starts a beverage template's category as a drink", async () => {
    for (const template_id of ["cold-beverages", "hot-beverages", "alcoholic-beverages"]) {
      await createMenuCategory({ name: "Drinks", template_id });
    }
    expect(state.inserts.map((row) => row.kind)).toEqual(["drink", "drink", "drink"]);
  });

  it("starts any other category as food", async () => {
    await createMenuCategory({ name: "Starters", template_id: "starters" });
    await createMenuCategory({ name: "Our specials" });
    expect(state.inserts.map((row) => row.kind)).toEqual(["food", "food"]);
  });

  it("keeps the kind the owner chose over the template's", async () => {
    await createMenuCategory({ name: "Tea Time Snacks", template_id: "hot-beverages", kind: "food" });
    expect(state.inserts[0].kind).toBe("food");
  });

  it("refuses a kind that is neither food nor drink", async () => {
    const result = await createMenuCategory({
      name: "Odd",
      kind: "dessert" as unknown as "food",
    });
    expect(result).toEqual({ success: false, error: "Invalid category kind" });
    expect(state.inserts).toHaveLength(0);
  });
});

describe("createMenuCategory order", () => {
  it("puts a new category after the others on the customer menu", async () => {
    state.highestOrder = 13;
    await createMenuCategory({ name: "Zest" });
    expect(state.inserts[0].display_order).toBe(14);
  });

  it("starts at the beginning when the restaurant has no category yet", async () => {
    state.highestOrder = undefined;
    await createMenuCategory({ name: "Starters" });
    expect(state.inserts[0].display_order).toBe(0);
  });

  it("keeps an order that is given", async () => {
    state.highestOrder = 13;
    await createMenuCategory({ name: "Specials", display_order: 2 });
    expect(state.inserts[0].display_order).toBe(2);
  });
});

describe("createMenuItem order and prices", () => {
  const dish = (sizes: Array<{ size_name: string; price: number }>) => ({
    category_id: "cat-1",
    name: "Ema Datshi",
    has_multiple_sizes: sizes.length > 1,
    sizes,
  });

  it("puts a new dish after the others in its category on the guest menu", async () => {
    state.highestOrder = 6;
    await createMenuItem(dish([{ size_name: "Regular", price: 150 }]));
    expect(state.inserts[0].display_order).toBe(7);
  });

  it("starts at the beginning in an empty category, and keeps an order that is given", async () => {
    state.highestOrder = undefined;
    await createMenuItem(dish([{ size_name: "Regular", price: 150 }]));
    await createMenuItem({ ...dish([{ size_name: "Regular", price: 150 }]), display_order: 3 });
    // (The sizes are inserted too, as one array each; only the dish rows carry a category.)
    expect(state.inserts.filter((row) => row.category_id).map((row) => row.display_order)).toEqual([0, 3]);
  });

  it("refuses a negative, missing or absurd size price and saves nothing", async () => {
    for (const price of [-50, NaN, Infinity, 1_000_001]) {
      const result = await createMenuItem(dish([{ size_name: "Regular", price }]));
      expect(result.success, String(price)).toBe(false);
    }
    // One bad size among good ones refuses the whole dish.
    const mixed = await createMenuItem(dish([{ size_name: "Small", price: 100 }, { size_name: "Large", price: -5 }]));
    expect(mixed.success).toBe(false);
    expect(state.inserts).toHaveLength(0);
  });

  it("accepts a free dish and a normal price", async () => {
    expect((await createMenuItem(dish([{ size_name: "Regular", price: 0 }]))).success).toBe(true);
    expect((await createMenuItem(dish([{ size_name: "Regular", price: 1200.5 }]))).success).toBe(true);
  });
});

describe("updateMenuItem prices", () => {
  it("refuses a bad size price and changes nothing", async () => {
    const result = await updateMenuItem("item-1", { sizes: [{ size_name: "Regular", price: -1 }] });
    expect(result.success).toBe(false);
    expect(state.updates).toHaveLength(0);
  });
});

describe("updateMenuCategory kind", () => {
  it("saves a change of kind", async () => {
    const result = await updateMenuCategory("cat-1", { kind: "drink" });
    expect(result.success).toBe(true);
    expect(state.updates[0].kind).toBe("drink");
  });

  it("refuses a kind that is neither food nor drink", async () => {
    const result = await updateMenuCategory("cat-1", { kind: "bar" as unknown as "drink" });
    expect(result).toEqual({ success: false, error: "Invalid category kind" });
    expect(state.updates).toHaveLength(0);
  });
});
