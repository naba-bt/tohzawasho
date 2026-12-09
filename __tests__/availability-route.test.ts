import { beforeEach, describe, expect, it, vi } from "vitest";

// The customer menu page is cached for 15 minutes, so open menus ask this small public endpoint
// which dishes are sold out. It must answer only with item ids for a real table token, never
// be cached, and the cached list must be dropped whenever the menu changes.

const state = vi.hoisted(() => ({
  tokens: {} as Record<string, { businessId: string; tableId: string }>,
  menuItems: [] as Array<{ id: string; business_id: string; is_available: boolean; is_hidden?: boolean }>,
  revalidatedTags: [] as string[],
  tokenLookups: 0,
  failQuery: false,
  // the table lookup itself cannot be answered
  lookupFails: false,
  // business_id -> the switches in business_settings (no row = every default: off)
  ordering: {} as Record<string, { enabled: boolean; paused: boolean; waiter_call?: boolean }>,
}));

vi.mock("@/lib/db", () => ({
  pool: {
    query: vi.fn(async (_sql: string, params: string[]) => {
      if (state.failQuery) throw new Error("db down");
      const row = state.ordering[params[0]];
      return { rows: row ? [row] : [] };
    }),
  },
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn((tag: string) => state.revalidatedTags.push(tag)),
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("@/lib/actions/table/actions", () => ({
  resolveTableToken: vi.fn(async (token: string) => {
    state.tokenLookups += 1;
    if (state.lookupFails) throw new Error("db down");
    return state.tokens[token] ?? null;
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: {
    from() {
      const filters: Array<(row: (typeof state.menuItems)[number]) => boolean> = [];
      const query = {
        select: () => query,
        eq: (name: string, value: unknown) => {
          filters.push((row) =>
            name === "menu_categories.business_id"
              ? row.business_id === value
              : (row as Record<string, unknown>)[name] === value,
          );
          return query;
        },
        // PostgREST filter string: "col.eq.value,col.eq.value" matches when any part does.
        or: (expression: string) => {
          const parts = expression.split(",").map((part) => part.split("."));
          filters.push((row) =>
            parts.some(([col, , value]) => String((row as Record<string, unknown>)[col]) === value),
          );
          return query;
        },
        then: (resolve: (value: unknown) => unknown) =>
          resolve(
            state.failQuery
              ? { data: null, error: { message: "db down" } }
              : {
                  data: state.menuItems.filter((row) => filters.every((f) => f(row))),
                  error: null,
                },
          ),
      };
      return query;
    },
  },
}));

import { GET } from "@/app/api/t/[token]/availability/route";
import {
  availabilityTag,
  getOrderingState,
  getSoldOutItemIds,
  invalidateAvailability,
} from "@/lib/menu/availability";

const call = (token: string) =>
  GET(new Request("http://localhost/api/t/x/availability"), {
    params: Promise.resolve({ token }),
  });

beforeEach(() => {
  state.tokens = { tok123456789: { businessId: "biz-1", tableId: "t1" } };
  state.menuItems = [
    { id: "momo", business_id: "biz-1", is_available: true },
    { id: "thukpa", business_id: "biz-1", is_available: false },
    { id: "other", business_id: "biz-2", is_available: false },
    { id: "winter-soup", business_id: "biz-1", is_available: true, is_hidden: true },
  ];
  state.revalidatedTags = [];
  state.tokenLookups = 0;
  state.failQuery = false;
  state.lookupFails = false;
  state.ordering = { "biz-1": { enabled: true, paused: false } };
});

describe("GET /api/t/[token]/availability", () => {
  it("lists only this restaurant's sold-out dish ids, uncached", async () => {
    const response = await call("tok123456789");

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ soldOut: ["thukpa", "winter-soup"], ordering: { enabled: true, paused: false, waiterCall: false, toGo: false } });
  });

  it("answers 404 for a table that does not exist, and 503 (not 404) when the lookup itself cannot be answered", async () => {
    const missing = await call("zzzzzzzzzzzz");
    expect(missing.status).toBe(404);

    state.lookupFails = true;
    const failed = await call("tok123456789");
    expect(failed.status).toBe(503);
    expect(failed.headers.get("Cache-Control")).toBe("no-store");
    expect(await failed.json()).toEqual({ error: "Unavailable" });
  });

  it("answers an empty list when nothing is sold out", async () => {
    state.menuItems.forEach((row) => {
      row.is_available = true;
      row.is_hidden = false;
    });

    expect(await (await call("tok123456789")).json()).toMatchObject({ soldOut: [] });
  });

  it("says whether guests may call a waiter (the owner's switch, 038), whatever ordering is", async () => {
    state.ordering["biz-1"] = { enabled: false, paused: false, waiter_call: true };
    expect(await (await call("tok123456789")).json()).toMatchObject({ ordering: { enabled: false, waiterCall: true } });
    state.ordering["biz-1"] = { enabled: true, paused: false, waiter_call: false };
    expect(await (await call("tok123456789")).json()).toMatchObject({ ordering: { waiterCall: false } });
  });

  it("says whether a guest may mark a dish to take away: only where takeaway is switched on", async () => {
    vi.stubEnv("TAKEAWAY_ENABLED", "true");
    try {
      expect(await (await call("tok123456789")).json()).toMatchObject({ ordering: { toGo: true } });
      vi.stubEnv("TAKEAWAY_ENABLED", "yes");
      expect(await (await call("tok123456789")).json()).toMatchObject({ ordering: { toGo: false } });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("says whether ordering from the phone is on and whether the owner paused it", async () => {
    state.ordering["biz-1"] = { enabled: true, paused: true };
    expect(await (await call("tok123456789")).json()).toMatchObject({ ordering: { enabled: true, paused: true } });
    state.ordering["biz-1"] = { enabled: false, paused: false };
    expect(await (await call("tok123456789")).json()).toMatchObject({ ordering: { enabled: false, paused: false } });
  });

  it("says off when the restaurant has no settings row, and carries nothing else about the restaurant", async () => {
    state.ordering = {};
    const body = await (await call("tok123456789")).json();
    expect(body.ordering).toEqual({ enabled: false, paused: false, waiterCall: false, toGo: false });
    expect(Object.keys(body).sort()).toEqual(["ordering", "soldOut"]);
  });

  it("returns 404 for a well-formed token that does not exist", async () => {
    const response = await call("nope12345678");

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(state.tokenLookups).toBe(1);
  });

  it("takes the dev seed's token shape (12 letters and digits)", async () => {
    state.tokens["devtoken0001"] = { businessId: "biz-1", tableId: "t2" };

    expect((await call("devtoken0001")).status).toBe(200);
  });

  it("rejects anything that is not exactly 12 letters and digits without looking it up", async () => {
    for (const token of [
      "a",
      "tok12345678", // 11 characters
      "tok1234567890", // 13 characters
      "tok 12345678",
      "tok-12345678",
      "x".repeat(200),
      "../../etc/pw",
    ]) {
      expect((await call(token)).status).toBe(404);
    }
    expect(state.tokenLookups).toBe(0);
  });

  it("returns 503, not an empty list, when the database cannot be read", async () => {
    state.failQuery = true;

    const response = await call("tok123456789");

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Unavailable" });
  });
});

describe("ordering state", () => {
  it("is per restaurant", async () => {
    state.ordering["biz-2"] = { enabled: false, paused: true };
    expect(await getOrderingState("biz-1")).toEqual({ enabled: true, paused: false, waiterCall: false });
    expect(await getOrderingState("biz-2")).toEqual({ enabled: false, paused: true, waiterCall: false });
  });
});

describe("sold-out cache", () => {
  it("reads the ids guests cannot order for one business: sold out, and hidden", async () => {
    expect(await getSoldOutItemIds("biz-1")).toEqual(["thukpa", "winter-soup"]);
    expect(await getSoldOutItemIds("biz-2")).toEqual(["other"]);
  });

  it("is dropped by tag when the menu changes", () => {
    invalidateAvailability("biz-1");

    expect(state.revalidatedTags).toEqual([availabilityTag("biz-1")]);
    expect(availabilityTag("biz-1")).toBe("availability-biz-1");
  });
});
