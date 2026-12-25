import { createHash } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A password change must sign out the user's other devices but not the current one, the
// housekeeping endpoint must not be callable by anyone, and an open order stream must end once
// its session does.

const state = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  statements: [] as { sql: string; params?: unknown[] }[],
  deleted: [] as unknown[][],
  sessionValid: true,
  dbDown: false,
  unsubscribed: 0,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === "tzs_session" && state.cookie ? { value: state.cookie } : undefined,
  })),
}));

vi.mock("@/lib/db", () => ({
  query: vi.fn(async (sql: string, params?: unknown[]) => {
    state.statements.push({ sql, params });
    return state.deleted.shift() ?? [];
  }),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes("FROM sessions")) {
      if (state.dbDown) throw new Error("connection refused");
      return state.sessionValid ? { id: "user-1", email: "owner@example.com" } : null;
    }
    return { id: "biz-1" };
  }),
}));

// Who the stream's guard says is asking: a signed-in owner while the session is valid.
vi.mock("@/lib/auth/roles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/roles")>()),
  holdsPermission: vi.fn(async () => Boolean(state.cookie) && state.sessionValid),
  requirePermission: vi.fn(async () =>
    state.cookie && state.sessionValid
      ? { ok: true, userId: "user-1", businessId: "biz-1", role: "restaurant-owner" }
      : { ok: false, error: "User not authenticated" },
  ),
}));

vi.mock("@/lib/realtime/orderChanges", () => ({
  subscribeToOrderChanges: vi.fn(() => () => {
    state.unsubscribed += 1;
  }),
}));

const cleanupExpiredTokens = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/services/password-reset", () => ({
  default: { cleanupExpiredTokens },
}));

import {
  destroyOtherSessions,
  pruneStaleAuthData,
} from "@/lib/auth/session";
import {
  GET as cleanupHealth,
  POST as cleanup,
} from "@/app/api/auth/cleanup-expired-tokens/route";
import { GET as openStream } from "@/app/api/orders/stream/route";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

beforeEach(() => {
  state.cookie = "current-token";
  state.statements = [];
  state.deleted = [];
  state.sessionValid = true;
  state.dbDown = false;
  state.unsubscribed = 0;
  cleanupExpiredTokens.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("destroyOtherSessions", () => {
  it("deletes the user's other sessions and keeps the current one", async () => {
    await destroyOtherSessions("user-1");

    expect(state.statements).toHaveLength(1);
    const { sql, params } = state.statements[0];
    expect(sql).toContain("DELETE FROM sessions");
    expect(sql).toContain("token_hash <> $2");
    expect(params).toEqual(["user-1", sha256("current-token")]);
  });

  it("deletes every session when there is no current cookie", async () => {
    state.cookie = undefined;

    await destroyOtherSessions("user-1");

    expect(state.statements[0].sql).not.toContain("token_hash");
    expect(state.statements[0].params).toEqual(["user-1"]);
  });
});

describe("pruneStaleAuthData", () => {
  it("removes expired sessions and old attempts and reports the counts", async () => {
    state.deleted = [[{}, {}, {}], [{}]];

    expect(await pruneStaleAuthData()).toEqual({ sessions: 3, attempts: 1 });
    expect(state.statements[0].sql).toContain("expires_at <= now()");
    expect(state.statements[1].sql).toContain("auth_attempts");
  });
});

describe("cleanup endpoint", () => {
  const post = (authorization?: string) =>
    cleanup(
      new Request("http://localhost/api/auth/cleanup-expired-tokens", {
        method: "POST",
        headers: authorization ? { authorization } : {},
      }),
    );

  it("refuses every call while no CRON_SECRET is configured", async () => {
    vi.stubEnv("CRON_SECRET", "");

    expect((await post("Bearer ")).status).toBe(401);
    expect((await post()).status).toBe(401);
    expect(cleanupExpiredTokens).not.toHaveBeenCalled();
  });

  it("rejects a missing or wrong secret", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");

    expect((await post()).status).toBe(401);
    expect((await post("Bearer nope")).status).toBe(401);
    expect((await post("Bearer s3cret-but-longer")).status).toBe(401);
    expect(cleanupExpiredTokens).not.toHaveBeenCalled();
    expect(state.statements).toHaveLength(0);
  });

  it("cleans up tokens, sessions and attempts with the right secret", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    state.deleted = [[{}, {}], []];

    const response = await post("Bearer s3cret");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.pruned).toEqual({ sessions: 2, attempts: 0 });
    expect(cleanupExpiredTokens).toHaveBeenCalledOnce();
  });

  it("keeps the unauthenticated health check", async () => {
    expect((await cleanupHealth()).status).toBe(200);
  });
});

describe("order stream", () => {
  it("is refused without a valid session", async () => {
    state.cookie = undefined;
    expect((await openStream(new Request("http://localhost/api/orders/stream"))).status).toBe(401);

    state.cookie = "current-token";
    state.sessionValid = false;
    expect((await openStream(new Request("http://localhost/api/orders/stream"))).status).toBe(401);
  });

  it("ends when the session stops being valid", async () => {
    vi.useFakeTimers();
    const response = await openStream(new Request("http://localhost/api/orders/stream"));
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("connected");

    // Still valid: a keepalive goes out and the stream stays open
    await vi.advanceTimersByTimeAsync(15000);
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("keepalive");
    expect(state.unsubscribed).toBe(0);

    // Logged out, suspended or password changed: the next tick closes it
    state.sessionValid = false;
    await vi.advanceTimersByTimeAsync(15000);
    expect((await reader.read()).done).toBe(true);
    expect(state.unsubscribed).toBe(1);
  });

  it("does not drop the stream on a database error", async () => {
    vi.useFakeTimers();
    const response = await openStream(new Request("http://localhost/api/orders/stream"));
    const reader = response.body!.getReader();
    await reader.read();

    state.dbDown = true;
    await vi.advanceTimersByTimeAsync(15000);

    expect(new TextDecoder().decode((await reader.read()).value)).toContain("keepalive");
    expect(state.unsubscribed).toBe(0);
  });
});
