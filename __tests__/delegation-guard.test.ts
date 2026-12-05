import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The guard with grants: the defaults decide first at no cost; only a refusal on a delegable permission, with the flag
// on, reads the grants, and only the signed-in user's own restaurant's. A revoke shows on the next request, the flag off
// ignores what is stored, and a failing read means no.

const state = vi.hoisted(() => ({
  context: null as null | { userId: string; role: string | null; businessId: string | null },
  business: [] as Array<{ business_id: string; role: string; permission: string }>,
  platform: [] as Array<{ role: string; permission: string }>,
  reads: [] as Array<{ sql: string; params: unknown[] }>,
  failReads: false,
}));

vi.mock("@/lib/auth/business", () => ({ getCurrentUserContext: async () => state.context }));
vi.mock("@/lib/db", () => ({
  query: async (sql: string, params: unknown[] = []) => {
    state.reads.push({ sql, params });
    if (state.failReads) throw new Error("connection refused");
    if (sql.includes("business_role_permissions")) {
      return state.business.filter((r) => r.business_id === params[0] && r.role === params[1]).map((r) => ({ permission: r.permission }));
    }
    if (sql.includes("platform_role_permissions")) return state.platform.filter((r) => r.role === params[0]).map((r) => ({ permission: r.permission }));
    throw new Error(`unexpected query: ${sql}`);
  },
  withTransaction: async () => {
    throw new Error("the guard must not open a transaction");
  },
}));

import { getEffectivePermissions, requirePermission } from "@/lib/auth/roles";
import { can, PERMISSION_ROLES, ROLES, type Permission } from "@/lib/auth/permissions";

const as = (role: string | null, businessId: string | null = "biz-1") => {
  state.context = role ? { userId: "u1", role, businessId: ["super-admin", "platform-admin"].includes(role) ? null : businessId } : null;
};
const grantWaiter = (permission: string, business_id = "biz-1") => state.business.push({ business_id, role: "waiter", permission });

beforeEach(() => {
  state.context = null;
  state.business = [];
  state.platform = [];
  state.reads = [];
  state.failReads = false;
  vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("requirePermission with grants", () => {
  it("lets a waiter do what was granted to waiters of its restaurant, and only that", async () => {
    grantWaiter("session:answer");
    as("waiter");
    expect(await requirePermission("session:answer")).toEqual({ ok: true, userId: "u1", businessId: "biz-1", role: "waiter" });
    expect((await requirePermission("payment:record")).ok).toBe(false);
    expect((await requirePermission("staff:manage")).ok).toBe(false);
  });

  it("lets a restaurant admin open the dashboard only when the owner granted it, and nothing beside it", async () => {
    as("restaurant-admin");
    expect((await requirePermission("analytics:view")).ok).toBe(false);
    state.business.push({ business_id: "biz-1", role: "restaurant-admin", permission: "analytics:view" });
    expect(await requirePermission("analytics:view")).toEqual({ ok: true, userId: "u1", businessId: "biz-1", role: "restaurant-admin" });
    expect((await getEffectivePermissions())?.permissions).toContain("analytics:view");
    expect((await requirePermission("audit:view")).ok).toBe(false); // Activity is a separate choice
    expect((await requirePermission("finance-settings:manage")).ok).toBe(false);
    state.business = []; // revoked: gone on the next request
    expect((await requirePermission("analytics:view")).ok).toBe(false);
    expect((await getEffectivePermissions())?.permissions).not.toContain("analytics:view");
  });

  it("gives the owner the dashboard without reading any grant", async () => {
    as("restaurant-owner");
    expect((await requirePermission("analytics:view")).ok).toBe(true);
    expect(state.reads).toEqual([]);
  });

  it("does not look anything up when the defaults already allow it, or when no grant could ever give it", async () => {
    as("waiter");
    expect((await requirePermission("order:create")).ok).toBe(true); // a default
    expect((await requirePermission("staff:manage")).ok).toBe(false); // fixed: cannot be granted
    expect((await requirePermission("restaurant-admin:manage")).ok).toBe(false);
    expect(state.reads).toEqual([]);
  });

  it("reads the grants of the signed-in user's own restaurant, whatever else is stored", async () => {
    grantWaiter("session:answer", "biz-2");
    as("waiter", "biz-1");
    expect((await requirePermission("session:answer")).ok).toBe(false);
    expect(state.reads).toHaveLength(1);
    expect(state.reads[0].params).toEqual(["biz-1", "waiter"]);
    grantWaiter("session:answer", "biz-1");
    as("waiter", "biz-2");
    expect((await requirePermission("session:answer")).ok).toBe(true);
    state.business = state.business.filter((r) => r.business_id === "biz-1"); // only the other restaurant has it now
    expect((await requirePermission("session:answer")).ok).toBe(false);
    as("waiter", "biz-1");
    expect((await requirePermission("session:answer")).ok).toBe(true);
  });

  it("takes effect for the next request after a revoke", async () => {
    grantWaiter("payment:record");
    as("waiter");
    expect((await requirePermission("payment:record")).ok).toBe(true);
    state.business = [];
    expect((await requirePermission("payment:record")).ok).toBe(false);
  });

  it("does not give kitchen or bar a grant stored for waiters, nor a waiter one stored for a platform admin", async () => {
    grantWaiter("session:answer");
    state.platform.push({ role: "platform-admin", permission: "restaurant:suspend" });
    for (const role of ["kitchen", "bar"]) {
      as(role);
      expect((await requirePermission("session:answer")).ok, role).toBe(false);
    }
    as("waiter");
    expect((await requirePermission("restaurant:suspend")).ok).toBe(false);
  });

  it("ignores a stored grant for a permission outside the ceiling", async () => {
    grantWaiter("restaurant-admin:manage");
    grantWaiter("permissions:delegate");
    grantWaiter("staff:manage");
    as("waiter");
    for (const p of ["restaurant-admin:manage", "permissions:delegate", "staff:manage"] as const) expect((await requirePermission(p)).ok, p).toBe(false);
  });

  it("gives a platform admin what the super admin granted, for no restaurant", async () => {
    as("platform-admin");
    expect((await requirePermission("restaurant:suspend")).ok).toBe(false);
    state.platform.push({ role: "platform-admin", permission: "restaurant:suspend" });
    expect(await requirePermission("restaurant:suspend")).toEqual({ ok: true, userId: "u1", businessId: "", role: "platform-admin" });
    expect((await requirePermission("platform-admin:manage")).ok).toBe(false);
    expect((await requirePermission("session:answer")).ok).toBe(false);
  });

  it("lets menu:edit bring menu:view", async () => {
    as("waiter");
    expect((await requirePermission("menu:view")).ok).toBe(false);
    grantWaiter("menu:edit");
    expect((await requirePermission("menu:view")).ok).toBe(true);
  });

  it("ignores everything stored while the flag is off, without reading it", async () => {
    vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "false");
    grantWaiter("session:answer");
    as("waiter");
    expect((await requirePermission("session:answer")).ok).toBe(false);
    expect(state.reads).toEqual([]);
  });

  it("says no when the grants cannot be read", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    grantWaiter("session:answer");
    state.failReads = true;
    as("waiter");
    expect((await requirePermission("session:answer")).ok).toBe(false);
    quiet.mockRestore();
  });

  it("changes nothing for a signed-out caller, a role it does not know, or a waiter with no business", async () => {
    grantWaiter("session:answer");
    as(null);
    expect(await requirePermission("session:answer")).toEqual({ ok: false, error: "User not authenticated" });
    state.context = { userId: "u1", role: "owner", businessId: "biz-1" };
    expect((await requirePermission("session:answer")).ok).toBe(false);
    state.context = { userId: "u1", role: "waiter", businessId: null };
    expect((await requirePermission("session:answer")).ok).toBe(false);
    expect(state.reads).toEqual([]);
  });

  it("matches `can` for every role and permission while nothing is granted", async () => {
    for (const role of ROLES) {
      as(role);
      for (const p of Object.keys(PERMISSION_ROLES) as Permission[]) {
        expect((await requirePermission(p)).ok, `${role} ${p}`).toBe(can(role, p));
      }
    }
  });
});

describe("getEffectivePermissions", () => {
  it("adds the grants to the defaults, for screens", async () => {
    as("waiter");
    const before = (await getEffectivePermissions())!.permissions;
    grantWaiter("table:manage");
    const after = (await getEffectivePermissions())!.permissions;
    expect(after.filter((p) => !before.includes(p))).toEqual(["table:manage"]);
  });
  it("is the defaults while the flag is off, and null when signed out", async () => {
    grantWaiter("table:manage");
    vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "false");
    as("waiter");
    expect((await getEffectivePermissions())!.permissions).not.toContain("table:manage");
    as(null);
    expect(await getEffectivePermissions()).toBeNull();
  });
});
