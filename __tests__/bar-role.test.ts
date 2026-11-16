import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The `bar` role exists in the code and the database, but owners cannot create bar accounts until
// BAR_ROLE_ENABLED is on (plan 14.9, D30: only once the release with role allowlists on every server
// action is live and is the rollback target). The switch is enforced in createWaiter, not only in the form.

const state = vi.hoisted(() => ({
  adminCalls: [] as string[],
  profiles: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ authenticate: vi.fn() }));
vi.mock("@/lib/supabase/server", () => {
  const rowsFor = (table: string) =>
    table === "user_profiles" ? { role: "restaurant-owner" } : { id: "biz-1" };
  const userClient = {
    auth: { getUser: async () => ({ data: { user: { id: "owner-1" } } }) },
    from(table: string) {
      const query = {
        select: () => query,
        eq: () => query,
        single: async () => ({ data: rowsFor(table), error: null }),
        maybeSingle: async () => ({ data: rowsFor(table), error: null }),
      };
      return query;
    },
  };
  const admin = {
    from(table: string) {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: null, error: null }),
        insert: async (values: Record<string, unknown>) => {
          state.adminCalls.push(`insert ${table}`);
          state.profiles.push(values);
          return { error: null };
        },
      };
      return query;
    },
    auth: {
      admin: {
        createUser: async () => {
          state.adminCalls.push("createUser");
          return { data: { user: { id: "new-user" } }, error: null };
        },
        deleteUser: async () => {
          state.adminCalls.push("deleteUser");
          return { error: null };
        },
      },
    },
  };
  return { createSupabaseServerClient: async () => userClient, supabaseAdmin: admin };
});

import { createWaiter } from "@/lib/actions/employee/actions";
import { creatableStaffRoles, isBarRoleEnabled } from "@/lib/auth/roles";
import { isStationRole } from "@/lib/types/order";

const create = (role: string) =>
  createWaiter({ username: "staff_one", password: "password123", role } as unknown as Parameters<
    typeof createWaiter
  >[0]);

beforeEach(() => {
  state.adminCalls = [];
  state.profiles = [];
});
afterEach(() => vi.unstubAllEnvs());

describe("the BAR_ROLE_ENABLED switch", () => {
  it("is off unless it is exactly 'true'", () => {
    vi.stubEnv("BAR_ROLE_ENABLED", "");
    expect(isBarRoleEnabled()).toBe(false);
    vi.stubEnv("BAR_ROLE_ENABLED", "1");
    expect(isBarRoleEnabled()).toBe(false);
    vi.stubEnv("BAR_ROLE_ENABLED", "TRUE");
    expect(isBarRoleEnabled()).toBe(false);
    vi.stubEnv("BAR_ROLE_ENABLED", "true");
    expect(isBarRoleEnabled()).toBe(true);
  });

  it("decides which roles an owner can create", () => {
    vi.stubEnv("BAR_ROLE_ENABLED", "");
    expect(creatableStaffRoles()).toEqual(["waiter", "kitchen"]);
    vi.stubEnv("BAR_ROLE_ENABLED", "true");
    expect(creatableStaffRoles()).toEqual(["waiter", "kitchen", "bar"]);
  });
});

describe("createWaiter", () => {
  it("refuses a bar account while the switch is off, and creates nothing", async () => {
    vi.stubEnv("BAR_ROLE_ENABLED", "");

    const result = await create("bar");

    expect(result).toEqual({ success: false, error: "Bar accounts are not available yet" });
    expect(state.adminCalls).toEqual([]);
  });

  it("creates a bar account once the switch is on", async () => {
    vi.stubEnv("BAR_ROLE_ENABLED", "true");

    const result = await create("bar");

    expect(result.success).toBe(true);
    expect(state.profiles[0]).toMatchObject({ role: "bar", username: "staff_one", employer_business_id: "biz-1" });
  });

  it("still creates waiter and kitchen accounts with the switch off", async () => {
    vi.stubEnv("BAR_ROLE_ENABLED", "");

    expect((await create("waiter")).success).toBe(true);
    expect((await create("kitchen")).success).toBe(true);
    expect(state.profiles.map((p) => p.role)).toEqual(["waiter", "kitchen"]);
  });

  it("refuses a role that is not a staff role, with the switch on or off", async () => {
    for (const flag of ["", "true"]) {
      vi.stubEnv("BAR_ROLE_ENABLED", flag);
      for (const role of ["restaurant-owner", "super-admin", "admin", ""]) {
        const result = await create(role);
        expect(result).toEqual({ success: false, error: "Choose a valid role for this account" });
      }
    }
    expect(state.adminCalls).toEqual([]);
  });
});

describe("isStationRole", () => {
  it("is true for kitchen and bar only", () => {
    expect(isStationRole("kitchen")).toBe(true);
    expect(isStationRole("bar")).toBe(true);
    for (const role of ["waiter", "restaurant-owner", "super-admin", "", null, undefined]) {
      expect(isStationRole(role)).toBe(false);
    }
  });
});
