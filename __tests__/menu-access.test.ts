import { beforeEach, describe, expect, it, vi } from "vitest";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";

// Menu actions are guarded by `menu:view` (reads) and `menu:edit` (writes), which today belong to the owner
// alone. Before this they were owner-only by accident: they resolved the business through the owner-only
// lookup, so a waiter simply found "no business", and nothing named the rule. These tests pin what the
// permission map says for every menu action:
//   - waiter, kitchen, bar, platform roles, an unknown role, a missing role and a signed-out caller are refused
//     BEFORE any database read, write or file upload;
//   - an owner with no business is refused;
//   - an owner cannot read or change another restaurant's category or item by passing its id;
//   - a warm cache is not served to a caller who lost access.
// The database is a small in-memory fake. `unstable_cache` really caches, keyed like the real one.

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  signedIn: true,
  role: "restaurant-owner" as string | null,
  businessId: "biz-a" as string | null,
  dbCalls: 0,
  uploads: 0,
  nextId: 1,
  tables: {} as Record<string, Row[]>,
  cache: new Map<string, unknown>(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: () => Promise<unknown>, keyParts: string[]) => async () => {
    const key = keyParts.join("|");
    if (!state.cache.has(key)) state.cache.set(key, await fn());
    return state.cache.get(key);
  },
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn() }));
vi.mock("@/lib/menu/availability", () => ({ invalidateAvailability: vi.fn() }));
vi.mock("@/lib/auth/business", () => ({
  getCurrentUserContext: vi.fn(async () =>
    state.signedIn ? { userId: "u1", role: state.role, businessId: state.businessId } : null,
  ),
  // The owner-only lookup the menu actions used before they were guarded by permission: it resolves for the
  // owner alone. Kept so the same tests can be run against the old code to see what really changed.
  getOwnedBusinessId: vi.fn(async () =>
    state.signedIn && state.role === "restaurant-owner" ? state.businessId : null,
  ),
}));
vi.mock("@/lib/supabase/storage", () => ({
  uploadFileToSupabase: vi.fn(async () => {
    state.uploads += 1;
    return { success: true, url: "http://example.test/x.png" };
  }),
  deleteFileFromSupabase: vi.fn(async () => ({ success: true })),
  extractStoragePath: vi.fn(() => null),
  generateUniqueFileName: vi.fn((name: string) => name),
  validateMenuItemImage: vi.fn(() => ({ valid: true })),
}));
vi.mock("@/lib/supabase/server", () => {
  const makeQuery = (table: string) => {
    state.dbCalls += 1;
    const filters: Array<(row: Row) => boolean> = [];
    let mode: "select" | "insert" | "update" | "delete" = "select";
    let payload: Row | Row[] | null = null;
    const matching = () => (state.tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
    const run = (single: boolean) => {
      if (mode === "insert") {
        const inserted = (Array.isArray(payload) ? payload : [payload ?? {}]).map((values) => ({
          id: `new-${state.nextId++}`,
          ...values,
        }));
        (state.tables[table] ??= []).push(...inserted);
        return { data: single ? { ...inserted[0] } : inserted, error: null };
      }
      const rows = matching();
      if (mode === "update") rows.forEach((row) => Object.assign(row, payload));
      if (mode === "delete") {
        state.tables[table] = (state.tables[table] ?? []).filter((row) => !rows.includes(row));
      }
      if (single) return { data: rows[0] ? { ...rows[0] } : null, error: null };
      return { data: rows.map((row) => ({ ...row })), error: null };
    };
    const query: Record<string, unknown> = {
      select: () => query,
      insert: (values: Row | Row[]) => {
        mode = "insert";
        payload = values;
        return query;
      },
      update: (values: Row) => {
        mode = "update";
        payload = values;
        return query;
      },
      delete: () => {
        mode = "delete";
        return query;
      },
      eq: (column: string, value: unknown) => {
        if (column === "menu_categories.business_id") {
          // the embedded join menu_items -> menu_categories used by the ownership check
          filters.push((row) => {
            const category = (state.tables.menu_categories ?? []).find((c) => c.id === row.category_id);
            return category?.business_id === value;
          });
        } else {
          filters.push((row) => row[column] === value);
        }
        return query;
      },
      in: () => query,
      neq: () => query,
      order: () => query,
      limit: () => query,
      single: async () => run(true),
      maybeSingle: async () => run(true),
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(run(false)).then(resolve, reject),
    };
    return query;
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: state.signedIn ? { id: "u1" } : null } }) },
    from: (table: string) => makeQuery(table),
    rpc: () => makeQuery("rpc"),
  };
  return { createSupabaseServerClient: async () => client, supabaseAdmin: client };
});

import {
  checkMenuSetupStatus,
  completeMenuSetup,
  createMenuCategory,
  createMenuItem,
  deleteMenuCategory,
  deleteMenuItem,
  getCompleteMenu,
  getMenuCategories,
  getMenuItems,
  updateMenuCategory,
  updateMenuItem,
  uploadMenuItemImage,
} from "@/lib/actions/menu/actions";

type Result = { success: boolean; error?: string };

const photo = () => new File([new Uint8Array([1, 2, 3])], "dish.png", { type: "image/png" });

// Every menu action, with arguments that would do real work for an owner.
const actions: Array<[string, () => Promise<Result>]> = [
  ["uploadMenuItemImage", () => uploadMenuItemImage(photo())],
  ["checkMenuSetupStatus", () => checkMenuSetupStatus()],
  ["getMenuCategories", () => getMenuCategories()],
  ["getCompleteMenu", () => getCompleteMenu()],
  ["createMenuCategory", () => createMenuCategory({ name: "Mains" } as never)],
  ["updateMenuCategory", () => updateMenuCategory("cat-a", { name: "Renamed" } as never)],
  ["deleteMenuCategory", () => deleteMenuCategory("cat-a")],
  ["getMenuItems", () => getMenuItems("cat-a")],
  [
    "createMenuItem",
    () => createMenuItem({ category_id: "cat-a", name: "Momo", description: "", sizes: [{ name: "Regular", price: 100 }] } as never),
  ],
  ["updateMenuItem", () => updateMenuItem("item-a", { name: "Renamed" } as never)],
  ["deleteMenuItem", () => deleteMenuItem("item-a")],
  ["completeMenuSetup", () => completeMenuSetup({ categories: [] } as never)],
];

const snapshot = () => JSON.stringify(state.tables);

beforeEach(() => {
  state.signedIn = true;
  state.role = "restaurant-owner";
  state.businessId = "biz-a";
  state.dbCalls = 0;
  state.uploads = 0;
  state.nextId = 1;
  state.cache.clear();
  state.tables = {
    menu_categories: [
      { id: "cat-a", business_id: "biz-a", name: "Starters", sort_order: 0 },
      { id: "cat-b", business_id: "biz-b", name: "Other restaurant", sort_order: 0 },
    ],
    menu_items: [
      { id: "item-a", category_id: "cat-a", name: "Soup" },
      { id: "item-b", category_id: "cat-b", name: "Other dish" },
    ],
  };
});

describe.each(actions)("%s", (_name, call) => {
  it.each(["waiter", "kitchen", "bar", "super-admin", "platform-admin", "unheard-of", ""])(
    "refuses the %j role before any database access or upload",
    async (role) => {
      state.role = role;
      const before = snapshot();
      const result = await call();
      expect(result.success).toBe(false);
      expect(result.error).toBe(FORBIDDEN_MESSAGE);
      expect(state.dbCalls).toBe(0);
      expect(state.uploads).toBe(0);
      expect(snapshot()).toBe(before);
    },
  );

  it("refuses a user whose role could not be read", async () => {
    state.role = null;
    const result = await call();
    expect(result.success).toBe(false);
    expect(state.dbCalls).toBe(0);
    expect(state.uploads).toBe(0);
  });

  it("refuses a signed-out caller", async () => {
    state.signedIn = false;
    const result = await call();
    expect(result.success).toBe(false);
    expect(result.error).toBe("User not authenticated");
    expect(state.dbCalls).toBe(0);
    expect(state.uploads).toBe(0);
  });

  it("refuses an owner who has no business yet", async () => {
    state.businessId = null;
    const result = await call();
    expect(result.success).toBe(false);
    expect(result.error).toBe("Business not found");
    expect(state.dbCalls).toBe(0);
    expect(state.uploads).toBe(0);
  });
});

describe("what the owner can still do", () => {
  it("reads and edits their own menu", async () => {
    expect((await getMenuCategories()).success).toBe(true);
    expect((await getCompleteMenu()).success).toBe(true);
    expect((await checkMenuSetupStatus()).success).toBe(true);
    expect((await getMenuItems("cat-a")).success).toBe(true);
    expect((await updateMenuCategory("cat-a", { name: "Renamed" } as never)).success).toBe(true);
    expect(state.tables.menu_categories.find((c) => c.id === "cat-a")?.name).toBe("Renamed");
    expect((await updateMenuItem("item-a", { name: "Renamed" } as never)).success).toBe(true);
    expect((await deleteMenuItem("item-a")).success).toBe(true);
    expect(state.tables.menu_items.some((i) => i.id === "item-a")).toBe(false);
    expect((await uploadMenuItemImage(photo())).success).toBe(true);
    expect(state.uploads).toBe(1);
  });
});

describe("another restaurant's ids", () => {
  it.each([
    ["updateMenuCategory", () => updateMenuCategory("cat-b", { name: "Hijacked" } as never)],
    ["deleteMenuCategory", () => deleteMenuCategory("cat-b")],
    ["getMenuItems", () => getMenuItems("cat-b")],
    [
      "createMenuItem",
      () => createMenuItem({ category_id: "cat-b", name: "Planted", description: "", sizes: [{ name: "Regular", price: 1 }] } as never),
    ],
    ["updateMenuItem", () => updateMenuItem("item-b", { name: "Hijacked" } as never)],
    ["deleteMenuItem", () => deleteMenuItem("item-b")],
  ])("%s refuses it and changes nothing", async (_name, call) => {
    const before = snapshot();
    const result = await call();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not found/i);
    expect(snapshot()).toBe(before);
  });
});

describe("cached reads", () => {
  it.each([
    ["checkMenuSetupStatus", () => checkMenuSetupStatus()],
    ["getMenuCategories", () => getMenuCategories()],
    ["getCompleteMenu", () => getCompleteMenu()],
  ])("%s does not serve a warm cache to a caller who lost access", async (_name, call) => {
    expect((await call()).success).toBe(true);
    expect(state.cache.size).toBeGreaterThan(0);
    const callsAfterWarmUp = state.dbCalls;

    state.role = "waiter";
    const result = await call();
    expect(result.success).toBe(false);
    expect(result.error).toBe(FORBIDDEN_MESSAGE);
    expect(state.dbCalls).toBe(callsAfterWarmUp);
  });
});

describe("a temporary photo address", () => {
  const preview = "blob:https://example.test/9cc91f41";

  it.each([
    ["createMenuItem", () => createMenuItem({ category_id: "cat-a", name: "Momo", description: "", image_url: preview } as never)],
    ["updateMenuItem", () => updateMenuItem("item-a", { image_url: preview } as never)],
    ["updateMenuItem, rewritten", () => updateMenuItem("item-a", { image_url: `/storage/v1/object/public/${preview}` } as never)],
    [
      "completeMenuSetup",
      () => completeMenuSetup({ categories: [{ name: "Mains", items: [{ name: "Momo", price: "100", image_url: preview }] }] } as never),
    ],
  ])("is refused by %s, and nothing changes", async (_name, call) => {
    const before = JSON.stringify(state.tables);
    expect(await call()).toMatchObject({ success: false, error: "The photo did not upload. Choose it again." });
    expect(JSON.stringify(state.tables)).toBe(before);
  });
});
