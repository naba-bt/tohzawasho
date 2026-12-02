import { beforeEach, describe, expect, it, vi } from "vitest";

// The restaurant's own menu page (view only, where a phone goes when its visit ended, plan next-party 3.8) asks this
// public endpoint which dishes are sold out. Unlike the table's endpoint it takes any restaurant id, so an id that is
// not a restaurant must be answered "not found" before the sold-out list is read or cached (review of #170).

const state = vi.hoisted(() => ({
  restaurants: new Set<string>(),
  soldOut: {} as Record<string, string[]>,
  soldOutReads: [] as string[],
  // keys of the cached functions whose result was stored
  stored: [] as string[],
  failQuery: false,
}));

vi.mock("@/lib/db", () => ({
  pool: {
    query: vi.fn(async (_sql: string, params: string[]) => {
      if (state.failQuery) throw new Error("db down");
      return { rows: state.restaurants.has(params[0]) ? [{ "?column?": 1 }] : [] };
    }),
  },
}));
// Like Next's: a result is stored, a thrown error is not.
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  unstable_cache: (fn: () => Promise<unknown>, key: string[]) => async () => {
    const value = await fn();
    state.stored.push(key.join(":"));
    return value;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: {
    from() {
      let business = "";
      const query = {
        select: () => query,
        eq: (_name: string, value: string) => {
          business = value;
          return query;
        },
        or: () => query,
        then: (resolve: (value: unknown) => unknown) => {
          state.soldOutReads.push(business);
          return resolve({ data: (state.soldOut[business] ?? []).map((id) => ({ id })), error: null });
        },
      };
      return query;
    },
  },
}));

import { GET } from "@/app/api/r/[businessId]/availability/route";

const KNOWN = "11111111-1111-4111-8111-111111111111";
const UNKNOWN = "22222222-2222-4222-8222-222222222222";
const ask = (businessId: string) => GET(new Request(`http://test/api/r/${businessId}/availability`), { params: Promise.resolve({ businessId }) });

beforeEach(() => {
  state.restaurants = new Set([KNOWN]);
  state.soldOut = { [KNOWN]: ["item-1"] };
  state.soldOutReads = [];
  state.stored = [];
  state.failQuery = false;
});

describe("GET /api/r/[businessId]/availability", () => {
  it("answers a restaurant's sold-out dish ids, never cached by the browser", async () => {
    const response = await ask(KNOWN);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ soldOut: ["item-1"] });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("answers an id that is not a restaurant with 404, without reading or caching anything for it", async () => {
    const response = await ask(UNKNOWN);
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(state.soldOutReads).toEqual([]);
    expect(state.stored.filter((k) => k.includes(UNKNOWN))).toEqual([]);
  });

  it("remembers only that a real restaurant exists", async () => {
    await ask(KNOWN);
    expect(state.stored).toContain(`known-restaurant:${KNOWN}`);
  });

  it("does not look up anything that is not a UUID", async () => {
    const response = await ask("not-a-uuid");
    expect(response.status).toBe(404);
    expect(state.soldOutReads).toEqual([]);
  });

  it("says unavailable (503) when the database fails, not 'not found'", async () => {
    state.failQuery = true;
    expect((await ask(KNOWN)).status).toBe(503);
  });
});
