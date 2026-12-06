import { beforeEach, describe, expect, it, vi } from "vitest";

// getReceiptData is the security-critical part of the bill: only owners and
// waiters may read it, and only for their own business. The Supabase client is
// replaced by a small in-memory fake that applies .eq() filters like the real one,
// so a payment id from another business really is "not found".

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  businessId: null as string | null,
  tables: {} as Record<string, Row[]>,
  queries: [] as { table: string; filters: Record<string, unknown> }[],
}));

const group = vi.hoisted(() => ({ rows: null as unknown, calls: [] as unknown[][] }));

vi.mock("@/lib/billing/group-receipt", () => ({
  // The group's own rows come from a SQL read (tested against a real database); here it is a fixed answer.
  readGroupReceipt: vi.fn(async (...args: unknown[]) => {
    group.calls.push(args);
    return group.rows;
  }),
}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn() }));
vi.mock("@/lib/auth/business", () => ({
  getCurrentUserBusinessId: vi.fn(async () => state.businessId),
  // Who is signed in, with the role their profile row says (none when there is no row), as the real lookup resolves it.
  getCurrentUserContext: vi.fn(async () =>
    state.user
      ? {
          userId: state.user.id,
          role: ((state.tables.user_profiles ?? []).find((p) => p.id === state.user!.id)?.role as string | undefined) ?? null,
          businessId: state.businessId,
        }
      : null,
  ),
}));
vi.mock("@/lib/supabase/server", () => {
  const makeClient = () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }) },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const run = async () => {
        state.queries.push({ table, filters: { ...filters } });
        const row = (state.tables[table] ?? []).find((candidate) =>
          Object.entries(filters).every(([col, val]) => candidate[col] === val),
        );
        return row
          ? { data: row, error: null }
          : { data: null, error: { message: "no rows" } };
      };
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          return query;
        },
        single: run,
        maybeSingle: run,
      };
      return query;
    },
  });
  return {
    createSupabaseServerClient: async () => makeClient(),
    supabaseAdmin: makeClient(),
  };
});

import { getReceiptData } from "@/lib/actions/payment/actions";

const BUSINESS_A = "biz-a";
const BUSINESS_B = "biz-b";
const PAYMENT_ID = "11111111-1111-1111-1111-111111111111";

function seed(overrides: { orderSubtotal?: number; paidTotal?: number; items?: object[] } = {}) {
  state.tables = {
    user_profiles: [
      { id: "owner-1", role: "restaurant-owner", business_name: "The Mellow Mug", phone_number: "17858503" },
      { id: "waiter-1", role: "waiter" },
      { id: "radmin-1", role: "restaurant-admin" },
      { id: "bar-1", role: "bar" },
      { id: "kitchen-1", role: "kitchen" },
      { id: "admin-1", role: "super-admin" },
    ],
    business_information: [
      { id: BUSINESS_A, user_id: "owner-1", location: "Thimphu" },
      { id: BUSINESS_B, user_id: "owner-2", location: "Paro" },
    ],
    payments: [
      {
        id: PAYMENT_ID,
        order_id: "order-a",
        business_id: BUSINESS_A,
        created_at: "2026-10-21T12:32:20Z",
        payment_mode: "split_bill",
        split_strategy: "equal",
        total_amount: overrides.paidTotal ?? 57.5,
        participants_json: [
          { person_index: 2, bank_name: "BNB mBoB", journal_number: "J-2", phone_number: "17000002", amount: 28.75 },
          { person_index: 1, bank_name: "Cash", journal_number: "ignored", phone_number: "17000001", amount: 28.75 },
        ],
      },
    ],
    orders: [
      {
        id: "order-a",
        business_id: BUSINESS_A,
        table_id: "table-a",
        items: overrides.items ?? [{ line_id: "l1", item_name: "Black Tea", size_name: "Regular", quantity: 1, unit_price: 50, subtotal: 50 }],
        subtotal: overrides.orderSubtotal ?? 50,
        gst_rate: 5,
        service_charge_rate: 10,
      },
    ],
    restaurant_tables: [{ id: "table-a", business_id: BUSINESS_A, table_number: "2" }],
  };
}

function signIn(userId: string | null, businessId: string | null) {
  state.user = userId ? { id: userId } : null;
  state.businessId = businessId;
}

beforeEach(() => {
  state.queries = [];
  group.rows = null;
  group.calls = [];
  seed();
  signIn("owner-1", BUSINESS_A);
});

describe("getReceiptData: who may read a bill", () => {
  it("rejects a visitor who is not signed in", async () => {
    signIn(null, null);
    const result = await getReceiptData(PAYMENT_ID);
    expect(result).toEqual({ success: false, error: "User not authenticated" });
    expect(state.queries).toHaveLength(0);
  });

  it.each([
    ["kitchen", "kitchen-1"],
    ["bar", "bar-1"],
    ["super-admin", "admin-1"],
  ])("rejects the %s role before touching any payment data", async (_role, userId) => {
    signIn(userId, BUSINESS_A);
    const result = await getReceiptData(PAYMENT_ID);
    expect(result).toEqual({ success: false, error: "You do not have permission to do this" });
    expect(state.queries).toHaveLength(0); // refused before any payment data is read
  });

  it("rejects a user with no profile row", async () => {
    signIn("ghost", BUSINESS_A);
    const result = await getReceiptData(PAYMENT_ID);
    expect(result).toEqual({ success: false, error: "You do not have permission to do this" });
  });

  it("rejects an owner or waiter who has no business", async () => {
    signIn("waiter-1", null);
    const result = await getReceiptData(PAYMENT_ID);
    expect(result).toEqual({ success: false, error: "Business not found" });
    expect(state.queries).toHaveLength(0);
  });

  it("allows the owner, a restaurant admin and a waiter of the business", async () => {
    for (const userId of ["owner-1", "radmin-1", "waiter-1"]) {
      signIn(userId, BUSINESS_A);
      const result = await getReceiptData(PAYMENT_ID);
      expect(result.success).toBe(true);
    }
  });
});

describe("getReceiptData: other businesses' data", () => {
  it("does not find a payment that belongs to another business", async () => {
    signIn("owner-1", BUSINESS_B);
    const result = await getReceiptData(PAYMENT_ID);
    expect(result).toEqual({ success: false, error: "Payment not found" });
    expect(result.receipt).toBeUndefined();
  });

  it("scopes the payment, order and table lookups by the verified business id", async () => {
    await getReceiptData(PAYMENT_ID);
    for (const table of ["payments", "orders", "restaurant_tables"]) {
      const query = state.queries.find((q) => q.table === table);
      expect(query?.filters.business_id).toBe(BUSINESS_A);
    }
  });

  it("does not find an unknown payment id", async () => {
    const result = await getReceiptData("22222222-2222-2222-2222-222222222222");
    expect(result).toEqual({ success: false, error: "Payment not found" });
  });

  it("refuses a payment whose order belongs to a different business", async () => {
    state.tables.orders[0].business_id = BUSINESS_B;
    const result = await getReceiptData(PAYMENT_ID);
    expect(result).toEqual({
      success: false,
      error: "Order not found for this payment",
    });
  });

  it("refuses a payment whose table belongs to a different business", async () => {
    state.tables.restaurant_tables[0].business_id = BUSINESS_B;
    const result = await getReceiptData(PAYMENT_ID);
    expect(result).toEqual({
      success: false,
      error: "Table not found for this payment",
    });
  });
});

describe("getReceiptData: what is on the bill", () => {
  it("builds the receipt from the payment, order and restaurant", async () => {
    const { receipt } = await getReceiptData(PAYMENT_ID);
    expect(receipt).toMatchObject({
      payment_id: PAYMENT_ID,
      order_id: "order-a",
      table_number: "2",
      payment_mode: "split_bill",
      split_strategy: "equal",
      subtotal: 50,
      gst_amount: 2.5,
      service_charge_amount: 5,
      adjustment: 0,
      total: 57.5,
      restaurant: {
        business_name: "The Mellow Mug",
        location: "Thimphu",
        phone_number: "17858503",
      },
    });
    expect(receipt?.items).toHaveLength(1);
  });

  it("carries the restaurant's GST No when it has one, and null when it has none", async () => {
    expect((await getReceiptData(PAYMENT_ID)).receipt?.restaurant.gst_number).toBeNull();
    state.tables.business_information[0].gst_number = "GST-12345/A";
    expect((await getReceiptData(PAYMENT_ID)).receipt?.restaurant.gst_number).toBe("GST-12345/A");
  });

  it("lists payers in order, with no cash journal number and no payer phone numbers", async () => {
    const { receipt } = await getReceiptData(PAYMENT_ID);
    expect(receipt?.paid_by).toEqual([
      { person_index: 1, bank_name: "Cash", journal_number: null, amount: 28.75 },
      { person_index: 2, bank_name: "BNB mBoB", journal_number: "J-2", amount: 28.75 },
    ]);
    const printed = JSON.stringify(receipt);
    expect(printed).not.toContain("17000001");
    expect(printed).not.toContain("17000002");
  });

  it("only selects the restaurant header from the verified business", async () => {
    await getReceiptData(PAYMENT_ID);
    const header = state.queries.find((q) => q.table === "business_information");
    expect(header?.filters).toEqual({ id: BUSINESS_A });
  });

  it("prints the same dish once with its count and leaves every total as it was", async () => {
    const tea = (line_id: string) => ({ line_id, item_name: "Black Tea", size_name: "Regular", quantity: 1, unit_price: 50, subtotal: 50 });
    seed({ items: [tea("l1"), tea("l2")], orderSubtotal: 100, paidTotal: 115 });
    const { receipt } = await getReceiptData(PAYMENT_ID);
    expect(receipt?.items).toEqual([{ line_id: "l1", item_name: "Black Tea", size_name: "Regular", quantity: 2, unit_price: 50, subtotal: 100 }]);
    expect(receipt?.subtotal).toBe(100);
    expect(receipt?.total).toBe(115);
    expect(receipt?.adjustment).toBe(0);
  });

  it("uses the amount that was paid and shows an adjustment if the order changed", async () => {
    // Order edited after payment: lines say 60 + 3 + 6 = 69, but 57.50 was paid.
    seed({ orderSubtotal: 60, paidTotal: 57.5 });
    const { receipt } = await getReceiptData(PAYMENT_ID);
    expect(receipt?.total).toBe(57.5);
    expect(receipt?.adjustment).toBe(-11.5);
  });
});

describe("getReceiptData: a payment with a snapshot (billing 2/5)", () => {
  it("shows the saved discount and charges, and no adjustment", async () => {
    seed({ orderSubtotal: 1000, paidTotal: 1035 });
    Object.assign(state.tables.payments[0], {
      calc_policy_version: 1,
      subtotal_before_discount: 1000,
      discount_amount: 100,
      gst_amount: 45,
      service_charge_amount: 90,
      net_due: 1035,
      discount_reason: "Regular guest",
    });

    const { receipt } = await getReceiptData(PAYMENT_ID);

    expect(receipt).toMatchObject({
      subtotal: 1000,
      discount_amount: 100,
      discount_reason: "Regular guest",
      gst_rate: 5,
      gst_amount: 45, // not 50: GST was on the discounted subtotal
      service_charge_amount: 90,
      adjustment: 0, // the discount is its own line, never an "adjustment"
      total: 1035,
    });
    expect(receipt?.group).toBeUndefined();
  });

  it("keeps today's calculation for a payment without one", async () => {
    const { receipt } = await getReceiptData(PAYMENT_ID);
    expect(receipt).toMatchObject({ subtotal: 50, discount_amount: 0, gst_amount: 2.5, total: 57.5, adjustment: 0 });
    expect(receipt?.discount_reason).toBeNull();
  });
});

describe("getReceiptData: a payment that was one of several tables paid together", () => {
  const snapshotTable = (n: string, sub: number, discount: number, gst: number, sc: number, net: number) => ({
    payment_id: `pay-${n}`,
    order_id: `order-${n}`,
    table_number: n,
    items: [{ line_id: `l${n}`, item_name: `Dish ${n}`, size_name: "Regular", quantity: 1, unit_price: sub, subtotal: sub }],
    order_subtotal: sub,
    gst_rate: 5,
    service_charge_rate: 10,
    total_amount: net,
    calc_policy_version: 1,
    subtotal_before_discount: sub,
    discount_amount: discount,
    gst_amount: gst,
    service_charge_amount: sc,
    net_due: net,
  });

  beforeEach(() => {
    state.tables.payments[0].payment_group_id = "group-1";
    group.rows = {
      group: {
        id: "group-1",
        created_at: "2026-10-21T12:40:00Z",
        total_amount: 310.5,
        discount_reason: "Staff meal",
        participants_json: [{ person_index: 1, bank_name: "BNB mBoB", journal_number: "J-9", phone_number: "17999999", amount: 310.5 }],
      },
      // 200 and 100, 10% off the 300 = 30 split 20 / 10; GST 5% and service charge 10% on what is left:
      // 180 + 9 + 18 = 207 and 90 + 4.5 + 9 = 103.5, so 310.5 in all.
      tables: [snapshotTable("1", 200, 20, 9, 18, 207), snapshotTable("2", 100, 10, 4.5, 9, 103.5)],
    };
  });

  it("is the whole payment's receipt: every table, one total, one payer", async () => {
    const { receipt } = await getReceiptData(PAYMENT_ID);

    expect(receipt?.group?.id).toBe("group-1");
    expect(receipt?.group?.tables.map((t) => [t.table_number, t.subtotal, t.discount_amount, t.total])).toEqual([
      ["1", 200, 20, 207],
      ["2", 100, 10, 103.5],
    ]);
    expect(receipt).toMatchObject({
      table_number: "1, 2",
      paid_at: "2026-10-21T12:40:00Z",
      payment_mode: "pay_all",
      subtotal: 300,
      discount_amount: 30,
      discount_reason: "Staff meal",
      gst_amount: 13.5,
      service_charge_amount: 27,
      total: 310.5,
      adjustment: 0,
    });
    // one payer, from the group, with no phone number printed
    expect(receipt?.paid_by).toEqual([{ person_index: 1, bank_name: "BNB mBoB", journal_number: "J-9", amount: 310.5 }]);
    expect(JSON.stringify(receipt)).not.toContain("17999999");
  });

  it("reads the group for the verified business only", async () => {
    await getReceiptData(PAYMENT_ID);
    expect(group.calls).toEqual([[BUSINESS_A, "group-1"]]);
  });

  it("is not found when the group cannot be read (another business's group, or none)", async () => {
    group.rows = null;
    expect(await getReceiptData(PAYMENT_ID)).toEqual({ success: false, error: "Payment not found" });
  });

  it("is not found for another business's payment, and never reads a group for it", async () => {
    signIn("owner-1", BUSINESS_B);
    expect(await getReceiptData(PAYMENT_ID)).toEqual({ success: false, error: "Payment not found" });
    expect(group.calls).toHaveLength(0);
  });

  it("falls back to the order's own calculation for a table whose payment has no snapshot", async () => {
    const rows = group.rows as { tables: Array<Record<string, unknown>> };
    rows.tables[1] = { ...rows.tables[1], calc_policy_version: null, subtotal_before_discount: null, discount_amount: null, gst_amount: null, service_charge_amount: null, net_due: null, total_amount: 115 };
    const { receipt } = await getReceiptData(PAYMENT_ID);
    expect(receipt?.group?.tables[1]).toMatchObject({ subtotal: 100, discount_amount: 0, gst_amount: 5, service_charge_amount: 10, total: 115 });
  });
});
