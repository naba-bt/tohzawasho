import { beforeEach, describe, expect, it, vi } from "vitest";

// Who may use the order, table-session and payment actions, role by role, against the permission map: the owner and
// the restaurant admin run the floor, take payment and answer customers; a waiter takes orders and reads bills;
// kitchen and bar change line statuses and read the order page; platform roles never reach a restaurant's data.
// The data behind the guard fails loudly: an action that gets past the guard reaches it, a refused one never does.

const state = vi.hoisted(() => ({
  context: null as null | { userId: string; role: string | null; businessId: string | null },
  reached: 0,
}));

vi.mock("@/lib/auth/business", () => ({
  getCurrentUserContext: async () => state.context,
  getOwnedBusinessId: async () => {
    throw new Error("a converted action must not use the owner-only lookup");
  },
  getCurrentUserBusinessId: async () => {
    throw new Error("a converted action must not use the any-staff lookup");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: () => unknown) => fn }));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn(), subscribe: vi.fn(), broadcast: vi.fn() }));
vi.mock("@/lib/menu/availability", () => ({ invalidateAvailability: vi.fn(), checkItemsOrderable: async () => ({ ok: true }) }));

const reach = () => {
  state.reached += 1;
  throw new Error("reached the database");
};
vi.mock("@/lib/db", () => ({
  pool: { query: async () => reach(), connect: async () => reach() },
  withTransaction: async () => reach(),
  query: async () => reach(),
  queryOne: async () => reach(),
}));
vi.mock("@/lib/supabase/server", () => {
  const chain: unknown = new Proxy(() => {}, { get: () => chain, apply: () => reach() });
  return { createSupabaseServerClient: async () => ({ from: () => reach(), auth: chain }), supabaseAdmin: { from: () => reach(), auth: chain } };
});

import * as sessions from "@/lib/actions/session/actions";
import * as orders from "@/lib/actions/order/actions";
import * as payments from "@/lib/actions/payment/actions";
import * as station from "@/lib/actions/station/actions";
import * as push from "@/lib/actions/push/actions";
import { GET as readAttentionRoute } from "@/app/api/staff/attention/route";
import { can, ROLES, type Permission } from "@/lib/auth/permissions";

const ID = "44444444-4444-4444-8444-444444444444";
const ID2 = "55555555-5555-4555-8555-555555555555";
const asRole = (role: string | null) => {
  state.context = role ? { userId: "u1", role, businessId: ["super-admin", "platform-admin"].includes(role) ? null : "biz-1" } : null;
};

type Call = () => Promise<{ success: boolean; error?: string } | string | null>;
const actions: Array<{ name: string; permission: Permission; call: Call }> = [
  // customer requests and tables
  { name: "getSessionBoard", permission: "session:answer", call: () => sessions.getSessionBoard() },
  { name: "answerFirstOrder", permission: "session:answer", call: () => sessions.answerFirstOrder({ requestId: ID, decision: "decline" } as never) },
  { name: "answerLargeOrder", permission: "session:answer", call: () => sessions.answerLargeOrder({ requestId: ID, decision: "decline" } as never) },
  { name: "answerResume", permission: "session:answer", call: () => sessions.answerResume({ requestId: ID, decision: "decline" } as never) },
  { name: "answerJoin", permission: "session:answer", call: () => sessions.answerJoin({ requestId: ID, decision: "decline" } as never) },
  { name: "removeGuest", permission: "session:write-off", call: () => sessions.removeGuest({ sessionId: ID, guestNumber: 1 }) },
  { name: "closeTable", permission: "session:write-off", call: () => sessions.closeTable({ tableId: ID } as never) },
  { name: "unblockPhones", permission: "session:write-off", call: () => sessions.unblockPhones({ tableId: ID }) },
  { name: "cancelOrder", permission: "session:write-off", call: () => sessions.cancelOrder({ sessionId: ID, expectedOrderId: null } as never) },
  { name: "nobodyAtThisTable", permission: "session:write-off", call: () => sessions.nobodyAtThisTable({ tableId: ID }) },
  { name: "writeOffUnpaidTab", permission: "session:write-off", call: () => sessions.writeOffUnpaidTab({ orderId: ID, note: "walked out", expectedTotal: 10 }) },
  // orders
  { name: "searchMenuItems", permission: "order:view", call: () => orders.searchMenuItems("tea") },
  { name: "getOrder", permission: "order:view", call: () => orders.getOrder(ID) },
  { name: "createOrder", permission: "order:create", call: () => orders.createOrder({ table_id: ID, items: [{ menu_item_id: ID, size_id: ID, quantity: 1 }] } as never) },
  { name: "updateOrder", permission: "order:edit", call: () => orders.updateOrder(ID, { items: [] } as never) },
  { name: "switchOrderTable", permission: "order:edit", call: () => orders.switchOrderTable(ID, ID) },
  { name: "updateItemStatus", permission: "order:item-status", call: () => orders.updateItemStatus({ order_id: ID, menu_item_id: ID, size_id: ID, status: "served" } as never) },
  // payment and bills
  { name: "recordPayment", permission: "payment:record", call: () => payments.recordPayment({ order_id: ID, request_id: ID, quote_fingerprint: "fingerprint", payment_mode: "pay_all", split_strategy: "none", participants: [{ participant_id: "p1", person_index: 1, bank_name: "Cash", amount: 10 }] } as never) },
  { name: "getCheckoutQuote", permission: "payment:record", call: () => payments.getCheckoutQuote(ID) },
  { name: "lookupCheckout", permission: "payment:record", call: () => payments.lookupCheckout(ID) },
  { name: "abandonCheckout", permission: "payment:record", call: () => payments.abandonCheckout(ID) },
  { name: "updatePayment", permission: "payment:correct", call: () => payments.updatePayment(ID, {}) },
  { name: "updatePaymentParticipant", permission: "payment:correct", call: () => payments.updatePaymentParticipant(ID, "p1", {}) },
  { name: "updateCombinedPayer", permission: "payment:correct", call: () => payments.updateCombinedPayer(ID, { phone_number: "1" }) },
  { name: "canCombineTables", permission: "payment:combine", call: () => payments.canCombineTables(ID) },
  { name: "getCombineOptions", permission: "payment:combine", call: () => payments.getCombineOptions(ID) },
  { name: "getCombinedReview", permission: "payment:combine", call: () => payments.getCombinedReview([ID, ID2]) },
  { name: "recordCombined", permission: "payment:combine", call: () => payments.recordCombined({ order_ids: [ID, ID2], request_id: ID, quote_fingerprint: "fingerprint", participants: [{ phone_number: "17000000", bank_name: "Cash", amount: 1 }] } as never) },
  { name: "getPaymentHistory", permission: "payment:history", call: () => payments.getPaymentHistory({}) },
  { name: "getReceiptData", permission: "receipt:view", call: () => payments.getReceiptData(ID) },
  // the station screens and serving
  { name: "getStationQueue", permission: "station:view", call: () => station.getStationQueue("kitchen") },
  { name: "advanceLines", permission: "station:advance", call: () => station.advanceLines({ moves: [{ orderId: ID, lineIds: [ID] }], to: "preparing", station: "kitchen" }) },
  { name: "undoLines", permission: "station:advance", call: () => station.undoLines({ moves: [{ orderId: ID, lineIds: [ID] }], undo_of: "preparing", station: "kitchen" }) },
  { name: "serveTable", permission: "order:serve", call: () => station.serveTable({ order_id: ID }) },
  { name: "undoServe", permission: "order:serve", call: () => station.undoServe({ order_id: ID, line_ids: [ID] }) },
  // notifications
  { name: "isPushSubscribed", permission: "push:receive", call: () => push.isPushSubscribed("https://example.test/endpoint").catch(() => null) }, // it has no catch of its own
];

const errorOf = (r: Awaited<ReturnType<Call>>) => (r && typeof r === "object" ? r.error : undefined);

beforeEach(() => {
  vi.stubEnv("COMBINED_BILLING_ENABLED", "true"); // with the switch off the combined actions answer before they reach the data
  state.context = null;
  state.reached = 0;
});

describe.each(actions)("$name ($permission)", ({ permission, call }) => {
  it("refuses nobody signed in, without touching the data", async () => {
    asRole(null);
    const result = await call();
    expect(errorOf(result)).toBe("User not authenticated");
    expect(state.reached).toBe(0);
  });

  it.each(ROLES.filter((r) => !can(r, permission)))("refuses %s, without touching the data", async (role) => {
    asRole(role);
    expect(errorOf(await call())).toBe("You do not have permission to do this");
    expect(state.reached).toBe(0);
  });

  it.each(ROLES.filter((r) => can(r, permission)))("lets %s through the guard", async (role) => {
    asRole(role);
    await call();
    expect(state.reached).toBeGreaterThan(0);
  });

  it("refuses a role it does not know or could not read", async () => {
    for (const role of ["owner", "admin", "", null]) {
      state.context = { userId: "u1", role, businessId: "biz-1" };
      expect(errorOf(await call())).toBe("You do not have permission to do this");
    }
    expect(state.reached).toBe(0);
  });
});

describe("getBusinessIdForClient (order:view)", () => {
  it("gives the restaurant id to every restaurant role and nothing to anyone else", async () => {
    for (const role of ROLES) {
      asRole(role);
      expect(await orders.getBusinessIdForClient()).toBe(can(role, "order:view") ? "biz-1" : null);
    }
    asRole(null);
    expect(await orders.getBusinessIdForClient()).toBeNull();
    state.context = { userId: "u1", role: "owner", businessId: "biz-1" };
    expect(await orders.getBusinessIdForClient()).toBeNull();
  });
});

describe("the split between taking an order and taking payment", () => {
  it("a waiter takes orders and reads bills but does not take payment, answer customers or see the history", () => {
    expect(["order:create", "order:edit", "receipt:view"].every((p) => can("waiter", p as Permission))).toBe(true);
    expect(["payment:record", "payment:history", "session:answer", "session:write-off"].some((p) => can("waiter", p as Permission))).toBe(false);
  });

  it("kitchen and bar change item statuses and see orders but take no orders and read no bills", () => {
    for (const role of ["kitchen", "bar"]) {
      expect(can(role, "order:item-status")).toBe(true);
      expect(can(role, "order:view")).toBe(true);
      expect(["order:create", "order:edit", "receipt:view", "payment:record"].some((p) => can(role, p as Permission))).toBe(false);
    }
  });
});

describe("getPushConfig (push:receive)", () => {
  it("answers every restaurant role and refuses everyone else", async () => {
    for (const role of ROLES) {
      asRole(role);
      expect((await push.getPushConfig()).success).toBe(can(role, "push:receive"));
    }
    asRole(null);
    expect((await push.getPushConfig()).success).toBe(false);
  });
});

describe("the staff attention feed (order:view)", () => {
  it("refuses nobody signed in and every role without the permission with 403", async () => {
    for (const role of [null, ...ROLES.filter((r) => !can(r, "order:view"))]) {
      asRole(role);
      expect((await readAttentionRoute()).status).toBe(403);
    }
    expect(state.reached).toBe(0);
  });

  it("reads the restaurant's feed for the owner, a restaurant admin and a waiter", async () => {
    for (const role of ["restaurant-owner", "restaurant-admin", "waiter"]) {
      state.reached = 0;
      asRole(role);
      await readAttentionRoute();
      expect(state.reached, role).toBeGreaterThan(0);
    }
  });

  it("gives kitchen and bar an empty feed without reading anything", async () => {
    for (const role of ["kitchen", "bar"]) {
      asRole(role);
      const response = await readAttentionRoute();
      expect(response.status).toBe(200);
      expect((await response.json()).items).toEqual([]);
    }
    expect(state.reached).toBe(0);
  });
});
