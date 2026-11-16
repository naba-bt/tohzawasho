import { beforeEach, describe, expect, it, vi } from "vitest";

// Every action that changes orders, payments, prices or uploads must run only for the roles that
// are on its list. The list is an ALLOWLIST, so a kitchen login, a waiter where only the owner is
// allowed, a role this code has never heard of (the planned `bar`), a missing role and a signed-out
// caller are all refused, and a refused call must not touch the database. Payment actions also
// refuse an order that is not pending. The Supabase client is a small in-memory fake.

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  signedIn: true,
  role: "restaurant-owner" as string | null,
  businessId: "biz-1" as string | null,
  tables: {} as Record<string, Row[]>,
  dbCalls: 0,
  uploads: 0,
  nextId: 1,
  // Runs when a row is inserted, to simulate another device changing the order in between.
  onInsert: null as null | ((table: string) => void),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn() }));
vi.mock("@/lib/auth/business", () => ({
  getCurrentUserContext: vi.fn(async () =>
    state.signedIn
      ? { userId: "u1", role: state.role, businessId: state.businessId }
      : null,
  ),
  getCurrentUserBusinessId: vi.fn(async () => {
    if (!state.signedIn) return null;
    return state.businessId;
  }),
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
  const makeClient = () => ({
    from(table: string) {
      state.dbCalls += 1;
      const filters: Array<(row: Row) => boolean> = [];
      let insertValues: Row | null = null;
      let patch: Row | null = null;
      let deleting = false;
      let limitN: number | null = null;

      const matching = () =>
        (state.tables[table] ?? []).filter((row) => filters.every((f) => f(row)));

      const run = (mode: "list" | "single" | "maybe") => {
        if (insertValues) {
          state.onInsert?.(table);
          const row = { id: `new-${state.nextId++}`, ...insertValues };
          (state.tables[table] ??= []).push(row);
          return mode === "list"
            ? { data: [row], error: null }
            : { data: { ...row }, error: null };
        }
        let rows = matching();
        if (deleting) {
          state.tables[table] = (state.tables[table] ?? []).filter((r) => !rows.includes(r));
          return { data: null, error: null };
        }
        if (patch) rows.forEach((row) => Object.assign(row, patch));
        if (limitN !== null) rows = rows.slice(0, limitN);
        if (mode === "list") return { data: rows.map((r) => ({ ...r })), error: null };
        if (!rows[0]) {
          return mode === "single"
            ? { data: null, error: { message: "not found" } }
            : { data: null, error: null };
        }
        return { data: { ...rows[0] }, error: null };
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
        delete: () => {
          deleting = true;
          return query;
        },
        eq: (name: string, value: unknown) => {
          filters.push((row) => row[name] === value);
          return query;
        },
        in: (name: string, values: unknown[]) => {
          filters.push((row) => values.includes(row[name]));
          return query;
        },
        is: (name: string, value: unknown) => {
          filters.push((row) => (value === null ? row[name] == null : row[name] === value));
          return query;
        },
        limit: (n: number) => {
          limitN = n;
          return query;
        },
        order: () => query,
        single: async () => run("single"),
        maybeSingle: async () => run("maybe"),
        then: (resolve: (value: unknown) => unknown) => resolve(run("list")),
      };
      return query;
    },
  });
  return {
    createSupabaseServerClient: async () => makeClient(),
    supabaseAdmin: makeClient(),
  };
});

// The order service talks to Postgres; these tests must never reach a database, so its writes are
// stubbed. (Its behaviour is tested in order-lines.test.ts and order-lines-db.test.ts.)
vi.mock("@/lib/orders/service", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/orders/service")>();
  return {
    ...real,
    readOrderLines: vi.fn(async () => []),
    lookupStaffReplay: vi.fn(async () => ({ state: "none" })),
    placeStaffOrder: vi.fn(async () => ({ ok: false, error: "stubbed: no database in this test" })),
    editStaffOrder: vi.fn(async () => ({ ok: false, error: "stubbed: no database in this test" })),
    setLineStatus: vi.fn(async () => ({ ok: false, error: "stubbed: no database in this test" })),
  };
});

import { createOrder, switchOrderTable, updateOrder } from "@/lib/actions/order/actions";
import {
  recordPayment,
  updatePayment,
  updatePaymentParticipant,
} from "@/lib/actions/payment/actions";
import { updateTaxSettings } from "@/lib/actions/settings/actions";
import { uploadMenuItemImage } from "@/lib/actions/menu/actions";
import * as orderActions from "@/lib/actions/order/actions";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";

const BIZ = "biz-1";

const order = (status: string, extra: Row = {}) => ({
  id: "o1",
  business_id: BIZ,
  table_id: "t1",
  payment_status: status,
  total: 100,
  subtotal: 100,
  gst_rate: 0,
  service_charge_rate: 0,
  items: [],
  ...extra,
});

beforeEach(() => {
  state.signedIn = true;
  state.role = "restaurant-owner";
  state.businessId = BIZ;
  state.dbCalls = 0;
  state.uploads = 0;
  state.nextId = 1;
  state.onInsert = null;
  state.tables = {
    restaurant_tables: [
      { id: "t1", business_id: BIZ, is_active: true, archived_at: null },
      { id: "t2", business_id: BIZ, is_active: true, archived_at: null },
    ],
    orders: [order("pending")],
    payments: [],
    business_information: [{ id: BIZ, gst_rate: 5, service_charge_rate: 10 }],
    menu_items: [],
    menu_item_sizes: [],
  };
});

// ---------------------------------------------------------------------------
// Who may call what
// ---------------------------------------------------------------------------

const payOnce = () =>
  recordPayment({
    order_id: "o1",
    payment_mode: "pay_all",
    split_strategy: "none",
    participants: [
      { phone_number: "17000000", bank_name: "Cash", amount: 100 },
    ],
  } as unknown as Parameters<typeof recordPayment>[0]);

const png = () =>
  ({ name: "dish.png", size: 10, type: "image/png" }) as unknown as File;

type Case = {
  name: string;
  allowed: string[];
  call: () => Promise<{ success: boolean; error?: string }>;
};

const OWNER = ["restaurant-owner"];
const OWNER_WAITER = ["restaurant-owner", "waiter"];

const cases: Case[] = [
  {
    name: "createOrder",
    allowed: OWNER_WAITER,
    call: () =>
      createOrder({ table_id: "t1", items: [] } as unknown as Parameters<typeof createOrder>[0]),
  },
  {
    name: "updateOrder",
    allowed: OWNER_WAITER,
    call: () => updateOrder("o1", { special_note: "no chilli" }),
  },
  { name: "switchOrderTable", allowed: OWNER_WAITER, call: () => switchOrderTable("o1", "t2") },
  { name: "recordPayment", allowed: OWNER, call: payOnce },
  {
    name: "updatePayment",
    allowed: OWNER,
    call: () => updatePayment("p1", { payment_mode: "pay_all" }),
  },
  {
    name: "updatePaymentParticipant",
    allowed: OWNER,
    call: () => updatePaymentParticipant("p1", "x", { phone_number: "1" }),
  },
  {
    name: "updateTaxSettings",
    allowed: OWNER,
    call: () => updateTaxSettings({ gst_rate: 5, service_charge_rate: 10 }),
  },
  { name: "uploadMenuItemImage", allowed: OWNER, call: () => uploadMenuItemImage(png()) },
];

const everyRole = ["restaurant-owner", "waiter", "kitchen", "bar", "super-admin", "made-up"];

describe.each(cases)("$name", ({ allowed, call }) => {
  const denied = everyRole.filter((role) => !allowed.includes(role));

  it.each(denied)("refuses the %s role and never touches the database", async (role) => {
    state.role = role;

    const result = await call();

    expect(result.success).toBe(false);
    expect(result.error).toBe(FORBIDDEN_MESSAGE);
    expect(state.dbCalls).toBe(0);
    expect(state.uploads).toBe(0);
  });

  it("refuses a caller whose role cannot be read", async () => {
    state.role = null;

    const result = await call();

    expect(result.success).toBe(false);
    expect(result.error).toBe(FORBIDDEN_MESSAGE);
    expect(state.dbCalls).toBe(0);
  });

  it("refuses a signed-out caller", async () => {
    state.signedIn = false;

    const result = await call();

    expect(result.success).toBe(false);
    expect(result.error).toBe("User not authenticated");
    expect(state.dbCalls).toBe(0);
  });

  it.each(allowed)("lets the %s role past the role check", async (role) => {
    state.role = role;

    const result = await call();

    // It may still fail for an ordinary reason (nothing to pay, nothing found), never for the role.
    expect(result.error).not.toBe(FORBIDDEN_MESSAGE);
    expect(result.error).not.toBe("User not authenticated");
  });
});

describe("a role with no business", () => {
  it("is refused with 'Business not found', not allowed through", async () => {
    state.businessId = null;

    const result = await createOrder({
      table_id: "t1",
      items: [],
    } as unknown as Parameters<typeof createOrder>[0]);

    expect(result).toEqual({ success: false, error: "Business not found" });
    expect(state.dbCalls).toBe(0);
  });
});

describe("the removed completePayment", () => {
  it("is gone: nothing can mark an order completed without recording a payment", () => {
    expect("completePayment" in orderActions).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Payments: only a pending order can be paid
// ---------------------------------------------------------------------------

describe("recordPayment and the state of the order", () => {
  it("pays a pending order once, then refuses the second try", async () => {
    const first = await payOnce();

    expect(first.success).toBe(true);
    expect(state.tables.orders[0].payment_status).toBe("completed");
    expect(state.tables.payments).toHaveLength(1);

    const second = await payOnce();

    expect(second.success).toBe(false);
    expect(second.error).toBe("Payment already completed");
    expect(state.tables.payments).toHaveLength(1);
  });

  it("refuses a written-off order and leaves it written off", async () => {
    state.tables.orders = [order("written_off")];

    const result = await payOnce();

    expect(result).toEqual({ success: false, error: "This order is not open for payment" });
    expect(state.tables.orders[0].payment_status).toBe("written_off");
    expect(state.tables.payments).toHaveLength(0);
  });

  it("refuses any other state it does not know", async () => {
    state.tables.orders = [order("something-new")];

    const result = await payOnce();

    expect(result.success).toBe(false);
    expect(result.error).toBe("This order is not open for payment");
    expect(state.tables.orders[0].payment_status).toBe("something-new");
    expect(state.tables.payments).toHaveLength(0);
  });

  it("does not overwrite an order that stopped being pending while the payment was saved", async () => {
    // The order is pending when read; just as the payment row is saved it becomes written off.
    state.onInsert = (table) => {
      if (table === "payments") state.tables.orders[0].payment_status = "written_off";
    };

    const result = await payOnce();

    expect(result).toEqual({ success: false, error: "This order is not open for payment" });
    expect(state.tables.orders[0].payment_status).toBe("written_off");
    // The payment row that was just saved is taken back, so no payment exists for a written-off tab.
    expect(state.tables.payments).toHaveLength(0);
  });

  it("does not mark an order paid when its lines changed while the payment was being recorded", async () => {
    // The order is pending when read; just as the payment row is saved another device changes its total.
    state.onInsert = (table) => {
      if (table === "payments") state.tables.orders[0].total = 150;
    };

    const result = await payOnce();

    expect(result).toEqual({
      success: false,
      error: "The order changed while the payment was being recorded. Please check the bill and try again.",
    });
    expect(state.tables.orders[0].payment_status).toBe("pending");
    expect(state.tables.payments).toHaveLength(0);
  });
});
