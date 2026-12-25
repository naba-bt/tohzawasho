// lib/auth/page-guard.ts
// The permission check for a PAGE, for the pages a granted permission can open (plan phase 1b). The proxy lets a waiter reach
// these routes without reading any grants (no database call per request); the page asks here, and sends the person back to
// where they belong when they may not be there. Owners and restaurant admins pass by default, so nothing changes for them.
//
// It also turns away an owner whose plan does not open the page (docs/plans/subscription-plans.md, 12.5 and 9.10).
import { redirect } from "next/navigation";
import { getCurrentUserContext } from "@/lib/auth/business";
import { homeAfterPlanRefusal } from "@/lib/auth/refusal";
import { requirePermission } from "@/lib/auth/roles";
import { isRole, type Permission } from "@/lib/auth/permissions";
import { BASIC_HOME, ENDED_HOME, withNoAccessNotice } from "@/lib/auth/routing";
import { isEnforced } from "@/lib/plans/enforced";
import { planRefusal } from "@/lib/plans/features";
import { PLAN_UNREADABLE_MESSAGE, planRefusalOf } from "@/lib/plans/messages";
import { currentPlanAccess } from "@/lib/plans/subscription";

export async function requirePagePermission(permission: Permission): Promise<void> {
  const access = await requirePermission(permission).catch(() => null);
  if (access?.ok) return;
  if (access === null || access.error === "User not authenticated") redirect("/login"); // signed out
  const byPlan = planRefusalOf(access.error);
  if (byPlan) redirect(homeAfterPlanRefusal(byPlan));
  // The person may well be allowed here: show the error page, which can be tried again, and do not send them round.
  if (access.error === PLAN_UNREADABLE_MESSAGE) throw new Error(access.error);
  // Signed in but not allowed: back to the order page, with a word about why.
  redirect(withNoAccessNotice("/owner-dashboard/order"));
}

/**
 * For a page that opens for everyone in the restaurant and shows less to some (Orders, Settings, Staff): only the PLAN can turn
 * them away from it. Its own checks are left as they are, and nothing at all is asked while the plans are not enforced.
 */
export async function requirePlanForPage(permission: Permission): Promise<void> {
  if (!isEnforced()) return;
  const context = await getCurrentUserContext();
  if (!context?.businessId || !isRole(context.role)) return;
  const refusal = planRefusal(await currentPlanAccess(context.businessId), context.role, permission);
  if (refusal) redirect(homeAfterPlanRefusal(refusal));
}

/** Where the signed-in person's plan puts their home, or null when it is the usual one. */
export async function planHome(): Promise<string | null> {
  if (!isEnforced()) return null;
  const context = await getCurrentUserContext();
  if (!context?.businessId) return null;
  const { plan } = await currentPlanAccess(context.businessId);
  return plan === "premium" ? null : plan === "basic" ? BASIC_HOME : ENDED_HOME;
}
