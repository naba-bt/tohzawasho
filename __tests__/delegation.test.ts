import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DELEGABLE,
  DELEGABLE_PERMISSIONS,
  PERMISSION_ROLES,
  ROLES,
  ROLE_SCOPE,
  can,
  canGrant,
  canManageRole,
  canWith,
  delegablePermissionsFor,
  effectivePermissions,
  grantsThatGive,
  isDelegable,
  isDelegationEnabled,
  permissionsOf,
  type Permission,
  type Role,
} from "@/lib/auth/permissions";

// Phase 1b, the pure part: the ceiling of what may be granted, how a grant adds to the defaults, and the rule for who
// may grant what to whom. The guard and the database are tested in delegation-guard.test.ts and delegation-db.test.ts.

const PERMISSIONS = Object.keys(PERMISSION_ROLES) as Permission[];
const rolesOf = (p: DelegablePermissionName) => DELEGABLE[p] as readonly Role[];
type DelegablePermissionName = (typeof DELEGABLE_PERMISSIONS)[number];

describe("the ceiling", () => {
  it("never makes an admin-management, delegation or platform-only permission delegable", () => {
    const fixed = ["platform-admin:manage", "restaurant-admin:manage", "permissions:delegate", "platform:permissions.delegate", "account-audit:view", "platform:account-audit.view", "platform:signin-rollout.view", "finance-settings:manage", "platform:security-log.view", "access-log:view"];
    for (const p of fixed) expect(Object.hasOwn(DELEGABLE, p), p).toBe(false);
    const platformOnly = PERMISSIONS.filter((p) => !(PERMISSION_ROLES[p] as readonly Role[]).some((r) => ROLE_SCOPE[r] === "business"));
    expect(DELEGABLE_PERMISSIONS.filter((p) => platformOnly.includes(p)).sort()).toEqual(["platform:audit.view", "platform:billing.manage", "restaurant:suspend"]);
  });

  it("lists only real permissions, and only roles that do not hold the permission by default", () => {
    for (const p of DELEGABLE_PERMISSIONS) {
      expect(PERMISSIONS, p).toContain(p);
      for (const role of rolesOf(p)) expect(can(role, p), `${role} already holds ${p}`).toBe(false);
    }
  });

  it("keeps platform and business apart: a platform permission only to a platform role, a business one only to a business role", () => {
    for (const p of DELEGABLE_PERMISSIONS) {
      const holders = PERMISSION_ROLES[p] as readonly Role[];
      const scope = ROLE_SCOPE[holders[0]];
      for (const role of rolesOf(p)) expect(ROLE_SCOPE[role], `${p} -> ${role}`).toBe(scope);
    }
  });

  it("never reaches the owner, the super admin or a role the registry does not list", () => {
    for (const p of DELEGABLE_PERMISSIONS) for (const role of rolesOf(p)) expect(["restaurant-owner", "super-admin"]).not.toContain(role);
    expect(delegablePermissionsFor("kitchen")).toEqual([]);
    expect(delegablePermissionsFor("bar")).toEqual([]);
    expect(delegablePermissionsFor("restaurant-owner")).toEqual([]);
    expect(delegablePermissionsFor("owner")).toEqual([]);
    expect(delegablePermissionsFor(null)).toEqual([]);
  });

  it("is the plan's first cut", () => {
    expect(delegablePermissionsFor("platform-admin")).toEqual(["restaurant:suspend", "platform:audit.view", "platform:billing.manage"]);
    expect(delegablePermissionsFor("restaurant-admin")).toEqual(["billing:view", "billing:manage", "audit:view", "analytics:view"]);
    expect(delegablePermissionsFor("waiter")).toEqual(["analytics:view", "session:answer", "payment:record", "payment:history", "table:manage", "menu:edit"]);
  });
});

describe("canWith", () => {
  it("is exactly `can` when nothing is granted", () => {
    for (const role of ROLES) for (const p of PERMISSIONS) expect(canWith(role, p, []), `${role} ${p}`).toBe(can(role, p));
  });

  it("adds a granted permission to the role it was granted to, and to nobody else", () => {
    expect(canWith("waiter", "session:answer", ["session:answer"])).toBe(true);
    expect(canWith("waiter", "payment:record", ["session:answer"])).toBe(false);
    expect(canWith("kitchen", "session:answer", ["session:answer"])).toBe(false);
    expect(canWith("bar", "session:answer", ["session:answer"])).toBe(false);
    expect(canWith("platform-admin", "restaurant:suspend", ["restaurant:suspend"])).toBe(true);
    expect(canWith("restaurant-admin", "restaurant:suspend", ["restaurant:suspend"])).toBe(false);
  });

  it("ignores a grant for a permission that is fixed, or not listed for that role", () => {
    for (const fixed of ["platform-admin:manage", "restaurant-admin:manage", "permissions:delegate", "platform:permissions.delegate", "finance-settings:manage", "settings:manage", "staff:manage"]) {
      for (const role of ROLES) if (!can(role, fixed as Permission)) expect(canWith(role, fixed as Permission, [fixed]), `${role} ${fixed}`).toBe(false);
    }
    expect(canWith("waiter", "restaurant:suspend", ["restaurant:suspend"])).toBe(false);
    expect(canWith("platform-admin", "session:answer", ["session:answer"])).toBe(false);
    expect(canWith("kitchen", "menu:edit", ["menu:edit"])).toBe(false);
    expect(canWith("unknown", "session:answer", ["session:answer"])).toBe(false);
  });

  it("lets menu:edit bring menu:view with it, and nothing else", () => {
    expect(canWith("waiter", "menu:view", [])).toBe(false);
    expect(canWith("waiter", "menu:view", ["menu:edit"])).toBe(true);
    expect(canWith("waiter", "menu:edit", ["menu:view"])).toBe(false);
    expect(grantsThatGive("waiter", "menu:view")).toEqual(["menu:edit"]);
    expect(grantsThatGive("waiter", "order:view")).toEqual([]);
    expect(grantsThatGive("kitchen", "menu:view")).toEqual([]);
  });

  it("lists a role's effective permissions: the defaults plus its grants", () => {
    expect(effectivePermissions("waiter", [])).toEqual(permissionsOf("waiter"));
    const withTables = effectivePermissions("waiter", ["table:manage", "menu:edit"]);
    expect(withTables).toEqual(expect.arrayContaining([...permissionsOf("waiter"), "table:manage", "menu:edit", "menu:view"]));
    expect(withTables).toHaveLength(permissionsOf("waiter").length + 3);
  });
});

describe("canGrant: the three-part rule", () => {
  it("lets the owner grant each listed permission to the listed roles of their restaurant", () => {
    for (const p of DELEGABLE_PERMISSIONS) {
      for (const role of rolesOf(p)) {
        const grantor = ROLE_SCOPE[role] === "platform" ? "super-admin" : "restaurant-owner";
        expect(canGrant(grantor, [], role, p), `${grantor} -> ${role}: ${p}`).toBe(true);
      }
    }
  });

  it("refuses everyone but the owner and the super admin, whatever they hold", () => {
    for (const grantor of ROLES.filter((r) => r !== "restaurant-owner" && r !== "super-admin")) {
      for (const target of ROLES) for (const p of DELEGABLE_PERMISSIONS) {
        expect(canGrant(grantor, DELEGABLE_PERMISSIONS, target, p), `${grantor} -> ${target}: ${p}`).toBe(false);
      }
    }
  });

  it("refuses your own level or above, and a role of the other scope", () => {
    for (const p of DELEGABLE_PERMISSIONS) {
      for (const target of ["restaurant-owner", "super-admin", "platform-admin"] as const) expect(canGrant("restaurant-owner", [], target, p)).toBe(false);
      for (const target of ["restaurant-owner", "restaurant-admin", "waiter", "kitchen", "bar", "super-admin"] as const) expect(canGrant("super-admin", [], target, p)).toBe(false);
    }
  });

  it("refuses a permission that is not delegable to that target, or one the grantor does not hold", () => {
    expect(canGrant("restaurant-owner", [], "waiter", "restaurant:suspend")).toBe(false);
    expect(canGrant("restaurant-owner", [], "kitchen", "session:answer")).toBe(false);
    expect(canGrant("restaurant-owner", [], "waiter", "permissions:delegate")).toBe(false);
    expect(canGrant("restaurant-owner", [], "restaurant-admin", "restaurant-admin:manage")).toBe(false);
    expect(canGrant("restaurant-owner", [], "restaurant-admin", "staff:manage")).toBe(false);
    expect(canGrant("super-admin", [], "platform-admin", "platform-admin:manage")).toBe(false);
    expect(canGrant("restaurant-owner", [], "waiter", "no-such-permission")).toBe(false);
    expect(canGrant(null, [], "waiter", "session:answer")).toBe(false);
    expect(canGrant("restaurant-owner", [], null, "session:answer")).toBe(false);
  });

  it("is consistent with the management hierarchy", () => {
    for (const grantor of ROLES) for (const target of ROLES) for (const p of DELEGABLE_PERMISSIONS) {
      if (canGrant(grantor, [], target, p)) expect(canManageRole(grantor, target)).toBe(true);
    }
  });
});

describe("the flag", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("is off unless DELEGATED_PERMISSIONS_ENABLED is exactly true", () => {
    expect(isDelegationEnabled()).toBe(false);
    for (const v of ["1", "TRUE", "yes", ""]) {
      vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", v);
      expect(isDelegationEnabled(), v).toBe(false);
    }
    vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "true");
    expect(isDelegationEnabled()).toBe(true);
  });
  it("knows which permissions can be granted at all", () => {
    expect(isDelegable("waiter", "payment:record")).toBe(true);
    expect(isDelegable("waiter", "order:create")).toBe(false);
  });
});

describe("what is never handed over", () => {
  it("cancelling, closing, clearing and writing off stay with the owner and an admin: session:write-off is not delegable", () => {
    for (const role of ["waiter", "kitchen", "bar", "restaurant-admin", "restaurant-owner", "platform-admin"]) {
      expect(isDelegable(role, "session:write-off"), role).toBe(false);
    }
    expect(Object.keys(DELEGABLE)).not.toContain("session:write-off");
    for (const p of ["session:write-off", "payment:correct", "payment:combine", "payment:discount"] as const) {
      expect(Object.hasOwn(DELEGABLE, p), p).toBe(false);
      expect(canWith("waiter", p, [p]), p).toBe(false);
    }
    expect(canWith("waiter", "session:write-off", ["session:answer"])).toBe(false);
    expect(canWith("waiter", "session:write-off", ["session:write-off"])).toBe(false);
  });
});
