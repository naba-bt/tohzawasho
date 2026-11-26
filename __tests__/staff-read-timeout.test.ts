import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STAFF_READ_TIMEOUT_MS, answerOrder, nextRefreshState, readStaff, type RefreshState } from "@/lib/client/staff-read";
import { ACTION_WAIT_MS, attempt, isStaleBuild, resetStaleBuildForTests } from "@/lib/client/stale-build";

// A staff screen's refresh that never answers (audit F14, issue #128) must not hold the screen's taps behind it. Server
// Actions are queued one at a time per page and cannot be abandoned, so the refreshes are plain fetches with a time limit
// and the taps give up waiting after a while.

const hangingFetch = () =>
  vi.fn((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
  );

describe("readStaff", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("gives up on a refresh that never answers, exactly at the limit, and says it was a timeout", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const answer = readStaff("/api/staff/station-queue?station=kitchen");
    let settled = false;
    void answer.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(STAFF_READ_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toEqual({ ok: false, reason: "timeout" });
  });

  it("gives up on an answer whose body never finishes arriving", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: () => new Promise(() => {}) }) as unknown as Response));
    const answer = readStaff("/api/staff/session-board", 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await answer).toEqual({ ok: false, reason: "timeout" });
  });

  it("returns what the server answered, and leaves no timer running", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, tables: [] }), { status: 200 })));
    expect(await readStaff("/api/staff/order-page")).toEqual({ ok: true, value: { success: true, tables: [] } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is not a timeout when the connection fails at once, or the server answers with an error page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await readStaff("/api/staff/order-page")).toEqual({ ok: false, reason: "unavailable" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Bad gateway</html>", { status: 502 })));
    expect(await readStaff("/api/staff/order-page")).toEqual({ ok: false, reason: "unavailable" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>not json</html>", { status: 200 })));
    expect(await readStaff("/api/staff/order-page")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("asks the server afresh every time (no cache) and can be aborted", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await readStaff("/api/staff/order-page");
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("attempt with a time limit (a tap's Server Action)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    resetStaleBuildForTests();
  });

  it("stops waiting for a call that never answers, and is not the old-build case", async () => {
    const answer = attempt(() => new Promise<string>(() => {}), ACTION_WAIT_MS);
    await vi.advanceTimersByTimeAsync(ACTION_WAIT_MS);
    expect(await answer).toMatchObject({ ok: false, stale: false });
    expect(isStaleBuild()).toBe(false);
  });

  it("passes a call that answers in time, with no timer left behind", async () => {
    const answer = await attempt(async () => 42, ACTION_WAIT_MS);
    expect(answer).toEqual({ ok: true, value: 42 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not leave an unhandled rejection when the call fails after the wait ended", async () => {
    let fail: (e: Error) => void = () => {};
    const answer = attempt(() => new Promise<string>((_, reject) => (fail = reject)), 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await answer).toMatchObject({ ok: false });
    fail(new Error("late"));
    await vi.advanceTimersByTimeAsync(0);
  });

  it("without a limit it waits for the call, as before", async () => {
    let done: (v: string) => void = () => {};
    const answer = attempt(() => new Promise<string>((resolve) => (done = resolve)));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    done("late but fine");
    expect(await answer).toEqual({ ok: true, value: "late but fine" });
  });
});

describe("answerOrder (which refresh answers may change the screen)", () => {
  it("drops an older answer that arrives after a newer one was shown", () => {
    const order = answerOrder();
    const first = order.issue();
    const second = order.issue();
    expect(order.settle(second, true)).toBe(true);
    expect(order.settle(first, true)).toBe(false);
  });

  it("lets a refresh that never answered say so, even though newer refreshes were started after it", () => {
    const order = answerOrder();
    const first = order.issue();
    order.issue(); // a newer poll, also stuck
    expect(order.settle(first, false)).toBe(true); // first gives up: nothing newer has been shown
  });

  it("does not let an old failure overwrite a newer answer that was shown", () => {
    const order = answerOrder();
    const first = order.issue();
    const second = order.issue();
    order.settle(second, true);
    expect(order.settle(first, false)).toBe(false);
  });

  it("shows answers in order when they come in order", () => {
    const order = answerOrder();
    const a = order.issue();
    expect(order.settle(a, true)).toBe(true);
    const b = order.issue();
    expect(order.settle(b, true)).toBe(true);
  });
});

describe("nextRefreshState (a failed refresh must not replace a page that is showing data)", () => {
  const fresh: RefreshState = { loaded: false, fatal: null, warning: null };
  const loaded: RefreshState = { loaded: true, fatal: null, warning: null };
  const timeout = { ok: false as const, message: "Can't reach the server." };

  it("before any data has loaded, a failure is the page's error", () => {
    expect(nextRefreshState(fresh, timeout)).toEqual({ loaded: false, fatal: "Can't reach the server.", warning: null });
  });

  it("once data is on screen, a failure is only a warning, so what staff are typing below it stays mounted", () => {
    const next = nextRefreshState(loaded, timeout);
    expect(next.fatal).toBeNull();
    expect(next.warning).toBe("Can't reach the server.");
    expect(next.loaded).toBe(true);
  });

  it("stays a warning through any number of failures, and clears on the next good refresh", () => {
    let state = loaded;
    for (let i = 0; i < 3; i++) state = nextRefreshState(state, timeout);
    expect(state.fatal).toBeNull();
    expect(nextRefreshState(state, { ok: true })).toEqual({ loaded: true, fatal: null, warning: null });
  });

  it("a good first load clears the page's error", () => {
    const failed = nextRefreshState(fresh, timeout);
    expect(nextRefreshState(failed, { ok: true })).toEqual({ loaded: true, fatal: null, warning: null });
  });
});
