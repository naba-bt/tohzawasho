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
});
