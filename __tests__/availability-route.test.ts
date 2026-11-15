import { beforeEach, describe, expect, it, vi } from "vitest";

// The customer menu page is cached for 15 minutes, so open menus ask this small public endpoint
// which dishes are sold out. It must answer only with item ids for a real table token, never
// be cached, and the cached list must be dropped whenever the menu changes.

const state = vi.hoisted(() => ({
  tokens: {} as Record<string, { businessId: string; tableId: string }>,
  menuItems: [] as Array<{ id: string; business_id: string; is_available: boolean }>,
  revalidatedTags: [] as string[],
  tokenLookups: 0,
  failQuery: false,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn((tag: string) => state.revalidatedTags.push(tag)),
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("@/lib/actions/table/actions", () => ({
  resolveTableToken: vi.fn(async (token: string) => {
    state.tokenLookups += 1;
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
  getSoldOutItemIds,
  invalidateAvailability,
} from "@/lib/menu/availability";

const call = (token: string) =>
  GET(new Request("http://localhost/api/t/x/availability"), {
    params: Promise.resolve({ token }),
  });

beforeEach(() => {
  state.tokens = { tok123456: { businessId: "biz-1", tableId: "t1" } };
  state.menuItems = [
    { id: "momo", business_id: "biz-1", is_available: true },
    { id: "thukpa", business_id: "biz-1", is_available: false },
    { id: "other", business_id: "biz-2", is_available: false },
  ];
  state.revalidatedTags = [];
  state.tokenLookups = 0;
  state.failQuery = false;
});

describe("GET /api/t/[token]/availability", () => {
  it("lists only this restaurant's sold-out dish ids, uncached", async () => {
    const response = await call("tok123456");

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ soldOut: ["thukpa"] });
  });

  it("answers an empty list when nothing is sold out", async () => {
    state.menuItems.forEach((row) => (row.is_available = true));

    expect(await (await call("tok123456")).json()).toEqual({ soldOut: [] });
  });

  it("returns 404 for a token that does not exist", async () => {
    const response = await call("nope123456");

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("rejects a malformed token without even looking it up", async () => {
    for (const token of ["a", "has space", "x".repeat(200), "../../etc"]) {
      expect((await call(token)).status).toBe(404);
    }
    expect(state.tokenLookups).toBe(0);
  });

  it("returns 503, not an empty list, when the database cannot be read", async () => {
    state.failQuery = true;

    const response = await call("tok123456");

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Unavailable" });
  });
});

describe("sold-out cache", () => {
  it("reads sold-out ids for one business", async () => {
    expect(await getSoldOutItemIds("biz-1")).toEqual(["thukpa"]);
    expect(await getSoldOutItemIds("biz-2")).toEqual(["other"]);
  });

  it("is dropped by tag when the menu changes", () => {
    invalidateAvailability("biz-1");

    expect(state.revalidatedTags).toEqual([availabilityTag("biz-1")]);
    expect(availabilityTag("biz-1")).toBe("availability-biz-1");
  });
});
