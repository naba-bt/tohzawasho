import { beforeEach, describe, expect, it, vi } from "vitest";

// Changing your own password signs out your other devices (but not this one); changing only
// the email must leave every session alone.

const state = vi.hoisted(() => ({
  user: { id: "user-1", email: "owner@example.com" } as { id: string; email: string } | null,
  updateRows: [{ id: "user-1", email: "owner@example.com" }] as unknown[],
  destroyOther: vi.fn(async () => {}),
}));

vi.mock("@/lib/auth/session", () => ({
  destroyAllSessions: vi.fn(),
  destroyOtherSessions: state.destroyOther,
  destroySession: vi.fn(),
  getSessionUser: vi.fn(async () => state.user),
  hashPassword: vi.fn(async (password: string) => `hash:${password}`),
  authenticate: vi.fn(),
  createSession: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  pool: {
    // the role lookup that decides whether a password may be set at all, then the update itself
    query: vi.fn(async (sql: string) => ({ rows: /SELECT role FROM user_profiles/.test(sql) ? [{ role: "waiter" }] : state.updateRows })),
  },
}));

import { createDbClient } from "@/lib/db/pgrest";

beforeEach(() => {
  state.user = { id: "user-1", email: "owner@example.com" };
  state.updateRows = [{ id: "user-1", email: "owner@example.com" }];
  state.destroyOther.mockClear();
});

describe("auth.updateUser", () => {
  it("ends the other sessions after a password change", async () => {
    const { error } = await createDbClient().auth.updateUser({ password: "new-password" });

    expect(error).toBeNull();
    expect(state.destroyOther).toHaveBeenCalledWith("user-1");
  });

  it("leaves sessions alone when only the email changes", async () => {
    await createDbClient().auth.updateUser({ email: "new@example.com" });

    expect(state.destroyOther).not.toHaveBeenCalled();
  });

  it("keeps the sessions when the password update fails", async () => {
    state.updateRows = [];

    const { error } = await createDbClient().auth.updateUser({ password: "new-password" });

    expect(error).not.toBeNull();
    expect(state.destroyOther).not.toHaveBeenCalled();
  });

  it("does nothing without a session", async () => {
    state.user = null;

    const { error } = await createDbClient().auth.updateUser({ password: "new-password" });

    expect(error).not.toBeNull();
    expect(state.destroyOther).not.toHaveBeenCalled();
  });
});
