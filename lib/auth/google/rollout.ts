// lib/auth/google/rollout.ts
// Where the move to Google stands (plan phase 4): for each role that is meant to sign in with Google, how many approved
// accounts have linked a Google account and which have not, and which roles still (or no longer) accept a password.
// It reads only; the super admin uses it to decide when a role's password can be switched off (PASSWORD_LOGIN_ROLES).
import { query } from "@/lib/db";
import { googleLoginRoles, isGoogleConfigured } from "@/lib/auth/google/config";
import { mayUsePassword } from "@/lib/auth/password-policy";
import type { Role } from "@/lib/auth/permissions";

/** The roles that move to Google, in the order they are usually moved. */
export const ROLLOUT_ROLES = ["super-admin", "platform-admin", "restaurant-owner", "restaurant-admin"] as const satisfies readonly Role[];

export interface RolloutAccount {
  email: string;
  name: string;
  linked: boolean;
}

export interface RolloutRole {
  role: (typeof ROLLOUT_ROLES)[number];
  /** Google sign-in is open to this role (GOOGLE_LOGIN_ROLES). */
  googleOpen: boolean;
  /** A password still works for this role (PASSWORD_LOGIN_ROLES). */
  passwordOn: boolean;
  total: number;
  linked: number;
  /** Approved accounts with no Google identity, up to 100. */
  unlinked: RolloutAccount[];
  /** Passwords are off for this role but some accounts have not linked: they cannot sign in at all until recovered. */
  lockedOut: number;
}

export interface Rollout {
  googleConfigured: boolean;
  roles: RolloutRole[];
}

export async function getRollout(): Promise<Rollout> {
  const open = googleLoginRoles();
  const rows = await query<{ role: string; email: string; name: string; linked: boolean }>(
    `SELECT p.role, u.email, p.business_name AS name,
            EXISTS (SELECT 1 FROM user_identities i WHERE i.user_id = u.id AND i.provider = 'google') AS linked
       FROM user_profiles p JOIN users u ON u.id = p.id
      WHERE p.status = 'approved' AND p.role = ANY($1::text[])
      ORDER BY p.created_at`,
    [[...ROLLOUT_ROLES]],
  );
  const roles = ROLLOUT_ROLES.map((role): RolloutRole => {
    const mine = rows.filter((r) => r.role === role);
    const unlinked = mine.filter((r) => !r.linked);
    const passwordOn = mayUsePassword(role);
    return {
      role,
      googleOpen: open.includes(role),
      passwordOn,
      total: mine.length,
      linked: mine.length - unlinked.length,
      unlinked: unlinked.slice(0, 100).map((r) => ({ email: r.email, name: r.name, linked: false })),
      lockedOut: passwordOn ? 0 : unlinked.length,
    };
  });
  return { googleConfigured: isGoogleConfigured(), roles };
}
