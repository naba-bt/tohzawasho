import { beforeEach, describe, expect, it, vi } from "vitest";

// An owner manages the staff of THEIR OWN restaurant only. The employee id comes from the browser, so each
// action must check that the id belongs to the signed-in owner's business BEFORE it changes anything.
//
// updateWaiterUsername used to change the account's login email first (auth.admin.updateUserById) and only
// then run a profile update scoped to the owner's business, which matched no row for a foreign id: the foreign
// user's login was already overwritten. These tests pin that every employee action refuses a foreign id,
// an owner's id and an unknown id without touching the login of the person it names.
// The database is a small in-memory fake.

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  ownerPasswordOk: true,
  tables: {} as Record<string, Row[]>,
  logins: {} as Record<string, { email?: string; password?: string }>,
  adminCalls: [] as string[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  authenticate: vi.fn(async () => (state.ownerPasswordOk ? { id: "owner-a" } : null)),
}));
vi.mock("@/lib/supabase/server", () => {
  const makeQuery = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let patch: Row | null = null;
    const rows = () => (state.tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
    const query: Record<string, unknown> = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return query;
      },
      neq: (column: string, value: unknown) => {
        filters.push((row) => row[column] !== value);
        return query;
      },
      update: (values: Row) => {
        patch = values;
        return query;
      },
      single: async () => {
        const row = rows()[0];
        return row ? { data: { ...row }, error: null } : { data: null, error: { message: "no rows" } };
      },
      maybeSingle: async () => ({ data: rows()[0] ? { ...rows()[0] } : null, error: null }),
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
        if (patch) rows().forEach((row) => Object.assign(row, patch));
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      },
    };
    return query;
  };
  const client = {
    auth: {
      getUser: async () => ({ data: { user: { id: "owner-a", email: "owner-a@example.test" } } }),
    },
    from: (table: string) => makeQuery(table),
  };
  const admin = {
    from: (table: string) => makeQuery(table),
    auth: {
      admin: {
        updateUserById: async (id: string, attrs: { email?: string; password?: string }) => {
          state.adminCalls.push(`updateUserById ${id}`);
          state.logins[id] = { ...state.logins[id], ...attrs };
          return { error: null };
        },
        deleteUser: async (id: string) => {
          state.adminCalls.push(`deleteUser ${id}`);
          return { error: null };
        },
      },
    },
  };
  return { createSupabaseServerClient: async () => client, supabaseAdmin: admin };
});

import {
  deleteWaiter,
  updateWaiterPassword,
  updateWaiterUsername,
} from "@/lib/actions/employee/actions";

const OWN_WAITER = "waiter-a";
const OTHER_WAITER = "waiter-b"; // works for restaurant B
const OTHER_OWNER = "owner-b"; // the owner of restaurant B
const PLATFORM = "super-1";

beforeEach(() => {
  state.ownerPasswordOk = true;
  state.adminCalls = [];
  state.logins = {
    [OWN_WAITER]: { email: "old_a@tzs.internal" },
    [OTHER_WAITER]: { email: "old_b@tzs.internal" },
    [OTHER_OWNER]: { email: "owner-b@example.test" },
    [PLATFORM]: { email: "admin@example.test" },
  };
  state.tables = {
    business_information: [
      { id: "biz-a", user_id: "owner-a" },
      { id: "biz-b", user_id: OTHER_OWNER },
    ],
    user_profiles: [
      { id: "owner-a", role: "restaurant-owner", employer_business_id: null, username: null },
      { id: OWN_WAITER, role: "waiter", employer_business_id: "biz-a", username: "old_a" },
      { id: "waiter-a2", role: "waiter", employer_business_id: "biz-a", username: "taken_name" },
      { id: OTHER_OWNER, role: "restaurant-owner", employer_business_id: null, username: null },
      { id: OTHER_WAITER, role: "waiter", employer_business_id: "biz-b", username: "old_b" },
      { id: PLATFORM, role: "super-admin", employer_business_id: null, username: null },
    ],
  };
});

const profile = (id: string) => state.tables.user_profiles.find((row) => row.id === id);

describe("updateWaiterUsername", () => {
  it("renames the owner's own staff member: login email and profile together", async () => {
    const result = await updateWaiterUsername(OWN_WAITER, "New_Name", "owner-password");
    expect(result).toEqual({ success: true });
    expect(state.logins[OWN_WAITER].email).toBe("new_name@tzs.internal");
    expect(profile(OWN_WAITER)?.username).toBe("new_name");
  });

  it.each([
    ["another restaurant's staff member", OTHER_WAITER],
    ["another restaurant's owner", OTHER_OWNER],
    ["a platform account", PLATFORM],
    ["the owner's own id", "owner-a"],
    ["an id that does not exist", "no-such-user"],
  ])("refuses %s and changes no login", async (_label, targetId) => {
    const before = JSON.stringify(state.logins);
    const result = await updateWaiterUsername(targetId, "hijacked", "owner-password");
    expect(result.success).toBe(false);
    expect(state.adminCalls).toEqual([]);
    expect(JSON.stringify(state.logins)).toBe(before);
    expect(profile(OTHER_WAITER)?.username).toBe("old_b");
  });

  it("refuses a wrong owner password before changing anything", async () => {
    state.ownerPasswordOk = false;
    const result = await updateWaiterUsername(OWN_WAITER, "new_name", "wrong");
    expect(result).toEqual({ success: false, error: "Incorrect password" });
    expect(state.adminCalls).toEqual([]);
  });

  it("refuses a username that is not allowed or already taken, and changes no login", async () => {
    expect((await updateWaiterUsername(OWN_WAITER, "no spaces!", "owner-password")).success).toBe(false);
    expect((await updateWaiterUsername(OWN_WAITER, "taken_name", "owner-password")).success).toBe(false);
    expect(state.adminCalls).toEqual([]);
    expect(state.logins[OWN_WAITER].email).toBe("old_a@tzs.internal");
  });
});

describe("updateWaiterPassword", () => {
  it("resets the owner's own staff member", async () => {
    const result = await updateWaiterPassword(OWN_WAITER, "new-password", "owner-password");
    expect(result).toEqual({ success: true });
    expect(state.logins[OWN_WAITER].password).toBe("new-password");
  });

  it.each([
    ["another restaurant's staff member", OTHER_WAITER],
    ["another restaurant's owner", OTHER_OWNER],
    ["a platform account", PLATFORM],
  ])("refuses %s and changes no login", async (_label, targetId) => {
    const result = await updateWaiterPassword(targetId, "new-password", "owner-password");
    expect(result.success).toBe(false);
    expect(state.adminCalls).toEqual([]);
  });
});

describe("deleteWaiter", () => {
  it("deletes the owner's own staff member", async () => {
    expect(await deleteWaiter(OWN_WAITER)).toEqual({ success: true });
    expect(state.adminCalls).toEqual([`deleteUser ${OWN_WAITER}`]);
  });

  it.each([
    ["another restaurant's staff member", OTHER_WAITER],
    ["another restaurant's owner", OTHER_OWNER],
    ["a platform account", PLATFORM],
  ])("refuses %s and deletes nobody", async (_label, targetId) => {
    const result = await deleteWaiter(targetId);
    expect(result.success).toBe(false);
    expect(state.adminCalls).toEqual([]);
  });
});
