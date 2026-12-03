import { beforeEach, describe, expect, it, vi } from "vitest";

// Placing or editing an order must be refused for a sold-out dish (the customer and staff screens
// only mirror that rule), must stay inside the caller's own menu, and must price the order with
// the restaurant's own GST and service charge, whatever the request says. The Supabase client is
// a small in-memory fake that applies .eq() / .in() / .is() filters like the real one.

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  inserted: [] as Row[],
  updated: [] as Row[],
  taxLookups: 0,
  replay: { state: "none" } as unknown,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn() }));
vi.mock("@/lib/actions/settings/actions", () => ({ getTaxSettings: vi.fn() }));
vi.mock("@/lib/auth/business", () => ({
  getCurrentUserBusinessId: vi.fn(async () => "biz-1"),
  getCurrentUserContext: vi.fn(async () => ({
    userId: "u1",
    role: "restaurant-owner",
    businessId: "biz-1",
  })),
}));
vi.mock("@/lib/supabase/server", () => {
  const makeClient = () => ({
    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      let insertValues: Row | null = null;
      let patch: Row | null = null;

      const matching = () =>
        (state.tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
      // "menu_categories.business_id" is the joined category's column: rows carry business_id.
      const column = (name: string) =>
        name === "menu_categories.business_id" ? "business_id" : name;

      const respond = (single: boolean, required: boolean) => {
        if (table === "business_information") state.taxLookups += 1;
        if (insertValues) {
          const row = { id: "new-order", ...insertValues };
          state.inserted.push(row);
          return { data: row, error: null };
        }
        const rows = matching();
        if (patch) {
          rows.forEach((row) => Object.assign(row, patch));
          state.updated.push({ ...(rows[0] ?? {}), ...patch });
        }
        if (!single) return { data: rows.map((row) => ({ ...row })), error: null };
        if (!rows[0] && required) return { data: null, error: { message: "not found" } };
        return { data: rows[0] ? { ...rows[0] } : null, error: null };
      };

      const query = {
        select: () => query,
        insert: (values: Row) => {
          insertValues = values;
          return query;
        },
        update: (values: Row) => {
          patch = values;
          return query;
        },
        eq: (name: string, value: unknown) => {
          filters.push((row) => row[column(name)] === value);
          return query;
        },
        in: (name: string, values: unknown[]) => {
          filters.push((row) => values.includes(row[column(name)]));
          return query;
        },
        is: (name: string, value: unknown) => {
          filters.push((row) => (value === null ? row[name] == null : row[name] === value));
          return query;
        },
        // keeps the list form (awaited below), like the real client; the tests have at most a few rows
        limit: () => query,
        single: async () => respond(true, true),
        maybeSingle: async () => respond(true, false),
        // Awaiting the builder itself returns the list, like the real client.
        then: (resolve: (value: unknown) => unknown) => resolve(respond(false, false)),
      };
      return query;
    },
  });
  return {
    createSupabaseServerClient: async () => makeClient(),
    supabaseAdmin: makeClient(),
  };
});

// Writing the order is the order service's job and needs a real database; it is tested in
// order-lines-db.test.ts. Here the service only records what the action asks of it (the rates, the
// lines, the checks that came first), which is what these tests are about.
vi.mock("@/lib/orders/service", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/orders/service")>();
  return {
    ...real,
    lookupStaffReplay: vi.fn(async () => state.replay),
    readOrderLines: vi.fn(async (_businessId: string, orderId: string) => {
      const order = state.tables.orders.find((row) => row.id === orderId);
      return ((order?.items as Row[]) ?? []).map((line) => ({ id: line.line_id, ...line }));
    }),
    placeStaffOrder: vi.fn(
      async (args: {
        businessId: string;
        tableId: string;
        lines: Array<{ unit_price: number; quantity: number }>;
        specialNote: string | null;
        gstRate: number;
        serviceChargeRate: number;
      }) => {
        const subtotal = args.lines.reduce((sum, l) => sum + l.unit_price * l.quantity, 0);
        const row = {
          id: "new-order",
          business_id: args.businessId,
          table_id: args.tableId,
          special_note: args.specialNote,
          gst_rate: args.gstRate,
          service_charge_rate: args.serviceChargeRate,
          subtotal,
          total:
            subtotal + (subtotal * args.gstRate) / 100 + (subtotal * args.serviceChargeRate) / 100,
          items: args.lines,
        };
        state.inserted.push(row);
        return { ok: true, order: row, replayed: false };
      },
    ),
    editStaffOrder: vi.fn(
      async (args: {
        orderId: string;
        requested?: Array<{ menu_item_id: string; size_id: string; quantity: number }>;
        rates?: { gstRate: number; serviceChargeRate: number };
        specialNote?: string;
      }) => {
        const existing = state.tables.orders.find((row) => row.id === args.orderId)!;
        const saved = {
          ...existing,
          // No rates in the call means the order keeps the ones it has.
          gst_rate: args.rates ? args.rates.gstRate : existing.gst_rate,
          service_charge_rate: args.rates
            ? args.rates.serviceChargeRate
            : existing.service_charge_rate,
          items: args.requested ?? existing.items,
          special_note: args.specialNote ?? existing.special_note,
        };
        state.updated.push(saved);
        return { ok: true, order: saved };
      },
    ),
  };
});

import { createOrder, updateOrder } from "@/lib/actions/order/actions";

const BIZ = "biz-1";

function seed() {
  state.inserted = [];
  state.updated = [];
  state.taxLookups = 0;
  state.replay = { state: "none" };
  state.tables = {
    restaurant_tables: [
      { id: "t1", business_id: BIZ, is_active: true, archived_at: null },
    ],
    orders: [],
    business_information: [{ id: BIZ, gst_rate: 5, service_charge_rate: 10 }],
    menu_items: [
      { id: "momo", name: "Pork Momo", is_available: true, business_id: BIZ },
      { id: "thukpa", name: "Thukpa", is_available: false, business_id: BIZ },
      { id: "kewa", name: "Kewa Datshi", is_available: false, business_id: BIZ },
      { id: "tea", name: "Suja", is_available: true, business_id: BIZ },
      { id: "other", name: "Other Dish", is_available: true, business_id: "biz-2" },
    ],
    menu_item_sizes: [
      { id: "momo-r", item_id: "momo", size_name: "Regular", price: 100, menu_items: { name: "Pork Momo" } },
      { id: "thukpa-r", item_id: "thukpa", size_name: "Regular", price: 80, menu_items: { name: "Thukpa" } },
      { id: "tea-r", item_id: "tea", size_name: "Cup", price: 50, menu_items: { name: "Suja" } },
    ],
  };
}

beforeEach(seed);

const create = (items: Array<[string, string, number]>, extra: Row = {}) =>
  createOrder({
    table_id: "t1",
    items: items.map(([menu_item_id, size_id, quantity]) => ({
      menu_item_id,
      size_id,
      quantity,
    })),
    ...extra,
  } as unknown as Parameters<typeof createOrder>[0]);

describe("createOrder: sold-out dishes", () => {
  it("refuses a sold-out dish and saves nothing", async () => {
    const result = await create([["thukpa", "thukpa-r", 1]]);

    expect(result.success).toBe(false);
    expect(result.error).toBe("Thukpa is sold out. Please remove it and try again.");
    expect(state.inserted).toHaveLength(0);
  });

  it("names every sold-out dish, even when others in the order are fine", async () => {
    state.tables.menu_item_sizes.push({
      id: "kewa-r",
      item_id: "kewa",
      size_name: "Regular",
      price: 90,
      menu_items: { name: "Kewa Datshi" },
    });

    const result = await create([
      ["momo", "momo-r", 2],
      ["thukpa", "thukpa-r", 1],
      ["kewa", "kewa-r", 1],
    ]);

    expect(result.success).toBe(false);
    expect(result.error).toContain("Thukpa");
    expect(result.error).toContain("Kewa Datshi");
    expect(result.error).toContain("are sold out");
    expect(state.inserted).toHaveLength(0);
  });

  it("takes an order that only has dishes that are available", async () => {
    const result = await create([
      ["momo", "momo-r", 2],
      ["tea", "tea-r", 1],
    ]);

    expect(result.success).toBe(true);
    expect(state.inserted).toHaveLength(1);
  });

  it("takes the dish again once the owner sets it back to available", async () => {
    expect((await create([["thukpa", "thukpa-r", 1]])).success).toBe(false);

    state.tables.menu_items.find((row) => row.id === "thukpa")!.is_available = true;

    expect((await create([["thukpa", "thukpa-r", 1]])).success).toBe(true);
  });

  it("refuses a dish that is on another restaurant's menu", async () => {
    const result = await create([["other", "momo-r", 1]]);

    expect(result.success).toBe(false);
    expect(result.error).toBe("One or more items are not on your menu");
    expect(state.inserted).toHaveLength(0);
  });
});

describe("createOrder: a retry of a request that already succeeded", () => {
  const retry = () => create([["thukpa", "thukpa-r", 1]], { client_request_id: "retry-key-0001" });

  it("gets the first order back even though the dish has sold out and the table has an order now", async () => {
    // Thukpa is sold out in the seed, and the first request's order is now the table's active order.
    state.tables.orders = [{ id: "first", business_id: BIZ, table_id: "t1", payment_status: "pending" }];
    state.replay = { state: "same", order: { id: "first" } };

    const result = await retry();

    expect(result).toEqual({ success: true, order: { id: "first" } });
    expect(state.inserted).toHaveLength(0);
  });

  it("refuses the same key with a different order", async () => {
    state.replay = { state: "different" };

    const result = await retry();

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already used for a different order/);
    expect(state.inserted).toHaveLength(0);
  });

  it("does nothing special for a key it has not seen: the usual checks apply", async () => {
    const result = await retry();

    expect(result.error).toBe("Thukpa is sold out. Please remove it and try again.");
  });
});

describe("createOrder: GST and service charge", () => {
  it("uses the restaurant's rates and ignores the ones in the request", async () => {
    const result = await create([["momo", "momo-r", 2]], {
      gst_rate: 0,
      service_charge_rate: 0,
    });

    expect(result.success).toBe(true);
    const saved = state.inserted[0];
    expect(saved.gst_rate).toBe(5);
    expect(saved.service_charge_rate).toBe(10);
    // 200 + 5% + 10%
    expect(saved.subtotal).toBe(200);
    expect(saved.total).toBe(230);
  });

  it("cannot be talked into a higher or negative rate either", async () => {
    await create([["momo", "momo-r", 1]], { gst_rate: 99, service_charge_rate: -50 });

    expect(state.inserted[0].gst_rate).toBe(5);
    expect(state.inserted[0].service_charge_rate).toBe(10);
  });

  it("does not guess a rate when the settings cannot be read", async () => {
    state.tables.business_information = [];

    const result = await create([["momo", "momo-r", 1]]);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/tax settings/i);
    expect(state.inserted).toHaveLength(0);
  });
});

describe("updateOrder", () => {
  const existing = () => ({
    id: "o1",
    business_id: BIZ,
    table_id: "t1",
    payment_status: "pending",
    special_note: null,
    gst_rate: 3,
    service_charge_rate: 4,
    items: [
      {
        line_id: "line-a",
        menu_item_id: "momo",
        size_id: "momo-r",
        item_name: "Pork Momo",
        size_name: "Regular",
        unit_price: 100,
        quantity: 1,
        subtotal: 100,
        status: "pending",
      },
      {
        line_id: "line-b",
        menu_item_id: "thukpa",
        size_id: "thukpa-r",
        item_name: "Thukpa",
        size_name: "Regular",
        unit_price: 80,
        quantity: 1,
        subtotal: 80,
        status: "pending",
      },
    ],
  });

  beforeEach(() => {
    state.tables.orders = [existing()];
  });

  const edit = (items: Array<[string, string, number]>, extra: Row = {}) =>
    updateOrder("o1", {
      items: items.map(([menu_item_id, size_id, quantity]) => ({
        menu_item_id,
        size_id,
        quantity,
      })),
      ...extra,
    } as unknown as Parameters<typeof updateOrder>[1]);

  it("refuses to add more of a dish that has sold out", async () => {
    const result = await edit([
      ["momo", "momo-r", 1],
      ["thukpa", "thukpa-r", 2],
    ]);

    expect(result.success).toBe(false);
    expect(result.error).toBe("Thukpa is sold out. Please remove it and try again.");
    expect(state.updated).toHaveLength(0);
  });

  it("refuses a new sold-out line", async () => {
    state.tables.orders = [
      { ...existing(), items: [existing().items[0]] },
    ];

    const result = await edit([
      ["momo", "momo-r", 1],
      ["thukpa", "thukpa-r", 1],
    ]);

    expect(result.success).toBe(false);
    expect(result.error).toContain("Thukpa");
  });

  it("lets the rest of an order be edited when a dish sold out after it was ordered", async () => {
    // Thukpa is unchanged (already on the order); a drink is added.
    const result = await edit([
      ["momo", "momo-r", 1],
      ["thukpa", "thukpa-r", 1],
      ["tea", "tea-r", 1],
    ]);

    expect(result.success).toBe(true);
    const saved = state.updated[0];
    expect((saved.items as Row[]).map((line) => line.menu_item_id)).toEqual(
      expect.arrayContaining(["momo", "thukpa", "tea"]),
    );
  });

  it("lets a sold-out line be reduced or removed", async () => {
    const result = await edit([["momo", "momo-r", 1]]);

    expect(result.success).toBe(true);
  });

  it("refuses a dish from another restaurant's menu", async () => {
    const result = await edit([
      ["momo", "momo-r", 1],
      ["thukpa", "thukpa-r", 1],
      ["other", "momo-r", 1],
    ]);

    expect(result.success).toBe(false);
    expect(result.error).toBe("One or more items are not on your menu");
  });

  it("prices an edit of the lines at the restaurant's current rates, not the request's", async () => {
    const result = await edit(
      [
        ["momo", "momo-r", 2],
        ["thukpa", "thukpa-r", 1],
      ],
      { gst_rate: 0, service_charge_rate: 0 },
    );

    expect(result.success).toBe(true);
    const saved = state.updated[0];
    expect(saved.gst_rate).toBe(5);
    expect(saved.service_charge_rate).toBe(10);
  });

  it("keeps the order's own rates for a note-only edit and ignores rates in the request", async () => {
    const result = await updateOrder("o1", {
      special_note: "no chilli",
      gst_rate: 50,
      service_charge_rate: 50,
    } as unknown as Parameters<typeof updateOrder>[1]);

    expect(result.success).toBe(true);
    const saved = state.updated[0];
    expect(saved.gst_rate).toBe(3);
    expect(saved.service_charge_rate).toBe(4);
    expect(state.taxLookups).toBe(0);
  });
});
