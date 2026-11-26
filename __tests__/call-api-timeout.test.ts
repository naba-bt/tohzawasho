import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUEST_TIMEOUT_MS, callApi, explain } from "@/components/customer-menu/tableSessionApi";

// A request that never answers (audit F12, issue #121) must not hold the screen, or the guest's later changes behind it.

// A fetch that never answers on its own, and fails the way a real one does when it is aborted.
const hangingFetch = () =>
  vi.fn((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
  );

describe("callApi", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("gives up on a request that never answers, and says so as a timeout (status 0, like a lost connection)", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const answer = callApi("/api/table-session", "GET");
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    let settled = false;
    void answer.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false); // still waiting just before the limit
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toEqual({ ok: false, status: 0, reason: "timeout" });
  });

  it("gives up on an answer whose body never finishes arriving", async () => {
    const response = { ok: true, status: 200, json: () => new Promise(() => {}) } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn(async () => response));
    const answer = callApi("/api/table-session/basket", "POST", { a: 1 }, "T1", 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await answer).toEqual({ ok: false, status: 0, reason: "timeout" });
  });

  it("does not time out an answer that came in time, and leaves no timer running", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, view: { state: "none" } }), { status: 200 })));
    const answer = await callApi("/api/table-session", "GET", undefined, "T1");
    expect(answer).toMatchObject({ ok: true, status: 200, view: { state: "none" } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still reports a connection that fails at once as unavailable, not a timeout", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await callApi("/api/table-session", "GET")).toEqual({ ok: false, status: 0, reason: "unavailable" });
  });

  it("passes the abort signal and the table header to fetch", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await callApi("/api/x", "PATCH", { delta: 1 }, "T9");
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toMatchObject({ "X-Table-Id": "T9", "Content-Type": "application/json" });
  });

  it("has plain words for a timeout", () => {
    expect(explain("timeout")).toMatch(/taking too long/);
    expect(explain("timeout")).not.toMatch(/went wrong/);
  });
});
