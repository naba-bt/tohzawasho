// lib/auth/password-policy.ts
// Which roles may still sign in with a password (plan phase 4). PASSWORD_LOGIN_ROLES lists them, comma separated; unset
// or empty means every role, which is how it ships. Once every owner, admin and platform user has linked Google (the
// rollout screen shows who has not), the operator takes those roles out of the list and password sign-in, password
// reset and password creation stop for them, at every server entry point (lib/auth/session.ts, the reset service, the
// account helpers), not only on the login page.
//
// Staff (waiter, kitchen, bar) are never removable: they cannot use Google, so leaving them out would lock a restaurant out.
// A flag cannot manufacture a missing password: an account with no password stays unable to sign in that way.
import { isRole, ROLES, type Role } from "@/lib/auth/permissions";

type Env = Record<string, string | undefined>;

/** Roles that keep their password whatever the setting says. */
export const ALWAYS_PASSWORD: readonly Role[] = ["waiter", "kitchen", "bar"];

export function passwordLoginRoles(env: Env = process.env): Role[] {
  const raw = env.PASSWORD_LOGIN_ROLES?.trim();
  if (!raw) return [...ROLES];
  const listed = raw.split(",").map((role) => role.trim()).filter(isRole);
  return ROLES.filter((role) => ALWAYS_PASSWORD.includes(role) || listed.includes(role));
}

/** May an account with this role use a password at all? False for an unknown or missing role. */
export function mayUsePassword(role: string | null | undefined, env: Env = process.env): boolean {
  return isRole(role) && passwordLoginRoles(env).includes(role);
}

export const PASSWORD_OFF_MESSAGE = "Password sign-in is turned off for this account. Use Continue with Google.";

/** Does any role other than staff still take a password? False once owners, admins and the platform team have all moved to Google. */
export function passwordForNonStaff(env: Env = process.env): boolean {
  return passwordLoginRoles(env).some((role) => !ALWAYS_PASSWORD.includes(role));
}
