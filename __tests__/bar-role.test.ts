import { afterEach, describe, expect, it, vi } from "vitest";

// The `bar` role exists in the code and the database, but owners cannot create bar accounts until
// BAR_ROLE_ENABLED is on (plan 14.9, D30: only once the release with role allowlists on every server
// action is live and is the rollback target). The switch is enforced in createStaffAccount (lib/auth/accounts.ts, tested against a real database in
// accounts-db.test.ts), not only in the form.

import { creatableStaffRoles, isBarRoleEnabled } from "@/lib/auth/roles";
import { isStationRole } from "@/lib/types/order";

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

describe("isStationRole", () => {
  it("is true for kitchen and bar only", () => {
    expect(isStationRole("kitchen")).toBe(true);
    expect(isStationRole("bar")).toBe(true);
    for (const role of ["waiter", "restaurant-owner", "super-admin", "", null, undefined]) {
      expect(isStationRole(role)).toBe(false);
    }
  });
});
