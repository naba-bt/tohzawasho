import { beforeEach, describe, expect, it, vi } from "vitest";

// Who may use the table, settings, waiter-call and QR-card actions. Each action asks for its own permission, so this lists every
// role against every action and checks the answer matches the permission map: the owner and the restaurant admin
// run the setup, a waiter, kitchen or bar login does not, the bill's inputs (tax rates, payment QR) can be READ by
// every restaurant role but only CHANGED by the owner, and platform roles never reach a restaurant's data.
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
vi.mock("@/lib/menu/availability", () => ({ invalidateAvailability: vi.fn() }));

const reach = () => {
  state.reached += 1;
  throw new Error("reached the database");
};
vi.mock("@/lib/db", () => ({
  pool: { query: async () => reach() },
  withTransaction: async () => reach(),
  query: async () => reach(),
  queryOne: async () => reach(),
}));
vi.mock("@/lib/supabase/server", () => {
  const chain: unknown = new Proxy(() => {}, { get: () => chain, apply: () => reach() });
  return { createSupabaseServerClient: async () => ({ from: () => reach(), auth: chain }), supabaseAdmin: { from: () => reach(), auth: chain } };
});

import * as tables from "@/lib/actions/table/actions";
import * as settings from "@/lib/actions/settings/actions";
import * as qr from "@/lib/actions/qr-card/actions";
import * as orders from "@/lib/actions/order/actions";
import * as calls from "@/lib/actions/waiter-call/actions";
import { can, ROLES, type Permission } from "@/lib/auth/permissions";

const ID = "44444444-4444-4444-8444-444444444444";
const asRole = (role: string | null) => {
  state.context = role ? { userId: "u1", role, businessId: ["super-admin", "platform-admin"].includes(role) ? null : "biz-1" } : null;
};

const actions: Array<{ name: string; permission: Permission; call: () => Promise<{ success: boolean; error?: string }> }> = [
  { name: "getTables", permission: "table:manage", call: () => tables.getTables() },
  { name: "createTable", permission: "table:manage", call: () => tables.createTable({ table_number: "9" } as never) },
  { name: "updateTable", permission: "table:manage", call: () => tables.updateTable(ID, { table_number: "9" } as never) },
  { name: "deleteTable", permission: "table:manage", call: () => tables.deleteTable(ID) },
  { name: "replaceTableQR", permission: "table:manage", call: () => tables.replaceTableQR(ID) },
  { name: "generateTableQRCode", permission: "table:manage", call: () => tables.generateTableQRCode(ID) },
  { name: "generateTableQRCodeWithTemplate", permission: "table:manage", call: () => tables.generateTableQRCodeWithTemplate(ID) },
  { name: "getMenuPreviewData", permission: "menu:view", call: () => tables.getMenuPreviewData() },
  { name: "getTablesWithOrderStatus", permission: "order:view", call: () => orders.getTablesWithOrderStatus() },
  { name: "getTaxSettings", permission: "order:view", call: () => settings.getTaxSettings() },
  { name: "getPaymentQr", permission: "order:view", call: () => settings.getPaymentQr() },
  { name: "updateTaxSettings", permission: "finance-settings:manage", call: () => settings.updateTaxSettings({ gst_rate: 5, service_charge_rate: 10 }) },
  { name: "updatePaymentQr", permission: "finance-settings:manage", call: () => settings.updatePaymentQr(null) },
  { name: "getStationSettings", permission: "settings:manage", call: () => settings.getStationSettings() },
  { name: "updateStationSettings", permission: "settings:manage", call: () => settings.updateStationSettings({ separate_bar: false, bar_category_ids: [] }) },
  { name: "getCustomerOrdering", permission: "settings:manage", call: () => settings.getCustomerOrdering() },
  { name: "setOrderingPaused", permission: "settings:manage", call: () => settings.setOrderingPaused(true) },
  { name: "answerWaiterCall", permission: "waiter-call:answer", call: () => calls.answerWaiterCall({ callId: ID, answer: "done" }) },
  { name: "getWaiterCallSetting", permission: "waiter-call:configure", call: () => calls.getWaiterCallSetting() },
  { name: "setWaiterCallEnabled", permission: "waiter-call:configure", call: () => calls.setWaiterCallEnabled(true) },
  { name: "getQrCardEditorData", permission: "qr-card:edit", call: () => qr.getQrCardEditorData() },
  { name: "saveQrCardStyle", permission: "qr-card:edit", call: () => qr.saveQrCardStyle({}) },
];

beforeEach(() => {
  state.context = null;
  state.reached = 0;
});

describe.each(actions)("$name ($permission)", ({ permission, call }) => {
  it("refuses nobody signed in, without touching the data", async () => {
    asRole(null);
    expect(await call()).toMatchObject({ success: false, error: "User not authenticated" });
    expect(state.reached).toBe(0);
  });

  it.each(ROLES.filter((r) => !can(r, permission)))("refuses %s, without touching the data", async (role) => {
    asRole(role);
    expect(await call()).toMatchObject({ success: false, error: "You do not have permission to do this" });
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
      expect(await call()).toMatchObject({ success: false, error: "You do not have permission to do this" });
    }
    expect(state.reached).toBe(0);
  });

  it("refuses a restaurant role that has no restaurant", async () => {
    state.context = { userId: "u1", role: ROLES.find((r) => can(r, permission) && !["super-admin", "platform-admin"].includes(r)) ?? "restaurant-owner", businessId: null };
    expect(await call()).toMatchObject({ success: false, error: "Business not found" });
    expect(state.reached).toBe(0);
  });
});

describe("the money settings", () => {
  it("can be read by every restaurant role and changed by the owner alone", () => {
    const business = ROLES.filter((r) => !["super-admin", "platform-admin"].includes(r));
    expect(business.filter((r) => can(r, "order:view"))).toEqual(business);
    expect(ROLES.filter((r) => can(r, "finance-settings:manage"))).toEqual(["restaurant-owner"]);
  });

  it("are not changeable by the restaurant admin, whatever else the admin can set", () => {
    expect(can("restaurant-admin", "settings:manage")).toBe(true);
    expect(can("restaurant-admin", "finance-settings:manage")).toBe(false);
  });
});
