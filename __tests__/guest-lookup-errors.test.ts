import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// A guest's QR link names a table through resolveTableToken. Only a table that really does not exist may be answered
// as "not found" (a 404 that a cached page keeps for 15 minutes, or a guest told the table is gone). A database error
// is not that: it is thrown, and each caller answers "could not load / unavailable" instead (follow-up to #170).

const state = vi.hoisted(() => ({
  row: null as { id: string; business_id: string } | null,
  error: null as { message: string } | null,
  lookupError: null as Error | null,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  // Run the function directly: the caching itself is not under test here.
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("@/lib/db", () => ({ pool: {}, query: vi.fn(), queryOne: vi.fn(), withTransaction: vi.fn() }));
vi.mock("@/lib/supabase/server", () => {
  const query = {
    select: () => query,
    eq: () => query,
    is: () => query,
    maybeSingle: async () => ({ data: state.row, error: state.error }),
  };
  return { supabaseAdmin: { from: () => query }, createSupabaseServerClient: async () => ({}) };
});

import { getPublicMenuDataByToken, resolveTableToken } from "@/lib/actions/table/actions";
import { isMenuNotFound } from "@/lib/menu/not-found";

beforeEach(() => {
  state.row = null;
  state.error = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("resolveTableToken", () => {
  it("answers the table for a token that names one", async () => {
    state.row = { id: "t1", business_id: "b1" };
    await expect(resolveTableToken("abc123def456")).resolves.toEqual({ businessId: "b1", tableId: "t1" });
  });

  it("answers null only when there is no such table", async () => {
    await expect(resolveTableToken("abc123def456")).resolves.toBeNull();
  });

  it("throws when the database cannot answer, instead of answering null", async () => {
    state.error = { message: "connection timeout" };
    await expect(resolveTableToken("abc123def456")).rejects.toEqual({ message: "connection timeout" });
  });
});

describe("a table's menu read", () => {
  it("is 'table not found' for a table that does not exist", async () => {
    const result = await getPublicMenuDataByToken("abc123def456");
    expect(result.success).toBe(false);
    expect(isMenuNotFound(result.error)).toBe(true);
  });

  it("is NOT 'not found' when the token lookup fails, so the page throws and no 404 is cached", async () => {
    state.error = { message: "connection timeout" };
    const result = await getPublicMenuDataByToken("abc123def456");
    expect(result.success).toBe(false);
    expect(isMenuNotFound(result.error)).toBe(false);
    expect(result.error).toBe("The menu could not be loaded");
  });
});

describe("the guest routes' table lookup (tableOrReply)", () => {
  // The routes' helper sits on top of resolveTableToken; mock that one here to drive it.
  it("answers 404 for a missing table or a malformed token, and 503 when the lookup fails", async () => {
    vi.resetModules();
    const resolve = vi.fn();
    vi.doMock("@/lib/actions/table/actions", () => ({ resolveTableToken: resolve }));
    vi.doMock("@/lib/db", () => ({ pool: {}, withTransaction: vi.fn() }));
    vi.doMock("@/lib/sessions/service", () => ({ devicesByTokens: vi.fn(), resolveMember: vi.fn() }));
    const { tableOrReply } = await import("@/lib/sessions/http");

    resolve.mockResolvedValueOnce({ businessId: "b1", tableId: "t1" });
    await expect(tableOrReply("abc123def456")).resolves.toEqual({ table: { businessId: "b1", tableId: "t1" } });

    resolve.mockResolvedValueOnce(null);
    const missing = await tableOrReply("abc123def456");
    expect("response" in missing && missing.response.status).toBe(404);

    resolve.mockClear();
    const malformed = await tableOrReply("not-a-token");
    expect("response" in malformed && malformed.response.status).toBe(404);
    expect(resolve).not.toHaveBeenCalled(); // junk never costs a lookup

    resolve.mockRejectedValueOnce(new Error("connection timeout"));
    const failed = await tableOrReply("abc123def456");
    expect("response" in failed && failed.response.status).toBe(503);
    expect("response" in failed && (await failed.response.json())).toEqual({ ok: false, reason: "unavailable" });

    vi.doUnmock("@/lib/actions/table/actions");
  });
});

describe("the guest error page", () => {
  it("says something went wrong in plain words, with a Try again button", async () => {
    const { default: MenuError } = await import("@/components/customer-menu/MenuError");
    const html = renderToStaticMarkup(createElement(MenuError, { error: new Error("boom"), retry: () => {} }));

    expect(html).toContain("Something went wrong");
    expect(html).toContain("Try again");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("boom"); // nothing technical for a guest
  });

  it("is the error page of both guest routes", async () => {
    const shared = await import("@/components/customer-menu/MenuError");
    const table = await import("@/app/t/[token]/error");
    const restaurant = await import("@/app/menu/[businessId]/error");
    expect(table.default).toBe(shared.default);
    expect(restaurant.default).toBe(shared.default);
  });
});
