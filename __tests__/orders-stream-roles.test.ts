import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanAccess } from "@/lib/plans/state";

// Which station announcements the live order stream subscribes a signed-in role to: the owner and a restaurant admin
// hear both stations (null), kitchen and bar their own, a waiter none. Someone who answers calls but does not see orders
// (a Basic restaurant's owner) hears only that a call changed. Nobody with neither permission gets a stream.

const state = vi.hoisted(() => ({
  access: null as null | { ok: true; userId: string; businessId: string; role: string } | { ok: false; error: string },
  stationFilters: [] as Array<{ businessId: string; station: string | null }>,
  seesOrders: true,
  asked: [] as string[],
  orderFeeds: 0,
  kinds: [] as string[][],
  plan: null as unknown,
  planReads: 0,
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "token" }) }) }));
vi.mock("@/lib/auth/roles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/roles")>()),
  holdsPermission: async () => state.access?.ok === true && state.seesOrders,
  requirePermission: async (permission: string) => {
    state.asked.push(permission);
    return state.access ?? { ok: false, error: "User not authenticated" };
  },
}));
vi.mock("@/lib/auth/session", () => ({ SESSION_COOKIE: "tzs_session", getUserByToken: async () => ({ id: "u1" }) }));
vi.mock("@/lib/plans/subscription", () => ({
  currentPlanAccess: async () => state.plan,
  readPlanAccess: async () => {
    state.planReads += 1;
    if (state.plan instanceof Error) throw state.plan;
    return state.plan;
  },
}));
vi.mock("@/lib/realtime/orderChanges", () => ({
  subscribeToOrderChanges: () => {
    state.orderFeeds += 1;
    return () => {};
  },
}));
vi.mock("@/lib/realtime/resync", () => ({ onRealtimeResync: () => () => {} }));
vi.mock("@/lib/realtime/sessionChanges", () => ({
  coalesce: () => ({ call: () => {}, cancel: () => {} }),
  subscribeToSessionChanges: (filter: { kinds: string[] }) => {
    state.kinds.push(filter.kinds);
    return () => {};
  },
}));
vi.mock("@/lib/realtime/stationEvents", () => ({
  subscribeToStationEvents: (filter: { businessId: string; station: string | null }) => {
    state.stationFilters.push(filter);
    return () => {};
  },
}));

import { GET } from "@/app/api/orders/stream/route";

const open = async (role: string | null) => {
  state.access = role ? { ok: true, userId: "u1", businessId: "biz-1", role } : { ok: false, error: "User not authenticated" };
  const abort = new AbortController();
  const response = await GET(new Request("http://localhost/api/orders/stream", { signal: abort.signal }));
  abort.abort();
  return response;
};

beforeEach(() => {
  state.access = null;
  state.stationFilters = [];
  state.seesOrders = true;
  state.asked = [];
  state.orderFeeds = 0;
  state.kinds = [];
});

describe("order stream: who hears which station", () => {
  it.each([
    ["restaurant-owner", null],
    ["restaurant-admin", null],
    ["kitchen", "kitchen"],
    ["bar", "bar"],
  ])("%s is subscribed to station %s of its own restaurant", async (role, station) => {
    expect((await open(role)).status).toBe(200);
    expect(state.stationFilters).toEqual([{ businessId: "biz-1", station }]);
  });

  it("subscribes a waiter to no station", async () => {
    expect((await open("waiter")).status).toBe(200);
    expect(state.stationFilters).toEqual([]);
  });

  it("refuses a caller the guard refuses, and subscribes to nothing", async () => {
    expect((await open(null)).status).toBe(401);
    expect(state.stationFilters).toEqual([]);
    expect(state.orderFeeds).toBe(0);
    expect(state.kinds).toEqual([]);
  });

  it("gives someone who sees orders the orders, the table requests and the calls", async () => {
    expect((await open("waiter")).status).toBe(200);
    expect(state.asked).toEqual(["order:view"]);
    expect(state.orderFeeds).toBe(1);
    expect(state.kinds).toEqual([["table_sessions", "table_access_requests", "waiter_calls"]]);
  });

  it("gives an owner who answers calls but does not see orders the calls and nothing else", async () => {
    state.seesOrders = false;
    expect((await open("restaurant-owner")).status).toBe(200);
    expect(state.asked).toEqual(["waiter-call:answer"]);
    expect(state.orderFeeds).toBe(0);
    expect(state.stationFilters).toEqual([]);
    expect(state.kinds).toEqual([["waiter_calls"]]);
  });
});

// The stream outlives the request that opened it, so the plan is looked at again on every tick (every 15 seconds).
describe("order stream: when the restaurant's plan changes", () => {
  const PREMIUM: PlanAccess = { plan: "premium", settleBefore: null };
  const BASIC: PlanAccess = { plan: "basic", settleBefore: null };
  const ENDED: PlanAccess = { plan: "none", settleBefore: null };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "true");
    state.plan = PREMIUM;
    state.planReads = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  // Opens the stream on one plan, changes the plan, and says whether the next tick kept it open.
  const afterTick = async (role: string, opened: { seesOrders: boolean }, next: unknown): Promise<"open" | "closed"> => {
    state.seesOrders = opened.seesOrders;
    state.access = { ok: true, userId: "u1", businessId: "biz-1", role };
    const abort = new AbortController();
    const response = await GET(new Request("http://localhost/api/orders/stream", { signal: abort.signal }));
    const reader = response.body!.getReader();
    await reader.read(); // "connected"
    state.plan = next;
    await vi.advanceTimersByTimeAsync(15_000);
    const { done } = await reader.read();
    abort.abort();
    return done ? "closed" : "open";
  };

  it("stays open while the plan gives the same", async () => {
    expect(await afterTick("restaurant-owner", { seesOrders: true }, PREMIUM)).toBe("open");
    expect(await afterTick("restaurant-owner", { seesOrders: false }, BASIC)).toBe("open");
  });

  it("closes within one tick when Premium ends, for the owner and for staff", async () => {
    expect(await afterTick("restaurant-owner", { seesOrders: true }, BASIC)).toBe("closed");
    expect(await afterTick("kitchen", { seesOrders: true }, BASIC)).toBe("closed");
    expect(await afterTick("waiter", { seesOrders: true }, ENDED)).toBe("closed");
    expect(await afterTick("restaurant-owner", { seesOrders: false }, ENDED)).toBe("closed");
  });

  it("closes after an upgrade too, so the screen opens the one with the orders", async () => {
    expect(await afterTick("restaurant-owner", { seesOrders: false }, PREMIUM)).toBe("closed");
  });

  it("stays open when the subscription cannot be read just now", async () => {
    expect(await afterTick("restaurant-owner", { seesOrders: true }, new Error("database is down"))).toBe("open");
  });

  it("does not look at the plan while the plans are not enforced", async () => {
    vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "");
    expect(await afterTick("restaurant-owner", { seesOrders: true }, ENDED)).toBe("open");
    expect(state.planReads).toBe(0);
  });
});
