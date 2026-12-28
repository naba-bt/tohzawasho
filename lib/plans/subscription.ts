// lib/plans/subscription.ts
// Reading a restaurant's subscription on the server, and the only file that does so to decide something
// (docs/plans/subscription-plans.md, section 12.5; __tests__/plans.test.ts holds the others to it). The rules are pure and live
// in lib/plans/state.ts and features.ts.
//
// While the plans are not enforced nothing here touches the database: everyone has full access. A read that fails throws, and
// a restaurant without a row has no access (every restaurant gets one from migration 066), so nothing is allowed by accident.
import { cache } from "react";
import { pool } from "@/lib/db";
import type { Role } from "@/lib/auth/permissions";
import { isEnforced } from "@/lib/plans/enforced";
import { GUEST_ACCESS, type GuestAccess } from "@/lib/plans/features";
import type { StaffRefusal } from "@/lib/plans/messages";
import { FULL_ACCESS, NO_ACCESS, planAccess, type PlanAccess, type Subscription } from "@/lib/plans/state";

/** The pool, or the caller's own transaction. */
export type PlanDb = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** The columns of a Subscription, the dates as text (lib/plans/days.ts). */
export const SUBSCRIPTION_COLUMNS = `plan, period, to_char(paid_until, 'YYYY-MM-DD') AS paid_until, to_char(trial_ends_on, 'YYYY-MM-DD') AS trial_ends_on,
  grace_days, pending_plan, pending_period, to_char(pending_from, 'YYYY-MM-DD') AS pending_from, cancelled_at, basic_since, renewal_day`;

/**
 * What the restaurant may use right now. `lock` holds the row until the caller's transaction ends (FOR SHARE), so a change of
 * plan and the change being made cannot cross each other.
 */
export async function readPlanAccess(businessId: string, db?: PlanDb, { lock = false } = {}): Promise<PlanAccess> {
  if (!isEnforced()) return FULL_ACCESS;
  const { rows } = await (db ?? pool).query(
    `SELECT ${SUBSCRIPTION_COLUMNS} FROM public.subscriptions WHERE business_id = $1${lock ? " FOR SHARE" : ""}`,
    [businessId],
  );
  const subscription = rows[0] as Subscription | undefined;
  return subscription ? planAccess(subscription) : NO_ACCESS;
}

/** The same, read once per request however many checks ask. Not for a stream or a job, which outlive the request. */
export const currentPlanAccess = cache((businessId: string): Promise<PlanAccess> => readPlanAccess(businessId));

/** What guests of the restaurant may use: the menu, ordering, calling a waiter. Each caller adds the owner's own switches. */
export async function readGuestAccess(businessId: string, db?: PlanDb): Promise<GuestAccess> {
  return GUEST_ACCESS[(await readPlanAccess(businessId, db)).plan];
}

/**
 * Why a person may not be signed in because of their restaurant's plan, or null when they may. Staff accounts are part of
 * Premium. The owner always gets in, to pay and to reach the Profile; platform staff have no restaurant.
 */
export async function staffRefusal(role: Role | string | null, employerBusinessId: string | null): Promise<StaffRefusal | null> {
  if (!isEnforced() || role === "restaurant-owner" || !employerBusinessId) return null;
  const { plan } = await currentPlanAccess(employerBusinessId); // the same answer the permission checks of this request use
  if (plan === "premium") return null;
  return plan === "basic" ? "plan_no_staff" : "plan_ended";
}
