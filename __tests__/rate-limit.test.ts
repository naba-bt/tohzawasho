import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rows: [] as { created_at: string }[],
  calls: [] as { text: string; params?: unknown[] }[],
}));

vi.mock("@/lib/db", () => ({
  query: vi.fn(async (text: string, params?: unknown[]) => {
    state.calls.push({ text, params });
    return text.startsWith("SELECT") ? state.rows : [];
  }),
  queryOne: vi.fn(async () => null),
}));

import {
  clearAttempts,
  clientIp,
  recordAttempt,
  retryAfterSeconds,
} from "@/lib/auth/rate-limit";

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

beforeEach(() => {
  state.rows = [];
  state.calls = [];
});

describe("retryAfterSeconds", () => {
  it("is 0 while under the limit", async () => {
    state.rows = [{ created_at: minutesAgo(1) }, { created_at: minutesAgo(2) }];
    expect(await retryAfterSeconds("login_account", "a@b.c")).toBe(0);
  });

  it("is positive once the limit is reached, and lifts when the oldest counted attempt ages out", async () => {
    // login_account allows 5 failures per 15 minutes; the oldest of the last 5 was 10 minutes ago.
    state.rows = [1, 2, 4, 6, 10].map((m) => ({ created_at: minutesAgo(m) }));

    const seconds = await retryAfterSeconds("login_account", "a@b.c");

    expect(seconds).toBeGreaterThan(4 * 60);
    expect(seconds).toBeLessThanOrEqual(5 * 60);
  });

  it("queries by kind and key, so an account and an IP are limited separately", async () => {
    await retryAfterSeconds("login_ip", "1.2.3.4");
    expect(state.calls[0].params?.slice(0, 2)).toEqual(["login_ip", "1.2.3.4"]);
  });
});

describe("recording and clearing", () => {
  it("records an attempt for a kind and key", async () => {
    await recordAttempt("reset_account", "a@b.c");
    expect(state.calls[0].params).toEqual(["reset_account", "a@b.c"]);
  });

  it("clears only the given kind and key", async () => {
    await clearAttempts("login_account", "a@b.c");
    expect(state.calls[0].text).toContain("DELETE");
    expect(state.calls[0].params).toEqual(["login_account", "a@b.c"]);
  });
});

describe("clientIp", () => {
  it("uses the first forwarded address", () => {
    const headers = new Headers({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" });
    expect(clientIp(headers)).toBe("9.9.9.9");
  });

  it("falls back to x-real-ip, then unknown", () => {
    expect(clientIp(new Headers({ "x-real-ip": "8.8.8.8" }))).toBe("8.8.8.8");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});
