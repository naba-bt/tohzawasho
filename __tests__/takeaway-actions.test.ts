import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Takeaway 2/3, the seam of the actions (no database): the server switch is off unless it is exactly "true", and the customer's
// phone and delivery place never reach a kitchen or bar login through getOrder.

const caller = vi.hoisted(() => ({
  value: { ok: true, userId: "u1", businessId: "b1", role: "restaurant-owner" } as { ok: true; userId: string; businessId: string; role: string },
}));
const row = vi.hoisted(() => ({
  value: {
    id: "o1", business_id: "b1", kind: "takeaway", table_id: null, items: [], total: 100, payment_status: "pending",
    customer_name: "Karma", customer_phone: "17123456", handover: "delivery", delivery_location: "Motithang",
  } as Record<string, unknown>,
}));

vi.mock("@/lib/auth/roles", async (original) => {
  const real = await original<typeof import("@/lib/auth/roles")>();
  const { can } = await import("@/lib/auth/permissions");
  return {
    ...real,
    requirePermission: async (permission: Parameters<typeof can>[1]) =>
      can(caller.value.role, permission) ? caller.value : { ok: false as const, error: "You do not have access to this." },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: () => Promise<unknown>) => fn }));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn(), subscribe: vi.fn(), broadcast: vi.fn() }));
vi.mock("@/lib/audit/context", () => ({ auditContextFrom: vi.fn(async () => ({})) }));
vi.mock("@/lib/supabase/server", () => {
  // .from("orders").select("*").eq().eq().single() answers the one order above.
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.single = async () => ({ data: { ...row.value }, error: null });
  return { createSupabaseServerClient: async () => ({ from: () => chain }), supabaseAdmin: { from: () => chain } };
});

const INPUT = { items: [{ menu_item_id: "m", size_id: "s", quantity: 1 }], name: "Karma", phone: "17123456", handover: "pickup" as const };

describe("takeaway actions without a database", () => {
  beforeEach(() => {
    vi.stubEnv("TAKEAWAY_ENABLED", "");
    caller.value = { ok: true, userId: "u1", businessId: "b1", role: "restaurant-owner" };
  });
  afterEach(() => vi.unstubAllEnvs());

  describe("the server switch", () => {
    it("is off unless the variable is exactly 'true'", async () => {
      const { takeawayEnabled } = await import("@/lib/billing/switches");
      expect(takeawayEnabled()).toBe(false);
      vi.stubEnv("TAKEAWAY_ENABLED", "1");
      expect(takeawayEnabled()).toBe(false);
      vi.stubEnv("TAKEAWAY_ENABLED", "true");
      expect(takeawayEnabled()).toBe(true);
    });

    it("refuses a new takeaway while it is off, before reading anything", async () => {
      const { createTakeaway } = await import("@/lib/actions/order/actions");
      expect(await createTakeaway(INPUT)).toEqual({ success: false, error: "Takeaway orders are switched off." });
    });

    it("refuses changes to the packaging list while it is off", async () => {
      const { createPackaging, updatePackaging, deletePackaging } = await import("@/lib/actions/takeaway/actions");
      const id = "11111111-1111-1111-1111-111111111111";
      const off = { success: false, error: "Takeaway orders are switched off." };
      expect(await createPackaging({ name: "Box", price: 10 })).toEqual(off);
      expect(await updatePackaging({ id, name: "Box", price: 10 })).toEqual(off);
      expect(await deletePackaging({ id })).toEqual(off);
    });
  });

  describe("getOrder", () => {
    it("gives the owner and the waiter the customer's phone and delivery place", async () => {
      const { getOrder } = await import("@/lib/actions/order/actions");
      for (const role of ["restaurant-owner", "waiter"]) {
        caller.value = { ...caller.value, role };
        const result = await getOrder("o1");
        expect(result.success).toBe(true);
        expect(result.order).toMatchObject({ customer_phone: "17123456", delivery_location: "Motithang" });
      }
    });

    it("never gives them to the kitchen or the bar", async () => {
      const { getOrder } = await import("@/lib/actions/order/actions");
      for (const role of ["kitchen", "bar"]) {
        caller.value = { ...caller.value, role };
        const result = await getOrder("o1");
        expect(result.success).toBe(true);
        expect(result.order).not.toHaveProperty("customer_phone");
        expect(result.order).not.toHaveProperty("delivery_location");
        expect(result.order).toMatchObject({ id: "o1", customer_name: "Karma" });
      }
    });
  });
});
