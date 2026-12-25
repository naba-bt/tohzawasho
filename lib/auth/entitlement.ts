// lib/auth/entitlement.ts
// Re-checking, inside a transaction, the permission an action was let through on. Kept apart from lib/auth/grants.ts so the
// services that handle money and tables can import it without pulling in account management. Everything here is read in the
// caller's transaction.
import { can, canWith, grantsThatGive, isDelegationEnabled, isRole, ROLE_SCOPE, type Permission } from "@/lib/auth/permissions";
import { planIncludes, planRefusal, type BusinessPermission } from "@/lib/plans/features";
import { NOT_TO_SETTLE_MESSAGE, PLAN_REFUSAL_MESSAGES } from "@/lib/plans/messages";
import { readPlanAccess, type PlanDb } from "@/lib/plans/subscription";

const NOT_ALLOWED = "You do not have permission to do this";

// ---------------------------------------------------------------------------------------------------------------------

/** What an action was let through on: the permission the guard checked, for whom, in which restaurant. */
export interface Entitlement {
  role: string;
  businessId: string;
  permission: Permission;
}

/** Thrown inside a transaction when what an action was let through on is gone (the grant or the plan): everything done so far rolls back. */
export class EntitlementLost extends Error {
  constructor(message: string = NOT_ALLOWED) {
    super(message);
  }
}

/**
 * Called first inside the transaction of an action that handles money or closes a table. The guard checked the permission
 * when the request began; this checks it again where the change is made, so an owner who takes a permission away from a
 * waiter stops a request that is already running, not only the next one. A permission the role holds by default needs no
 * query. A grant is read under FOR SHARE: a revoke waits until this transaction ends, so the answer cannot change between
 * the check and the write. Without an entitlement it does nothing (a caller that is not acting on a grant).
 *
 * The restaurant's plan is checked again in the same way. `orderIds` are the bills the action is about: a restaurant that has
 * just moved to Basic may still settle the ones that were open then, and no others (docs/plans/subscription-plans.md, 6.6). An
 * action that finds its bill only after locking the table asks a second time, once it knows it.
 */
export async function assertEntitled(db: PlanDb, entitlement: Entitlement | undefined, orderIds?: readonly string[]): Promise<void> {
  if (!entitlement) return;
  await assertGranted(db, entitlement);
  await assertInPlan(db, entitlement, orderIds);
}

async function assertGranted(db: PlanDb, { role, businessId, permission }: Entitlement): Promise<void> {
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
  if (!canWith(role, permission, (rows as Array<{ permission: string }>).map((r) => r.permission))) throw new EntitlementLost();
}

async function assertInPlan(db: PlanDb, { role, businessId, permission }: Entitlement, orderIds: readonly string[] | undefined): Promise<void> {
  if (!isRole(role) || ROLE_SCOPE[role] !== "business") return; // no restaurant, no plan
  const access = await readPlanAccess(businessId, db, { lock: true });
  const refusal = planRefusal(access, role, permission);
  if (refusal) throw new EntitlementLost(PLAN_REFUSAL_MESSAGES[refusal]);
  if (planIncludes(access.plan, permission as BusinessPermission)) return;

  // Let through only to settle the bills that were open at the switch to Basic. Being paid or written off already is for the
  // action to refuse, as it does on every plan: a payment that is sent twice must still get the answer of the first.
  if (!orderIds) {
    if (permission === "session:write-off") return; // closing a table that has no bill, or whose bill is not known yet
    throw new EntitlementLost(NOT_TO_SETTLE_MESSAGE);
  }
  const { rows } = await db.query(
    `SELECT 1 FROM public.orders WHERE business_id = $1 AND id = ANY($2::uuid[]) AND created_at >= $3 LIMIT 1`,
    [businessId, orderIds, access.settleBefore],
  );
  if (rows.length > 0) throw new EntitlementLost(NOT_TO_SETTLE_MESSAGE);
}
