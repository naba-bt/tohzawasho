// lib/auth/entitlement.ts
// Re-checking, inside a transaction, the permission an action was let through on. Kept apart from lib/auth/grants.ts so the
// services that handle money and tables can import it without pulling in account management; it needs no database module
// of its own (the caller hands over its transaction).
import { can, canWith, grantsThatGive, isDelegationEnabled, isRole, ROLE_SCOPE, type Permission } from "@/lib/auth/permissions";

const NOT_ALLOWED = "You do not have permission to do this";

// ---------------------------------------------------------------------------------------------------------------------

/** What an action was let through on: the permission the guard checked, for whom, in which restaurant. */
export interface Entitlement {
  role: string;
  businessId: string;
  permission: Permission;
}

/** Thrown inside a transaction when the grant an action was let through on is gone: everything done so far rolls back. */
export class EntitlementLost extends Error {
  constructor() {
    super(NOT_ALLOWED);
  }
}

/**
 * Called first inside the transaction of an action that handles money or closes a table. The guard checked the permission
 * when the request began; this checks it again where the change is made, so an owner who takes a permission away from a
 * waiter stops a request that is already running, not only the next one. A permission the role holds by default needs no
 * query. A grant is read under FOR SHARE: a revoke waits until this transaction ends, so the answer cannot change between
 * the check and the write. Without an entitlement it does nothing (a caller that is not acting on a grant).
 */
export async function assertEntitled(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<{ permission: string }> }> },
  entitlement: Entitlement | undefined,
): Promise<void> {
  if (!entitlement) return;
  const { role, businessId, permission } = entitlement;
  if (can(role, permission)) return;
  const via = grantsThatGive(role, permission);
  if (!isDelegationEnabled() || via.length === 0 || !isRole(role) || ROLE_SCOPE[role] !== "business" || !businessId) {
    throw new EntitlementLost();
  }
  const { rows } = await db.query(
    `SELECT permission FROM public.business_role_permissions
      WHERE business_id = $1 AND role = $2 AND permission = ANY($3::text[]) FOR SHARE`,
    [businessId, role, via],
  );
  if (!canWith(role, permission, rows.map((r) => r.permission))) throw new EntitlementLost();
}
