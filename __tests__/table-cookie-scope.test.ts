import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ pool: {}, withTransaction: vi.fn() }));
vi.mock("@/lib/sessions/service", () => ({ devicesByTokens: lookup, resolveMember: vi.fn() }));
vi.mock("@/lib/actions/table/actions", () => ({ resolveTableToken: vi.fn() }));

import { fromResult, tableCookie } from "@/lib/sessions/http";
import { hashTableToken } from "@/lib/sessions/token";
import { callApi } from "@/components/customer-menu/tableSessionApi";

const A = "33333333-1111-0000-0000-000000000001";
const B = "33333333-1111-0000-0000-000000000002";
const request = (table?: string, cookies = "tzs_table=legacy", stream = false) =>
  new NextRequest(`http://localhost/api/table-session${stream ? `/stream?tableId=${table}` : ""}`, {
    headers: { cookie: cookies, ...(!stream && table ? { "X-Table-Id": table } : {}) },
  });

afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

// The lookup takes every token the phone holds at once. `of` says which device is behind each.
const devices = (of: (token: string) => { table_id: string; role?: string }) =>
  lookup.mockImplementation(async (_db, tokens: string[]) => tokens.map((token) => ({ ...of(token), token_hash: hashTableToken(token), live: true })));

describe("table identity isolation", () => {
  it.each(["captain", "member", "visitor", "removed"])("never restores a legacy %s on another table", async (role) => {
    devices(() => ({ table_id: A, role }));
    expect(await tableCookie(request(B))).toBeUndefined();
    expect(await tableCookie(request(A))).toBe("legacy");
  });

  it("selects each tab's own cookie, including the realtime stream", async () => {
    devices((token) => ({ table_id: token === "a" ? A : B }));
    const cookies = `tzs_table=legacy; tzs_table_${A}=a; tzs_table_${B}=b`;
    expect(await tableCookie(request(A, cookies))).toBe("a");
    expect(await tableCookie(request(B, cookies))).toBe("b");
    expect(await tableCookie(request(A, cookies, true))).toBe("a");
  });

  it("rejects a mismatched scoped credential and invalid table selector", async () => {
    devices(() => ({ table_id: A }));
    expect(await tableCookie(request(B, `tzs_table_${B}=wrong`))).toBeUndefined();
    expect(await tableCookie(request("invalid"))).toBeUndefined();
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("writes the new identity without replacing another table's cookie", () => {
    const result = fromResult({ ok: true, token: "new-token" }, B);
    expect(result.cookies.get(`tzs_table_${B}`)?.value).toBe("new-token");
    expect(result.cookies.get("tzs_table")).toBeUndefined();
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(result.cookies.get(`tzs_table_${B}`)?.httpOnly).toBe(true);
  });

  it("sends the on-screen table for reads and mutations", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    await callApi("/api/table-session", "GET", undefined, A);
    await callApi("/api/table-session/send", "POST", { rows: [] }, B);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: "no-store", headers: { "X-Table-Id": A } });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ headers: { "X-Table-Id": B, "Content-Type": "application/json" } });
  });
});
