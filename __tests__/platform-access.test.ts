import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Who may use the platform routes (the super admin's dashboard) and the action that switches a restaurant's
// customer ordering. Each one asks for its own permission, so a platform admin can review signups and manage
// features but not suspend a restaurant, and nobody on a restaurant's side gets through.
// The data behind the guard is replaced by something that fails loudly: a request that gets past the guard
// reaches it and ends in a 500 (or a refusal of its own), while a refused one must never get that far.

const state = vi.hoisted(() => ({
  context: null as null | { userId: string; role: string | null; businessId: string | null },
  reached: 0,
}));

vi.mock("@/lib/auth/business", () => ({ getCurrentUserContext: async () => state.context }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/menu/availability", () => ({ invalidateAvailability: vi.fn() }));
vi.mock("@/lib/db", () => ({
  pool: {
    query: async () => {
      state.reached += 1;
      throw new Error("reached the database");
    },
  },
  withTransaction: async () => {
    state.reached += 1;
    throw new Error("reached the database");
  },
}));
vi.mock("@/lib/supabase/server", () => {
  const boom = () => {
    state.reached += 1;
    throw new Error("reached the database");
  };
  const chain: unknown = new Proxy(() => {}, { get: () => chain, apply: boom });
  return { supabaseAdmin: { from: boom, auth: chain }, createSupabaseServerClient: async () => ({ auth: { getUser: boom }, from: boom }) };
});
vi.mock("@/lib/email/service", () => ({ sendApprovalEmail: vi.fn(), sendRejectionEmail: vi.fn() }));
vi.mock("@/lib/supabase/storage", () => ({ deleteFileFromSupabase: vi.fn() }));

import { GET as statsGet } from "@/app/api/admin/dashboard-stats/route";
import { GET as restaurantsGet, PATCH as restaurantsPatch } from "@/app/api/admin/restaurants/route";
import { GET as signupsGet, POST as signupsPost } from "@/app/api/admin/signup-requests/route";
import { setRestaurantCustomerOrdering } from "@/lib/actions/admin/actions";

const json = (body: unknown) => new NextRequest("http://localhost/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

const routes: Array<{ name: string; call: () => Promise<{ status: number }>; allowed: string[] }> = [
  { name: "dashboard stats", call: () => statsGet(), allowed: ["super-admin", "platform-admin"] },
  { name: "restaurant list", call: () => restaurantsGet(), allowed: ["super-admin", "platform-admin"] },
  { name: "suspend or reactivate a restaurant", call: () => restaurantsPatch(json({ restaurantId: "44444444-4444-4444-8444-444444444444", newStatus: "suspended" })), allowed: ["super-admin"] },
  { name: "list signup requests", call: () => signupsGet(), allowed: ["super-admin", "platform-admin"] },
  { name: "approve or reject a signup", call: () => signupsPost(json({ requestId: "x", status: "approved" })), allowed: ["super-admin", "platform-admin"] },
];
const everyRole = ["super-admin", "platform-admin", "restaurant-owner", "restaurant-admin", "waiter", "kitchen", "bar"];
const as = (role: string | null) => {
  state.context = role ? { userId: "u1", role, businessId: ["super-admin", "platform-admin"].includes(role) ? null : "biz-1" } : null;
};

beforeEach(() => {
  state.context = null;
  state.reached = 0;
});

describe.each(routes)("$name", ({ call, allowed }) => {
  it("answers 401 to nobody signed in, without touching the data", async () => {
    as(null);
    expect((await call()).status).toBe(401);
    expect(state.reached).toBe(0);
  });

  it.each(everyRole.filter((r) => !allowed.includes(r)))("answers 403 to %s, without touching the data", async (role) => {
    as(role);
    expect((await call()).status).toBe(403);
    expect(state.reached).toBe(0);
  });

  it.each(allowed)("lets %s through the guard", async (role) => {
    as(role);
    const response = await call();
    expect([401, 403]).not.toContain(response.status);
    expect(state.reached).toBeGreaterThan(0);
  });

  it("refuses a role it does not know, or one that could not be read", async () => {
    for (const role of ["owner", "admin", "", null]) {
      state.context = { userId: "u1", role, businessId: "biz-1" };
      expect((await call()).status).toBe(403);
    }
    expect(state.reached).toBe(0);
  });
});

describe("switching a restaurant's customer ordering", () => {
  const BIZ = "33333333-3333-4333-8333-333333333333";

  it.each(["restaurant-owner", "restaurant-admin", "waiter", "kitchen", "bar"])("refuses %s", async (role) => {
    as(role);
    expect(await setRestaurantCustomerOrdering(BIZ, true)).toEqual({ success: false, error: "You do not have permission to do this" });
    expect(state.reached).toBe(0);
  });

  it("refuses nobody signed in", async () => {
    as(null);
    expect(await setRestaurantCustomerOrdering(BIZ, true)).toEqual({ success: false, error: "User not authenticated" });
  });

  it.each(["super-admin", "platform-admin"])("lets %s reach the change", async (role) => {
    as(role);
    await setRestaurantCustomerOrdering(BIZ, true);
    expect(state.reached).toBe(1);
  });
});
