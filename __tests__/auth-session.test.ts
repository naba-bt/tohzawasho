import bcrypt from "bcryptjs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Session lookups must only accept approved accounts, and the dummy hash used for unknown
// usernames must be a real bcrypt hash: a malformed one makes bcrypt return at once, so an
// attacker could tell unknown accounts from known ones by response time.

const state = vi.hoisted(() => ({
  statements: [] as string[],
  row: null as Record<string, unknown> | null,
}));

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/db", () => ({
  query: vi.fn(async () => []),
  queryOne: vi.fn(async (text: string) => {
    state.statements.push(text);
    return state.row;
  }),
}));

import {
  DUMMY_PASSWORD_HASH,
  authenticate,
  getContextByToken,
  getUserByToken,
} from "@/lib/auth/session";

beforeEach(() => {
  state.statements = [];
  state.row = null;
});

describe("session lookups", () => {
  it("only return approved accounts", async () => {
    await getUserByToken("token");
    await getContextByToken("token");

    expect(state.statements).toHaveLength(2);
    for (const sql of state.statements) {
      expect(sql).toContain("p.status = 'approved'");
    }
  });
});

describe("authenticate", () => {
  it("uses a valid 60-character bcrypt hash as the dummy", () => {
    expect(DUMMY_PASSWORD_HASH).toHaveLength(60);
    expect(bcrypt.getRounds(DUMMY_PASSWORD_HASH)).toBe(10);
  });

  it("does the full bcrypt work for an unknown account, and rejects it", async () => {
    const compare = vi.spyOn(bcrypt, "compare");

    expect(await authenticate("nobody@example.com", "whatever")).toBeNull();
    expect(compare).toHaveBeenCalledWith("whatever", DUMMY_PASSWORD_HASH);

    compare.mockRestore();
  });

  // An account with no password (it signs in with Google only) has a NULL hash. The old code compared the typed
  // password with the dummy hash for it and returned the user whenever that matched: so the dummy password,
  // which is in the source, would have opened every Google-only account.
  it("never signs in an account with no password, not even with the dummy hash's own password", async () => {
    state.row = { id: "u1", email: "g@example.com", password_hash: null, role: "restaurant-owner" };
    const compare = vi.spyOn(bcrypt, "compare");

    expect(await authenticate("g@example.com", "not-a-real-password")).toBeNull();
    expect(await authenticate("g@example.com", "")).toBeNull();
    // still does the bcrypt work, so it costs what any other failure costs
    expect(compare).toHaveBeenCalledWith("not-a-real-password", DUMMY_PASSWORD_HASH);

    compare.mockRestore();
  });

  it("still signs in an account whose password matches", async () => {
    state.row = { id: "u2", email: "p@example.com", password_hash: bcrypt.hashSync("right-one", 4), role: "waiter" };
    expect(await authenticate("p@example.com", "right-one")).toEqual({ id: "u2", email: "p@example.com" });
    expect(await authenticate("p@example.com", "wrong-one")).toBeNull();
  });
});
