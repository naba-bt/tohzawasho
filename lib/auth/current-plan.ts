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
