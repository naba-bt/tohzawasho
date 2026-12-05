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

// Payment is one database transaction (lib/orders/payment.ts, tested in payment-db.test.ts); here it is stubbed so
// these tests never reach a database.
vi.mock("@/lib/orders/payment", () => ({
  recordOrderPayment: vi.fn(async () => ({ ok: false, error: "stubbed: no database in this test" })),
}));

// Combined billing (#158) is one database transaction too (tested in combined-payment-db.test.ts): stubbed here.
vi.mock("@/lib/orders/combined-payment", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/orders/combined-payment")>();
  return {
    ...real,
    listCombineOptions: vi.fn(async () => []),
    hasCombineCandidate: vi.fn(async () => false),
    readCombinedReview: vi.fn(async () => null),
    recordCombinedPayment: vi.fn(async () => ({ ok: false, error: "stubbed: no database in this test" })),
    updateGroupPayer: vi.fn(async () => ({ ok: false, error: "stubbed: no database in this test" })),
  };
});

import { createOrder, switchOrderTable, updateOrder } from "@/lib/actions/order/actions";
import {
  canCombineTables,
  getCombineOptions,
  getCombinedReview,
  recordCombined,
  recordPayment,
  updateCombinedPayer,
  updatePayment,
  updatePaymentParticipant,
} from "@/lib/actions/payment/actions";
import { updateTaxSettings } from "@/lib/actions/settings/actions";
import { uploadMenuItemImage } from "@/lib/actions/menu/actions";
import * as orderActions from "@/lib/actions/order/actions";
import { recordOrderPayment } from "@/lib/orders/payment";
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
  { name: "canCombineTables", allowed: OWNER, call: () => canCombineTables("o1") },
  { name: "getCombineOptions", allowed: OWNER, call: () => getCombineOptions("o1") },
  { name: "getCombinedReview", allowed: OWNER, call: () => getCombinedReview(["o1", "o2"]) },
  {
    name: "recordCombined",
    allowed: OWNER,
    call: () =>
      recordCombined({
        order_ids: ["o1", "o2"],
        participants: [{ phone_number: "17000000", bank_name: "Cash", amount: 100 }],
      } as unknown as Parameters<typeof recordCombined>[0]),
  },
  { name: "updateCombinedPayer", allowed: OWNER, call: () => updateCombinedPayer("g1", { phone_number: "1" }) },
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
// Payments: the checks on the order itself (open, served, the amount) are made inside the database transaction
// (payment-db.test.ts); the action only checks what it can see in the request, and hands the rest over.
// ---------------------------------------------------------------------------

describe("recordPayment", () => {
  beforeEach(() => vi.mocked(recordOrderPayment).mockClear());

  it("refuses a request that is not a payment before it reaches the order", async () => {
    const empty = await recordPayment({ order_id: "o1", payment_mode: "pay_all", split_strategy: "none", participants: [] } as unknown as Parameters<typeof recordPayment>[0]);
    expect(empty).toEqual({ success: false, error: "At least one participant is required" });
    const noJournal = await recordPayment({
      order_id: "o1", payment_mode: "pay_all", split_strategy: "none",
      participants: [{ phone_number: "17000000", bank_name: "mBOB", amount: 100 }],
    } as unknown as Parameters<typeof recordPayment>[0]);
    expect(noJournal).toEqual({ success: false, error: "Journal number is required for non-cash payment methods" });
    expect(recordOrderPayment).not.toHaveBeenCalled();
  });

  it("hands the cleaned payment to the transaction and passes its answer back", async () => {
    vi.mocked(recordOrderPayment).mockResolvedValueOnce({ ok: true, alreadyRecorded: false, payment: { id: "pay-1" } as never });
    const result = await payOnce();
    expect(result).toEqual({ success: true, payment: { id: "pay-1" } });
    expect(recordOrderPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: BIZ,
        orderId: "o1",
        paymentMode: "pay_all",
        header: { phone_number: "17000000", journal_number: null, bank_name: "Cash" },
        participants: [expect.objectContaining({ phone_number: "17000000", bank_name: "Cash", amount: 100 })],
      }),
    );
  });

  it("says why the transaction refused, in its own words", async () => {
    vi.mocked(recordOrderPayment).mockResolvedValueOnce({ ok: false, code: "unserved", error: "2 items not served yet. Serve them first, then take the payment." });
    expect(await payOnce()).toEqual({ success: false, code: "unserved", error: "2 items not served yet. Serve them first, then take the payment." });
  });
});
