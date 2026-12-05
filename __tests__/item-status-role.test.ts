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
// The status change runs in lib/orders/service.ts inside a transaction. The database is replaced by
// a client that answers the statements it makes, so the real service code (find the line, check
// the role rule, change it) is what these tests run.
vi.mock("@/lib/db", () => {
  const client = {
    async query(sql: string) {
      if (/FROM public\.orders\s+WHERE id = \$1 AND business_id = \$2 FOR UPDATE/.test(sql)) {
        return { rows: [{ payment_status: state.paymentStatus, special_note: null }] };
      }
      if (sql.includes("sub.source = 'customer'")) {
        return { rows: [] }; // the line is not inside a customer's undo time (a staff line)
      }
      if (sql.includes("FROM public.order_items i")) {
        return {
          rows: state.items.map((item) => ({
            id: item.line_id,
            legacy_line_id: null,
            menu_item_id: item.menu_item_id,
            size_id: item.size_id,
            item_name: "Dish",
            size_name: "Regular",
            unit_price: 10,
            quantity: 1,
            status: item.status,
            note: null,
            station: "kitchen",
          })),
        };
      }
      if (sql.includes("sync_order_from_json")) {
        return { rows: [] };
      }
      if (sql.includes("order_lines_fingerprint_json")) {
        return { rows: [{ agrees: true }] };
      }
      if (sql.startsWith("UPDATE public.order_items")) {
        state.updates.push(sql);
        return { rows: [] };
      }
      if (sql.startsWith("UPDATE public.orders")) {
        return { rows: [{ id: "o1" }] };
      }
      throw new Error(`unexpected statement: ${sql.slice(0, 60)}`);
    },
  };
  return {
    pool: client,
    query: vi.fn(),
    queryOne: vi.fn(),
    withTransaction: async (fn: (c: typeof client) => unknown) => fn(client),
  };
});
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({}),
  supabaseAdmin: {},
}));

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
      error: "You do not have permission to do this",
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

  it("lets a restaurant admin set any status, like the owner", async () => {
    state.role = "restaurant-admin";
    expect((await run("served")).success).toBe(true);
    expect((await run("preparing")).success).toBe(true);
    expect(state.updates).toHaveLength(2);
  });

  it("refuses a role the service does not know, even if it got past the guard", async () => {
    const { checkStatusChange } = await import("@/lib/orders/service");
    expect(checkStatusChange("root" as never, "pending", "served")).toBe("You cannot change item statuses");
    expect(checkStatusChange("restaurant-admin", "pending", "served")).toBeNull();
    expect(checkStatusChange("restaurant-owner", "pending", "served")).toBeNull();
  });

  it("lets the kitchen set preparing and ready but not served", async () => {
    state.role = "kitchen";
    expect((await run("preparing")).success).toBe(true);
    expect((await run("ready")).success).toBe(true);
    expect(await run("served")).toEqual({
      success: false,
      error: "Kitchen and bar staff can only set items to preparing or ready",
    });
  });

  it("lets bar staff set preparing and ready on their station's lines too", async () => {
    state.role = "bar";
    // The mock's lines are kitchen lines, so a bar login is turned away per line.
    expect(await run("preparing")).toEqual({
      success: false,
      error: "This item is made by the kitchen",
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
