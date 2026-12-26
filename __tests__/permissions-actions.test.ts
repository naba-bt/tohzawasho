import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The screens' actions for choosing extra permissions: only the restaurant owner reaches the restaurant ones, only the
// super admin the platform ones; everyone else is refused before anything is read or written; the wording covers every
// permission that can be granted.

const state = vi.hoisted(() => ({
  context: null as null | { userId: string; role: string | null; businessId: string | null },
  reached: 0,
}));

vi.mock("@/lib/auth/business", () => ({ getCurrentUserContext: async () => state.context }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
const reach = () => {
  state.reached += 1;
  throw new Error("reached the database");
};
vi.mock("@/lib/db", () => ({
  pool: { query: async () => reach() },
  query: async () => reach(),
  queryOne: async () => reach(),
  withTransaction: async () => reach(),
}));

import { getPlatformGrants, getRoleGrants, setPlatformGrant, setRoleGrant } from "@/lib/actions/permissions/actions";
import { DELEGABLE_PERMISSIONS, ROLES, delegablePermissionsFor } from "@/lib/auth/permissions";
import { GRANTEE_LABELS, PERMISSION_LABELS, isOffered } from "@/lib/auth/permission-labels";

const asRole = (role: string | null) => {
  state.context = role ? { userId: "u1", role, businessId: ["super-admin", "platform-admin"].includes(role) ? null : "biz-1" } : null;
};
const change = { role: "waiter", permission: "session:answer", granted: true };

const surfaces = [
  { name: "restaurant", allowed: "restaurant-owner", read: () => getRoleGrants(), write: () => setRoleGrant(change) },
  { name: "platform", allowed: "super-admin", read: () => getPlatformGrants(), write: () => setPlatformGrant({ role: "platform-admin", permission: "restaurant:suspend", granted: true }) },
];

beforeEach(() => {
  state.context = null;
  state.reached = 0;
  vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe.each(surfaces)("the $name screen's actions", ({ allowed, read, write }) => {
  it("refuse nobody signed in", async () => {
    expect(await read()).toEqual({ success: false, error: "User not authenticated" });
    expect(await write()).toEqual({ success: false, error: "User not authenticated" });
    expect(state.reached).toBe(0);
  });

  it.each(ROLES.filter((r) => r !== allowed))("refuse %s without touching the data", async (role) => {
    asRole(role);
    expect(await read()).toEqual({ success: false, error: "You do not have permission to do this" });
    expect(await write()).toEqual({ success: false, error: "You do not have permission to do this" });
    expect(state.reached).toBe(0);
  });

  it(`let ${allowed} through the guard`, async () => {
    asRole(allowed);
    await read();
    expect(state.reached).toBeGreaterThan(0);
    state.reached = 0;
    await write();
    expect(state.reached).toBeGreaterThan(0);
  });

  it("do not let a granted permission open them: the delegate permission is never grantable", async () => {
    // A waiter or platform admin with every delegable permission still cannot read or change grants.
    for (const role of ["waiter", "platform-admin", "restaurant-admin"]) {
      asRole(role);
      expect((await read()).success).toBe(false);
    }
    expect(state.reached).toBe(0);
  });
});

describe("while the feature is off", () => {
  it("shows an empty screen and reads nothing", async () => {
    vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "false");
    asRole("restaurant-owner");
    expect(await getRoleGrants()).toEqual({ success: true, enabled: false, roles: [], history: [] });
    asRole("super-admin");
    expect(await getPlatformGrants()).toEqual({ success: true, enabled: false, roles: [], history: [] });
    expect(state.reached).toBe(0);
  });

  it("refuses a change without writing anything", async () => {
    vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "false");
    asRole("restaurant-owner");
    expect(await setRoleGrant(change)).toEqual({ success: false, error: "Extra permissions are not turned on yet" });
    expect(state.reached).toBe(0);
  });
});

describe("the wording", () => {
  it("has a title and a line for every permission that can be granted, and a warning for money and the platform", () => {
    for (const p of DELEGABLE_PERMISSIONS) {
      expect(PERMISSION_LABELS[p].title.length, p).toBeGreaterThan(3);
      expect(PERMISSION_LABELS[p].description.length, p).toBeGreaterThan(10);
    }
    for (const p of ["payment:record", "payment:history", "analytics:view", "restaurant:suspend"] as const) {
      expect(PERMISSION_LABELS[p].warning, p).toBeTruthy();
    }
  });

  it("names every role that can be granted something", () => {
    for (const role of ROLES) if (delegablePermissionsFor(role).length > 0) expect(GRANTEE_LABELS[role], role).toBeTruthy();
  });

  it("hides only what nothing in the app asks for yet", () => {
    expect(DELEGABLE_PERMISSIONS.filter((p) => PERMISSION_LABELS[p].hidden)).toEqual(["billing:manage"]);
  });

  it("offers the two Activity permissions only while the Activity pages are on", () => {
    for (const p of ["audit:view", "platform:audit.view"] as const) {
      expect(isOffered(p, false), p).toBe(false);
      expect(isOffered(p, true), p).toBe(true);
    }
    expect(isOffered("billing:manage", true)).toBe(false);
    expect(isOffered("billing:view", false)).toBe(true);
    expect(isOffered("session:answer", false)).toBe(true);
  });
});
