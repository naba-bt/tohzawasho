import { describe, expect, it, vi } from "vitest";
import { mayUsePassword, passwordForNonStaff, passwordLoginRoles } from "@/lib/auth/password-policy";
import { ROLES } from "@/lib/auth/permissions";

// PASSWORD_LOGIN_ROLES (plan phase 4): unset means every role; staff can never be taken off a password.
describe("password login roles", () => {
  it("is every role when unset or empty", () => {
    expect(passwordLoginRoles({})).toEqual([...ROLES]);
    expect(passwordLoginRoles({ PASSWORD_LOGIN_ROLES: "  " })).toEqual([...ROLES]);
  });

  it("lists the named roles, and staff and the super admin always stay", () => {
    expect(passwordLoginRoles({ PASSWORD_LOGIN_ROLES: "super-admin" }).sort()).toEqual(["bar", "kitchen", "super-admin", "waiter"]);
    expect(passwordLoginRoles({ PASSWORD_LOGIN_ROLES: "platform-admin" }).sort()).toEqual(["bar", "kitchen", "platform-admin", "super-admin", "waiter"]);
    expect(passwordLoginRoles({ PASSWORD_LOGIN_ROLES: "waiter,kitchen,bar" }).sort()).toEqual(["bar", "kitchen", "super-admin", "waiter"]);
  });

  it("a name that is not a role (a typo) ignores the whole setting instead of switching passwords off", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const value of ["super_admin", "nonsense,,", "restaurant-owner,platform_admin", ",", "Super-Admin"]) {
      expect(passwordLoginRoles({ PASSWORD_LOGIN_ROLES: value }), value).toEqual([...ROLES]);
    }
    expect(error).toHaveBeenCalled();
    expect(String(error.mock.calls[0][0])).toContain("PASSWORD_LOGIN_ROLES");
    error.mockRestore();
  });

  it("the super admin keeps a password whatever the list says", () => {
    for (const value of ["restaurant-owner", "platform-admin,restaurant-admin"]) {
      expect(mayUsePassword("super-admin", { PASSWORD_LOGIN_ROLES: value }), value).toBe(true);
    }
  });

  it("an owner is switched off by leaving them out", () => {
    const env = { PASSWORD_LOGIN_ROLES: "super-admin,platform-admin" };
    expect(mayUsePassword("restaurant-owner", env)).toBe(false);
    expect(mayUsePassword("restaurant-admin", env)).toBe(false);
    expect(mayUsePassword("super-admin", env)).toBe(true);
    expect(mayUsePassword("waiter", env)).toBe(true);
  });

  it("an unknown or missing role never may", () => {
    for (const role of [null, undefined, "", "root", "Waiter"]) expect(mayUsePassword(role, {})).toBe(false);
  });
});

describe("is there still a password besides staff's?", () => {
  it("yes while unset, or while any other role is listed", () => {
    expect(passwordForNonStaff({})).toBe(true);
    expect(passwordForNonStaff({ PASSWORD_LOGIN_ROLES: "super-admin" })).toBe(true);
    expect(passwordForNonStaff({ PASSWORD_LOGIN_ROLES: "restaurant-owner,waiter" })).toBe(true);
  });

  it("still yes with only staff listed: the super admin always keeps one", () => {
    expect(passwordForNonStaff({ PASSWORD_LOGIN_ROLES: "waiter,kitchen,bar" })).toBe(true);
  });
});
