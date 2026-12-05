import { beforeEach, describe, expect, it, vi } from "vitest";

// Which station announcements the live order stream subscribes a signed-in role to: the owner and a restaurant admin
// hear both stations (null), kitchen and bar their own, a waiter none. Nobody without `order:view` gets a stream.

const state = vi.hoisted(() => ({
  access: null as null | { ok: true; userId: string; businessId: string; role: string } | { ok: false; error: string },
  stationFilters: [] as Array<{ businessId: string; station: string | null }>,
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "token" }) }) }));
vi.mock("@/lib/auth/roles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/roles")>()),
  requirePermission: async () => state.access ?? { ok: false, error: "User not authenticated" },
}));
vi.mock("@/lib/auth/session", () => ({ SESSION_COOKIE: "tzs_session", getUserByToken: async () => ({ id: "u1" }) }));
vi.mock("@/lib/realtime/orderChanges", () => ({ subscribeToOrderChanges: () => () => {} }));
vi.mock("@/lib/realtime/resync", () => ({ onRealtimeResync: () => () => {} }));
vi.mock("@/lib/realtime/sessionChanges", () => ({
  coalesce: () => ({ call: () => {}, cancel: () => {} }),
  subscribeToSessionChanges: () => () => {},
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
  });
});
