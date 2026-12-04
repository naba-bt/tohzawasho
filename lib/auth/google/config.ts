// lib/auth/google/config.ts
// Settings and eligibility rules for Google sign-in. Pure: every function takes the environment as an argument
// (default process.env), so the rules can be tested without touching the real one.
//
// Switches (docs/plans/rbac-google-oauth-and-roles.md, section 7):
//   GOOGLE_LOGIN_ENABLED     "true" turns the Google routes on. Off by default.
//   GOOGLE_LOGIN_ROLES       comma-separated roles that may use Google, e.g. "super-admin,restaurant-owner". Empty = nobody.
//   GOOGLE_PLATFORM_DOMAIN   optional Workspace domain also required (the `hd` claim) for platform roles. Unset = no check.
// Settings: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, OAUTH_FLOW_SECRET (32+ characters, encrypts the PKCE verifier at
// rest), NEXT_PUBLIC_APP_URL (the redirect URI is built from it and must match Google's list exactly).
import { isRole, ROLE_SCOPE, type Role } from "@/lib/auth/permissions";

type Env = Record<string, string | undefined>;

/** Staff share tablets and often have no Google account: they never sign in with Google, whatever the setting says. */
const NEVER_GOOGLE: readonly Role[] = ["waiter", "kitchen", "bar"];

export function googleLoginRoles(env: Env = process.env): Role[] {
  return (env.GOOGLE_LOGIN_ROLES ?? "")
    .split(",")
    .map((role) => role.trim())
    .filter((role): role is Role => isRole(role) && !NEVER_GOOGLE.includes(role));
}

/** Every setting the flow needs is present and the switch is on. Anything missing means Google stays off. */
export function isGoogleConfigured(env: Env = process.env): boolean {
  return (
    env.GOOGLE_LOGIN_ENABLED === "true" &&
    !!env.GOOGLE_CLIENT_ID &&
    !!env.GOOGLE_CLIENT_SECRET &&
    (env.OAUTH_FLOW_SECRET?.length ?? 0) >= 32 &&
    !!env.NEXT_PUBLIC_APP_URL
  );
}

/** May an account with this role use Google sign-in at all? False for an unknown or missing role. */
export function mayUseGoogle(role: string | null | undefined, env: Env = process.env): boolean {
  return isGoogleConfigured(env) && isRole(role) && googleLoginRoles(env).includes(role);
}

/**
 * The optional Workspace-domain rule for platform roles. With no GOOGLE_PLATFORM_DOMAIN set there is no
 * domain check (the company has no Workspace); the account must still have a linked identity.
 */
export function platformDomainAllows(role: string | null | undefined, hostedDomain: string | undefined, env: Env = process.env): boolean {
  if (!isRole(role) || ROLE_SCOPE[role] !== "platform") return true;
  const required = env.GOOGLE_PLATFORM_DOMAIN?.trim().toLowerCase();
  if (!required) return true;
  return hostedDomain?.toLowerCase() === required;
}

export function googleRedirectUri(env: Env = process.env): string {
  return `${(env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "")}/api/auth/google/callback`;
}
