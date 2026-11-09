import { beforeEach, describe, expect, it, vi } from "vitest";

// updateItemStatus is where the kitchen/waiter/owner rules for an order line are
// enforced. These tests pin those rules, including that a role that cannot be read
// gets no permissions (it used to be treated as the owner).

type Item = {
  line_id: string;
  menu_item_id: string;
  size_id: string;
  status: string;
};

const state = vi.hoisted(() => ({
  role: null as string | null,
  paymentStatus: "pending",
  items: [] as Item[],
  updates: [] as unknown[],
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
    role: state.role,
    businessId: "biz-1",
  })),
}));
vi.mock("@/lib/supabase/server", () => {
  const makeClient = () => ({
    from() {
      let payload: Record<string, unknown> | null = null;
      const query = {
        select: () => query,
        eq: () => query,
        update: (values: Record<string, unknown>) => {
          payload = values;
          state.updates.push(values);
          return query;
        },
        single: async () =>
          payload
            ? { data: { id: "o1", ...payload }, error: null }
            : {
                data: {
                  id: "o1",
                  business_id: "biz-1",
                  payment_status: state.paymentStatus,
                  items: state.items.map((item) => ({ ...item })),
                },
                error: null,
              },
      };
      return query;
    },
  });
  return {
    createSupabaseServerClient: async () => makeClient(),
    supabaseAdmin: makeClient(),
  };
});

import { updateItemStatus } from "@/lib/actions/order/actions";

const run = (status: "preparing" | "ready" | "served") =>
  updateItemStatus({
    order_id: "o1",
    line_id: "l1",
    menu_item_id: "m1",
    size_id: "s1",
    status,
  });

beforeEach(() => {
  state.role = "restaurant-owner";
  state.paymentStatus = "pending";
  state.items = [{ line_id: "l1", menu_item_id: "m1", size_id: "s1", status: "pending" }];
  state.updates = [];
});

describe("updateItemStatus roles", () => {
  it("refuses when the role cannot be read, and changes nothing", async () => {
    state.role = null;
    expect(await run("preparing")).toEqual({
      success: false,
      error: "Unable to resolve user role",
    });
    expect(state.updates).toHaveLength(0);
  });

  it("refuses a role this flow does not know", async () => {
    state.role = "super-admin";
    expect((await run("served")).success).toBe(false);
    expect(state.updates).toHaveLength(0);
  });

  it("lets the owner set any status", async () => {
    expect((await run("served")).success).toBe(true);
    expect(state.updates).toHaveLength(1);
  });

  it("lets the kitchen set preparing and ready but not served", async () => {
    state.role = "kitchen";
    expect((await run("preparing")).success).toBe(true);
    expect((await run("ready")).success).toBe(true);
    expect(await run("served")).toEqual({
      success: false,
      error: "Kitchen staff can only set items to preparing or ready",
    });
  });

  it("lets a waiter serve only an item the kitchen marked ready", async () => {
    state.role = "waiter";
    expect(await run("served")).toEqual({
      success: false,
      error: "Item must be marked ready by the kitchen before serving",
    });
    expect(await run("preparing")).toEqual({
      success: false,
      error: "Waiters can only mark items as served",
    });

    state.items[0].status = "ready";
    expect((await run("served")).success).toBe(true);
  });

  it("does not change items on a paid order", async () => {
    state.paymentStatus = "completed";
    expect(await run("preparing")).toEqual({
      success: false,
      error: "Cannot update item status on a completed order",
    });
    expect(state.updates).toHaveLength(0);
  });
});
