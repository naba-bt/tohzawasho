import { describe, expect, it } from "vitest";
import { mayUsePassword, passwordForNonStaff, passwordLoginRoles } from "@/lib/auth/password-policy";
import { ROLES } from "@/lib/auth/permissions";

// PASSWORD_LOGIN_ROLES (plan phase 4): unset means every role; staff can never be taken off a password.
describe("password login roles", () => {
  it("is every role when unset or empty", () => {
    expect(passwordLoginRoles({})).toEqual([...ROLES]);
    expect(passwordLoginRoles({ PASSWORD_LOGIN_ROLES: "  " })).toEqual([...ROLES]);
  });

  it("lists the named roles, and staff always stay", () => {
    expect(passwordLoginRoles({ PASSWORD_LOGIN_ROLES: "super-admin" }).sort()).toEqual(["bar", "kitchen", "super-admin", "waiter"]);
    expect(passwordLoginRoles({ PASSWORD_LOGIN_ROLES: "nonsense,," }).sort()).toEqual(["bar", "kitchen", "waiter"]);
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

  it("no once only staff are left, however the list is spelled", () => {
    expect(passwordForNonStaff({ PASSWORD_LOGIN_ROLES: "waiter,kitchen,bar" })).toBe(false);
    expect(passwordForNonStaff({ PASSWORD_LOGIN_ROLES: "nonsense" })).toBe(false);
  });
});
