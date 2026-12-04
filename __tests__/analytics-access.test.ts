import { beforeEach, describe, expect, it, vi } from "vitest";

// Analytics is revenue. Only a role that holds `analytics:view` may read it (today the owner), on every
// request and BEFORE any cached result is returned. Before this check the analytics actions accepted any
// signed-in profile with an employer business, so a waiter, kitchen or bar login could read revenue, and
// the business lookup was cached for an hour so a removed employee kept resolving it.
//
// unstable_cache is replaced by a cache that really caches (keyed like the real one), so the tests can
// show that a warm cache is not served to a caller who is no longer allowed.

const state = vi.hoisted(() => ({
  signedIn: true,
  role: "restaurant-owner" as string | null,
  businessId: "biz-1" as string | null,
  dbCalls: 0,
  cache: new Map<string, unknown>(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: () => Promise<unknown>, keyParts: string[]) => async () => {
    const key = keyParts.join("|");
    if (!state.cache.has(key)) state.cache.set(key, await fn());
    return state.cache.get(key);
  },
}));

vi.mock("@/lib/auth/business", () => ({
  getCurrentUserContext: vi.fn(async () =>
    state.signedIn
      ? { userId: "u1", role: state.role, businessId: state.businessId }
      : null,
  ),
}));

// Any list query resolves to "no rows"; a single-row lookup resolves to the signed-in user's business
// (so code that still looks the business up itself would succeed here, and the tests below show whether
// the permission check, not a missing row, is what refuses). Every query is counted.
vi.mock("@/lib/supabase/server", () => {
  const makeQuery = (): unknown => {
    const result = { data: [], error: null, count: 0 };
    const query: unknown = new Proxy(() => undefined, {
      get(_target, prop) {
        if (prop === "then") {
          return (resolve: (value: unknown) => unknown) => resolve(result);
        }
        if (prop === "single" || prop === "maybeSingle") {
          return async () => ({
            data: { id: state.businessId, employer_business_id: state.businessId, role: state.role },
            error: null,
          });
        }
        return () => query;
      },
    });
    return query;
  };
  const client = {
    auth: {
      getUser: async () => ({ data: { user: state.signedIn ? { id: "u1" } : null } }),
    },
    from() {
      state.dbCalls += 1;
      return makeQuery();
    },
    rpc() {
      state.dbCalls += 1;
      return makeQuery();
    },
  };
  return {
    createSupabaseServerClient: async () => client,
    supabaseAdmin: client,
  };
});

// The dish catalog reads through its own helper; keep it off the database in this test.
vi.mock("@/lib/analytics/dish-catalog", () => ({
  readMenuDishes: vi.fn(async () => {
    state.dbCalls += 1;
    return [];
  }),
  readKindSince: vi.fn(async () => {
    state.dbCalls += 1;
    return null;
  }),
}));

import {
  getItemCombinations,
  getMenuItemAnalytics,
  getPeakHoursAnalytics,
  getRevenueAnalytics,
} from "@/lib/actions/analytics/actions";
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";
import type { AnalyticsTimeRange } from "@/lib/types/order";

const range: AnalyticsTimeRange = { period: "weekly" };

const reads: Array<[string, () => Promise<{ success: boolean; error?: string }>]> = [
  ["getRevenueAnalytics", () => getRevenueAnalytics(range)],
  ["getMenuItemAnalytics", () => getMenuItemAnalytics(range, 5)],
  ["getPeakHoursAnalytics", () => getPeakHoursAnalytics(range)],
  ["getItemCombinations", () => getItemCombinations(range, 5)],
];

beforeEach(() => {
  state.signedIn = true;
  state.role = "restaurant-owner";
  state.businessId = "biz-1";
  state.dbCalls = 0;
  state.cache.clear();
});

describe.each(reads)("%s", (_name, read) => {
  it("serves the owner", async () => {
    const result = await read();
    expect(result.success).toBe(true);
    expect(state.dbCalls).toBeGreaterThan(0);
  });

  it.each(["waiter", "kitchen", "bar", "super-admin", "platform-admin", "unheard-of", ""])(
    "refuses the %j role without touching the database",
    async (role) => {
      state.role = role;
      const result = await read();
      expect(result.success).toBe(false);
      expect(result.error).toBe(FORBIDDEN_MESSAGE);
      expect(state.dbCalls).toBe(0);
    },
  );

  it("refuses a user whose role could not be read", async () => {
    state.role = null;
    const result = await read();
    expect(result.success).toBe(false);
    expect(state.dbCalls).toBe(0);
  });

  it("refuses a signed-out caller", async () => {
    state.signedIn = false;
    const result = await read();
    expect(result.success).toBe(false);
    expect(result.error).toBe("User not authenticated");
    expect(state.dbCalls).toBe(0);
  });

  it("refuses an owner with no business", async () => {
    state.businessId = null;
    const result = await read();
    expect(result.success).toBe(false);
    expect(result.error).toBe("Business not found");
    expect(state.dbCalls).toBe(0);
  });

  it("does not serve a warm cache to a caller who lost access", async () => {
    // The owner warms the cache for this business and period.
    expect((await read()).success).toBe(true);
    expect(state.cache.size).toBeGreaterThan(0);
    const callsAfterWarmUp = state.dbCalls;

    // The same business, now asked by a waiter (or by a user whose role changed): refused, not served.
    state.role = "waiter";
    const result = await read();
    expect(result.success).toBe(false);
    expect(result.error).toBe(FORBIDDEN_MESSAGE);
    expect(state.dbCalls).toBe(callsAfterWarmUp);
  });
});
