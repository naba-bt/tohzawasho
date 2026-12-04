// lib/auth/grants.ts
// The permissions an owner (or the super admin) has handed to the roles below them: reading them for the guard and the
// screens, and changing them. The ceiling, and the rule for who may grant what, are in lib/auth/permissions.ts
// (DELEGABLE, canGrant); this file only keeps the choices.
//
//   - A row means granted; removing it returns to the default. Grants only widen; nothing takes a default away.
//   - Read per request, never cached across requests, so a revoke takes effect on the next one.
//   - Business grants are read for the caller's OWN restaurant only (it comes from the session, never the request).
//     Platform grants live in their own table with no business column, so they cannot be read for a restaurant.
//   - A stored row for something outside the ceiling is ignored on the way out, so editing the table by hand cannot
//     widen a role beyond what the code allows.
//   - Changing a grant re-reads the actor under the same checks as an account change, applies canGrant again inside
//     the transaction, and writes its audit row (permission_audit_log) in the same transaction.
import { cache } from "react";
import { query, withTransaction } from "@/lib/db";
import {
  can,
  canGrant,
  delegatePermissionFor,
  isDelegable,
  isDelegationEnabled,
  isRole,
  ROLE_SCOPE,
  type DelegablePermission,
  type Role,
} from "@/lib/auth/permissions";
import { recheckActor, Refusal, refuse, NOT_ALLOWED, type AccountOutcome, type Actor } from "@/lib/auth/accounts";

const keepDelegable = (role: string, rows: Array<{ permission: string }>): DelegablePermission[] =>
  rows.map((r) => r.permission).filter((p): p is DelegablePermission => isDelegable(role, p));

/**
 * What has been granted to `role`: of the caller's own restaurant for a business role (`businessId` is the caller's,
 * never one from a request), platform-wide for a platform role. Empty while DELEGATED_PERMISSIONS_ENABLED is off.
 * Memoised for the length of one request only.
 */
export const readGrants = cache(async (role: string, businessId: string): Promise<DelegablePermission[]> => {
  if (!isDelegationEnabled() || !isRole(role)) return [];
  if (ROLE_SCOPE[role] === "platform") {
    const rows = await query<{ permission: string }>(
      "SELECT permission FROM public.platform_role_permissions WHERE role = $1",
      [role],
    );
    return keepDelegable(role, rows);
  }
  if (!businessId) return [];
  const rows = await query<{ permission: string }>(
    "SELECT permission FROM public.business_role_permissions WHERE business_id = $1 AND role = $2",
    [businessId, role],
  );
  return keepDelegable(role, rows);
});

/** The grants the actor's scope has, by role: what the settings screen shows. Roles with nothing granted are present and empty. */
export async function listGrants(actor: Actor): Promise<Record<string, DelegablePermission[]>> {
  const platform = isRole(actor.role) && ROLE_SCOPE[actor.role] === "platform";
  const rows = platform
    ? await query<{ role: string; permission: string }>("SELECT role, permission FROM public.platform_role_permissions")
    : await query<{ role: string; permission: string }>(
        "SELECT role, permission FROM public.business_role_permissions WHERE business_id = $1",
        [actor.businessId],
      );
  const out: Record<string, DelegablePermission[]> = {};
  for (const role of (platform ? ["platform-admin"] : ["restaurant-admin", "waiter", "kitchen", "bar"]) as Role[]) {
    out[role] = keepDelegable(role, rows.filter((r) => r.role === role));
  }
  return out;
}

export interface GrantHistoryRow {
  id: string;
  at: string;
  actor_role: string | null;
  role: string;
  permission: string;
  granted: boolean;
}

/** The latest changes in the actor's scope, newest first. */
export async function listGrantHistory(actor: Actor, limit = 30): Promise<GrantHistoryRow[]> {
  const platform = isRole(actor.role) && ROLE_SCOPE[actor.role] === "platform";
  const capped = Math.min(Math.max(Math.trunc(limit) || 1, 1), 100);
  return query<GrantHistoryRow>(
    `SELECT id, at, actor_role, role, permission, granted
       FROM public.permission_audit_log
      WHERE ${platform ? "business_id IS NULL" : "business_id = $2"}
      ORDER BY at DESC, id
      LIMIT $1`,
    platform ? [capped] : [capped, actor.businessId],
  );
}

/**
 * Switch `permission` on or off for `role`. Turning on needs `canGrant` (the three-part rule plus the delegate
 * permission); turning off needs the same standing, so a role that may not hand a permission out cannot take it back
 * either. Nothing happens, and nothing is audited, when the grant is already as asked.
 */
export async function setGrant(
  actor: Actor,
  input: { role: string; permission: string; granted: boolean },
): Promise<AccountOutcome<{ changed: boolean }>> {
  if (!isDelegationEnabled()) return { ok: false, error: "Extra permissions are not turned on yet" };
  try {
    return await withTransaction(async (client) => {
      await recheckActor(client, actor);
      // The actor's own grants, read inside the transaction with the rest: today an owner and a super admin hold
      // everything by default, but the rule must keep holding if delegation ever reaches a role that holds some by grant.
      const own = isRole(actor.role)
        ? ROLE_SCOPE[actor.role] === "platform"
          ? await client.query<{ permission: string }>("SELECT permission FROM public.platform_role_permissions WHERE role = $1", [actor.role])
          : await client.query<{ permission: string }>(
              "SELECT permission FROM public.business_role_permissions WHERE business_id = $1 AND role = $2",
              [actor.businessId, actor.role],
            )
        : { rows: [] };
      if (!canGrant(actor.role, own.rows.map((r) => r.permission), input.role, input.permission)) {
        const delegate = delegatePermissionFor(actor.role);
        return refuse(delegate && can(actor.role, delegate) ? "That permission cannot be given to this role" : NOT_ALLOWED);
      }
      const platform = ROLE_SCOPE[input.role as Role] === "platform";
      let changed: boolean;
      if (input.granted) {
        const done = platform
          ? await client.query(
              `INSERT INTO public.platform_role_permissions (role, permission, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
              [input.role, input.permission, actor.userId],
            )
          : await client.query(
              `INSERT INTO public.business_role_permissions (business_id, role, permission, granted_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
              [actor.businessId, input.role, input.permission, actor.userId],
            );
        changed = (done.rowCount ?? 0) > 0;
      } else {
        const done = platform
          ? await client.query(`DELETE FROM public.platform_role_permissions WHERE role = $1 AND permission = $2`, [input.role, input.permission])
          : await client.query(
              `DELETE FROM public.business_role_permissions WHERE business_id = $1 AND role = $2 AND permission = $3`,
              [actor.businessId, input.role, input.permission],
            );
        changed = (done.rowCount ?? 0) > 0;
      }
      if (changed) {
        await client.query(
          `INSERT INTO public.permission_audit_log (actor_id, actor_role, business_id, role, permission, granted) VALUES ($1, $2, $3, $4, $5, $6)`,
          [actor.userId, actor.role, platform ? null : actor.businessId, input.role, input.permission, input.granted],
        );
      }
      return { ok: true as const, changed };
    });
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, error: error.message };
    console.error("[grants] failed:", (error as Error).message);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}
