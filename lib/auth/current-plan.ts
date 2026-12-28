// lib/auth/current-plan.ts
// The plan of the restaurant the signed-in person belongs to, for what a screen shows: which links the sidebar has, which
// settings, the "Premium" labels in the guide. What they may do is decided by the permission checks (lib/auth/roles.ts).
import { getCurrentUserContext } from "@/lib/auth/business";
import { isEnforced } from "@/lib/plans/enforced";
import type { EffectivePlan } from "@/lib/plans/state";
import { currentPlanAccess } from "@/lib/plans/subscription";

/** Premium, with everything shown, while the plans are not enforced and for a person without a restaurant. */
export async function currentPlan(): Promise<EffectivePlan> {
  if (!isEnforced()) return "premium";
  const context = await getCurrentUserContext();
  if (!context?.businessId) return "premium";
  return (await currentPlanAccess(context.businessId)).plan;
}

/**
 * What an open staff screen is told with a refresh, so that it loads its page again when the plan is another one
 * (docs/plans/subscription-plans.md, 9.10). "none" when nobody is signed in any more: the session of a staff account stops
 * counting with the plan (lib/auth/session.ts), and loading the page again takes them to the login page. Null when it could not
 * be read.
 */
export async function planForScreen(): Promise<EffectivePlan | null> {
  try {
    if (isEnforced() && (await getCurrentUserContext()) === null) return "none";
    return await currentPlan();
  } catch {
    return null;
  }
}
