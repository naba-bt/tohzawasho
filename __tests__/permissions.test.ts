import { describe, expect, it, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  ctx: null as null | { userId: string; role: string | null; businessId: string | null },
}));

vi.mock("@/lib/auth/business", () => ({
  getCurrentUserContext: vi.fn(async () => state.ctx),
}));

import {
  can,
  canWith,
  DELEGABLE,
  canManageRole,
  isDelegable,
  creatableRolesFor,
  PERMISSION_ROLES,
  permissionsOf,
  ROLE_SCOPE,
  ROLES,
  type Permission,
  type Role,
} from "@/lib/auth/permissions";
import { FORBIDDEN_MESSAGE, requirePermission } from "@/lib/auth/roles";

const PERMISSIONS = Object.keys(PERMISSION_ROLES) as Permission[];
const roleSet = (p: Permission) => new Set<string>(PERMISSION_ROLES[p]);

describe("permission map", () => {
  it("names only real roles and gives every permission at least one role", () => {
    for (const p of PERMISSIONS) {
      expect(PERMISSION_ROLES[p].length, p).toBeGreaterThan(0);
      for (const r of PERMISSION_ROLES[p]) expect(ROLES, `${p} -> ${r}`).toContain(r);
    }
  });

  it("refuses an unknown, missing or unreadable role for every permission", () => {
    for (const p of PERMISSIONS) {
      expect(can(null, p)).toBe(false);
      expect(can(undefined, p)).toBe(false);
      expect(can("", p)).toBe(false);
      expect(can("owner", p)).toBe(false);
      expect(can("SUPER-ADMIN", p)).toBe(false);
    }
  });

  it("keeps platform and business permissions apart", () => {
    for (const p of PERMISSIONS) {
      const scopes = new Set([...PERMISSION_ROLES[p]].map((r) => ROLE_SCOPE[r as Role]));
      expect(scopes.size, `${p} mixes platform and business roles`).toBe(1);
    }
  });

  it("never lets anyone be granted adding a dish with a status (it skips the kitchen and changes the bill)", () => {
    for (const role of ROLES) expect(isDelegable(role, "order:add-with-status"), role).toBe(false);
    expect(can("waiter", "order:add-with-status")).toBe(false);
    expect(can("restaurant-owner", "order:add-with-status")).toBe(true);
  });

  it("matches what the existing guards allow today (owner and staff roles)", () => {
    const staff = (p: Permission) => [...roleSet(p)].filter((r) => ["restaurant-owner", "waiter", "kitchen", "bar"].includes(r)).sort();
    // OWNER_ONLY
    for (const p of ["menu:edit", "table:manage", "qr-card:edit", "settings:manage", "waiter-call:configure", "session:answer", "session:write-off", "payment:correct", "payment:combine", "payment:discount", "payment:record", "payment:history", "order:add-with-status"] as Permission[]) {
      expect(staff(p), p).toEqual(["restaurant-owner"]);
    }
    // OWNER_OR_WAITER
    for (const p of ["order:create", "order:edit", "order:serve", "waiter-call:answer"] as Permission[]) {
      expect(staff(p), p).toEqual(["restaurant-owner", "waiter"]);
    }
    // STATION_SCREEN_ROLES
    for (const p of ["station:view", "station:advance"] as Permission[]) {
      expect(staff(p), p).toEqual(["bar", "kitchen", "restaurant-owner"]);
    }
    // PUSH_ROLES and the staff attention route (STAFF)
    expect(staff("push:receive")).toEqual(["bar", "kitchen", "restaurant-owner", "waiter"]);
    // Bills are for owners and waiters only
    expect(staff("receipt:view")).toEqual(["restaurant-owner", "waiter"]);
  });

  it("gives kitchen and bar no money, menu, staff or settings access", () => {
    for (const r of ["kitchen", "bar"] as const) {
      for (const p of ["payment:record", "payment:history", "receipt:view", "menu:edit", "staff:manage", "settings:manage", "analytics:view"] as Permission[]) {
        expect(can(r, p), `${r} ${p}`).toBe(false);
      }
    }
  });

  it("gives a waiter no analytics, menu, staff or settings access", () => {
    for (const p of ["analytics:view", "menu:edit", "staff:manage", "settings:manage", "table:manage"] as Permission[]) {
      expect(can("waiter", p), p).toBe(false);
    }
  });
});

describe("sub admins", () => {
  it("restaurant admin holds every owner permission except managing admins, billing, finance settings, the account history, the activity and access logs reopening a closed day, the dashboard (analytics) and delegating permissions", () => {
    const owner = new Set(permissionsOf("restaurant-owner"));
    const admin = new Set(permissionsOf("restaurant-admin"));
    const missing = [...owner].filter((p) => !admin.has(p)).sort();
    expect(missing).toEqual(["access-log:view", "account-audit:view", "analytics:view", "audit:view", "billing:manage", "billing:view", "day:reopen", "finance-settings:manage", "permissions:delegate", "restaurant-admin:manage"]);
    expect([...admin].filter((p) => !owner.has(p))).toEqual([]);
  });

  it("platform admin cannot manage admins or suspend restaurants", () => {
    expect(can("platform-admin", "platform-admin:manage")).toBe(false);
    expect(can("platform-admin", "restaurant:suspend")).toBe(false);
    expect(can("platform-admin", "signup:review")).toBe(true);
  });

  it("platform roles have no restaurant permissions, restaurant roles no platform ones", () => {
    for (const p of PERMISSIONS) {
      for (const r of ROLES) {
        const platformPermission = ROLE_SCOPE[PERMISSION_ROLES[p][0] as Role] === "platform";
        if (can(r, p)) expect(ROLE_SCOPE[r] === "platform", `${r} ${p}`).toBe(platformPermission);
      }
    }
  });
});

describe("who may manage whom", () => {
  it("nobody manages their own level or above", () => {
    for (const actor of ROLES) {
      expect(canManageRole(actor, actor), `${actor} manages itself`).toBe(false);
    }
    expect(canManageRole("platform-admin", "super-admin")).toBe(false);
    expect(canManageRole("platform-admin", "platform-admin")).toBe(false);
    expect(canManageRole("restaurant-admin", "restaurant-owner")).toBe(false);
    expect(canManageRole("restaurant-admin", "restaurant-admin")).toBe(false);
  });

  it("an owner and a super admin may create exactly the roles below them", () => {
    expect(canManageRole("super-admin", "platform-admin")).toBe(true);
    expect(canManageRole("restaurant-owner", "restaurant-admin")).toBe(true);
    expect(canManageRole("restaurant-owner", "waiter")).toBe(true);
    expect(canManageRole("restaurant-admin", "waiter")).toBe(true);
    expect(canManageRole("restaurant-admin", "bar")).toBe(true);
  });

  it("never crosses between platform and restaurant, and staff manage nobody", () => {
    expect(canManageRole("super-admin", "waiter")).toBe(false);
    expect(canManageRole("super-admin", "restaurant-owner")).toBe(false);
    expect(canManageRole("restaurant-owner", "platform-admin")).toBe(false);
    for (const r of ["waiter", "kitchen", "bar"]) expect(creatableRolesFor(r)).toEqual([]);
  });

  it("refuses unknown roles", () => {
    expect(canManageRole(null, "waiter")).toBe(false);
    expect(canManageRole("restaurant-owner", "chef")).toBe(false);
  });

  it("keeps the admin roles off until ADMIN_ROLES_ENABLED is true, and bar until BAR_ROLE_ENABLED is", () => {
    vi.stubEnv("ADMIN_ROLES_ENABLED", "");
    vi.stubEnv("BAR_ROLE_ENABLED", "");
    expect(creatableRolesFor("restaurant-owner")).toEqual(["waiter", "kitchen"]);
    expect(creatableRolesFor("super-admin")).toEqual([]);
    vi.stubEnv("ADMIN_ROLES_ENABLED", "true");
    vi.stubEnv("BAR_ROLE_ENABLED", "true");
    expect(creatableRolesFor("restaurant-owner")).toEqual(["restaurant-admin", "waiter", "kitchen", "bar"]);
    expect(creatableRolesFor("super-admin")).toEqual(["platform-admin"]);
    vi.unstubAllEnvs();
  });
});

describe("requirePermission", () => {
  beforeEach(() => {
    state.ctx = { userId: "u1", role: "restaurant-owner", businessId: "biz-1" };
  });

  it("returns the user's own business for a business role", async () => {
    expect(await requirePermission("menu:edit")).toEqual({ ok: true, userId: "u1", businessId: "biz-1", role: "restaurant-owner" });
  });

  it("lets a restaurant admin in, scoped to the employer's business", async () => {
    state.ctx = { userId: "u2", role: "restaurant-admin", businessId: "biz-1" };
    expect(await requirePermission("menu:edit")).toMatchObject({ ok: true, businessId: "biz-1" });
    expect(await requirePermission("billing:manage")).toEqual({ ok: false, error: FORBIDDEN_MESSAGE });
  });

  it("refuses a role without the permission", async () => {
    state.ctx = { userId: "u3", role: "waiter", businessId: "biz-1" };
    expect(await requirePermission("analytics:view")).toEqual({ ok: false, error: FORBIDDEN_MESSAGE });
  });

  it("refuses signed-out, unreadable and unknown roles", async () => {
    state.ctx = null;
    expect(await requirePermission("order:view")).toEqual({ ok: false, error: "User not authenticated" });
    state.ctx = { userId: "u", role: null, businessId: "biz-1" };
    expect(await requirePermission("order:view")).toEqual({ ok: false, error: FORBIDDEN_MESSAGE });
    state.ctx = { userId: "u", role: "chef", businessId: "biz-1" };
    expect(await requirePermission("order:view")).toEqual({ ok: false, error: FORBIDDEN_MESSAGE });
  });

  it("refuses a business role that has no business", async () => {
    state.ctx = { userId: "u", role: "waiter", businessId: null };
    expect(await requirePermission("order:view")).toEqual({ ok: false, error: "Business not found" });
  });

  it("gives a platform role no business, even if one is attached", async () => {
    state.ctx = { userId: "a1", role: "platform-admin", businessId: "biz-9" };
    expect(await requirePermission("signup:review")).toEqual({ ok: true, userId: "a1", businessId: "", role: "platform-admin" });
    expect(await requirePermission("menu:edit")).toEqual({ ok: false, error: FORBIDDEN_MESSAGE });
  });
});

describe("the business day", () => {
  it("the owner and the restaurant admin close the day; only the owner reopens it; nobody else does either", () => {
    for (const role of ["restaurant-owner", "restaurant-admin"] as const) expect(can(role, "day:close")).toBe(true);
    for (const role of ["waiter", "kitchen", "bar", "super-admin", "platform-admin"] as const) {
      expect(can(role, "day:close")).toBe(false);
      expect(can(role, "day:reopen")).toBe(false);
    }
    expect(can("restaurant-owner", "day:reopen")).toBe(true);
    expect(can("restaurant-admin", "day:reopen")).toBe(false);
  });

  it("neither can be delegated: a grant never gives a waiter or an admin what the map withholds", () => {
    expect(Object.hasOwn(DELEGABLE, "day:close")).toBe(false);
    expect(Object.hasOwn(DELEGABLE, "day:reopen")).toBe(false);
    expect(canWith("waiter", "day:close", ["day:close", "analytics:view"])).toBe(false);
    expect(canWith("restaurant-admin", "day:reopen", ["day:reopen"])).toBe(false);
  });
});
