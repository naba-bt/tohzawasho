import { beforeEach, describe, expect, it, vi } from "vitest";

// Revenue, best sellers, peak hours and combinations are for the restaurant owner (a restaurant admin only when granted). A waiter, kitchen or bar login (the
// proxy keeps them off the dashboard page, but not off /api/), a super admin, an unknown role, a missing role and a
// signed-out caller are all refused, and a refused call must reach neither the database nor the cached figures, so a
// number stored while someone still had access is never handed to them afterwards.

const state = vi.hoisted(() => ({
  signedIn: true,
  role: "restaurant-owner" as string | null,
  businessId: "biz-1" as string | null,
  /** What the cache holds. Reading it at all is what a refused caller must not do. */
  cacheReads: 0,
  dbCalls: 0,
  contextReads: 0,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  // A cache that already holds the answer: calling the cached function returns it without any database read.
  unstable_cache: () => async () => {
    state.cacheReads += 1;
    return { success: true, analytics: [], best_sellers: [], combinations: [], from: "cache" };
  },
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn(), subscribe: vi.fn(() => () => {}) }));
vi.mock("@/lib/auth/business", () => ({
  getCurrentUserContext: vi.fn(async () => {
    state.contextReads += 1;
    return state.signedIn ? { userId: "u1", role: state.role, businessId: state.businessId } : null;
  }),
  getCurrentUserBusinessId: vi.fn(async () => (state.signedIn ? state.businessId : null)),
}));
vi.mock("@/lib/supabase/server", () => {
  const any = (): unknown =>
    new Proxy(() => {}, {
      get: (_t, prop) => {
        if (prop === "then") return undefined;
        state.dbCalls += 1;
        return any();
      },
      apply: () => {
        state.dbCalls += 1;
        return any();
      },
    });
  return { supabaseAdmin: any(), createSupabaseServerClient: vi.fn(async () => any()) };
});

import {
  getItemCombinations,
  getMenuItemAnalytics,
  getPeakHoursAnalytics,
  getRevenueAnalytics,
} from "@/lib/actions/analytics/actions";
import { GET as streamGet, POST as streamPost } from "@/app/api/analytics/dashboard/stream/route";
import { GET as revenueRoute } from "@/app/api/analytics/revenue/route";
import { GET as menuItemsRoute } from "@/app/api/analytics/menu-items/route";
import { GET as peakHoursRoute } from "@/app/api/analytics/peak-hours/route";
import { GET as combinationsRoute } from "@/app/api/analytics/item-combinations/route";
import { GET as dashboardRoute } from "@/app/api/analytics/dashboard/route";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";
import { NextRequest } from "next/server";

const range = { period: "daily" as const };
const actions = [
  ["getRevenueAnalytics", () => getRevenueAnalytics(range)],
  ["getMenuItemAnalytics", () => getMenuItemAnalytics(range, 5)],
  ["getPeakHoursAnalytics", () => getPeakHoursAnalytics(range)],
  ["getItemCombinations", () => getItemCombinations(range, 5)],
] as const;

const request = (path: string) =>
  new NextRequest(`http://localhost/api/analytics/${path}?timeRange=${encodeURIComponent(JSON.stringify(range))}`);
const routes = [
  ["revenue", () => revenueRoute(request("revenue"))],
  ["menu-items", () => menuItemsRoute(request("menu-items"))],
  ["peak-hours", () => peakHoursRoute(request("peak-hours"))],
  ["item-combinations", () => combinationsRoute(request("item-combinations"))],
  ["dashboard", () => dashboardRoute(request("dashboard"))],
] as const;

beforeEach(() => {
  state.signedIn = true;
  state.role = "restaurant-owner";
  state.businessId = "biz-1";
  state.cacheReads = 0;
  state.dbCalls = 0;
  state.contextReads = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

const refused = ["restaurant-admin", "waiter", "kitchen", "bar", "super-admin", "platform-admin", "some-future-role", "", null];

describe.each(actions)("%s", (_name, call) => {
  // analytics:view is the owner's by default. A restaurant admin or a waiter has it only when the owner grants it (grants are
  // not read in this test, so both are refused below; the grant itself is covered in delegation-guard.test.ts).
  it("answers the owner of the restaurant from the cache", async () => {
    const result = await call();
    expect(result.success).toBe(true);
    expect(state.cacheReads).toBe(1);
  });

  it.each(refused)("refuses the role %j and never reads the cached figures or the database", async (role) => {
    state.role = role;
    const result = await call();
    expect(result).toEqual({ success: false, error: FORBIDDEN_MESSAGE });
    expect(state.cacheReads).toBe(0);
    expect(state.dbCalls).toBe(0);
  });

  it("refuses a signed-out caller", async () => {
    state.signedIn = false;
    const result = await call();
    expect(result.success).toBe(false);
    expect(state.cacheReads).toBe(0);
    expect(state.dbCalls).toBe(0);
  });

  it("refuses an owner whose account has no restaurant", async () => {
    state.businessId = null;
    const result = await call();
    expect(result).toEqual({ success: false, error: "Business not found" });
    expect(state.cacheReads).toBe(0);
  });

  it("checks the role on every call: access taken away between two calls is gone on the second", async () => {
    expect((await call()).success).toBe(true);
    state.role = "waiter"; // demoted; the first answer is cached, the second must not be served from it
    expect((await call()).success).toBe(false);
    expect(state.cacheReads).toBe(1);
  });
});

describe("the analytics API routes", () => {
  it.each(routes)("%s answers an owner", async (_name, call) => {
    expect((await call()).status).toBe(200);
  });

  it.each(routes)("%s answers a waiter with 403 and nothing from the cache", async (_name, call) => {
    state.role = "waiter";
    const response = await call();
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("cache");
    expect(state.cacheReads).toBe(0);
  });
});

describe("the live-update stream", () => {
  it("opens for the owner", async () => {
    const response = await streamGet();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
  });

  it.each(["waiter", "kitchen", "bar", "super-admin", "some-future-role", null])(
    "is refused with 403 for %j (GET and POST)",
    async (role) => {
      state.role = role;
      expect((await streamGet()).status).toBe(403);
      expect((await streamPost()).status).toBe(403);
    },
  );

  it("is refused with 401 when signed out", async () => {
    state.signedIn = false;
    expect((await streamGet()).status).toBe(401);
    expect((await streamPost()).status).toBe(401);
  });
});
