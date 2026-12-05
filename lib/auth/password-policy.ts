// lib/auth/password-policy.ts
// Which roles may still sign in with a password (plan phase 4). PASSWORD_LOGIN_ROLES lists them, comma separated; unset
// or empty means every role, which is how it ships. Once every owner, admin and platform user has linked Google (the
// rollout screen shows who has not), the operator takes those roles out of the list and password sign-in, password
// reset and password creation stop for them, at every server entry point (lib/auth/session.ts, the reset service, the
// account helpers), not only on the login page.
//
// Staff (waiter, kitchen, bar) and the super admin are never removable. Staff cannot use Google, so leaving them out would lock a
// restaurant out; the super admin is the way back in if Google itself is the problem (and the operator's recovery runs through it).
// A setting with a name that is not a role (a typo such as `super_admin`) is ignored as a whole, with a warning in the log, so a
// typo cannot switch off a password by accident: it leaves everything as it was.
// A flag cannot manufacture a missing password: an account with no password stays unable to sign in that way.
import { isRole, ROLES, type Role } from "@/lib/auth/permissions";

type Env = Record<string, string | undefined>;

/** Roles that keep their password whatever the setting says. */
export const ALWAYS_PASSWORD: readonly Role[] = ["waiter", "kitchen", "bar", "super-admin"];

const warned = new Set<string>();

export function passwordLoginRoles(env: Env = process.env): Role[] {
  const raw = env.PASSWORD_LOGIN_ROLES?.trim();
  if (!raw) return [...ROLES];
  const names = raw.split(",").map((role) => role.trim()).filter(Boolean);
  const unknown = names.filter((name) => !isRole(name));
  if (unknown.length > 0 || names.length === 0) {
    if (!warned.has(raw)) {
      warned.add(raw);
      console.error(`[password-policy] PASSWORD_LOGIN_ROLES has ${names.length === 0 ? "no role names" : `an unknown role (${unknown.join(", ")})`}; the setting is ignored and every role keeps its password. Valid names: ${ROLES.join(", ")}`);
    }
    return [...ROLES];
  }
  const listed = names.filter(isRole);
  return ROLES.filter((role) => ALWAYS_PASSWORD.includes(role) || listed.includes(role));
}

/** May an account with this role use a password at all? False for an unknown or missing role. */
export function mayUsePassword(role: string | null | undefined, env: Env = process.env): boolean {
  return isRole(role) && passwordLoginRoles(env).includes(role);
}

export const PASSWORD_OFF_MESSAGE = "Password sign-in is turned off for this account. Use Continue with Google.";

/** Does any role other than staff still take a password? Always, while the super admin keeps one (it always does). */
export function passwordForNonStaff(env: Env = process.env): boolean {
  return passwordLoginRoles(env).some((role) => !["waiter", "kitchen", "bar"].includes(role));
}
