// lib/plans/messages.ts
// What a person reads when their plan says no (docs/plans/subscription-plans.md, sections 9.4, 9.5 and 12.5). Words only, so
// screens can import them. The server hands them back as `error`, like FORBIDDEN_MESSAGE, and compares them the same way.
import type { PlanRefusal } from "@/lib/plans/features";

export const PLAN_REFUSAL_MESSAGES: Record<PlanRefusal, string> = {
  not_in_plan: "Your plan does not include this",
  ended: "Your subscription has ended",
};

/** The subscription could not be read: refused all the same, but nobody is told something untrue about their plan. */
export const PLAN_UNREADABLE_MESSAGE = "We could not check your subscription. Please try again.";

/** After the move to Basic: the bill was opened after it, so it is not one of those still to be settled (section 6.6). */
export const NOT_TO_SETTLE_MESSAGE = "This order is not part of the bills you can still settle";

/** Why a staff account cannot sign in. The keys are also the ?error= codes of the login page. */
export const STAFF_REFUSAL_MESSAGES = {
  plan_no_staff: "Your restaurant's plan does not include staff accounts. Ask the owner.",
  plan_ended: "Your restaurant's subscription has ended. Ask the owner.",
} as const;
export type StaffRefusal = keyof typeof STAFF_REFUSAL_MESSAGES;

/** What a guest reads once the subscription has ended, and nothing else. */
export const MENU_UNAVAILABLE_MESSAGE = "This menu is not available right now";

/** The plan refusal behind an error message, or null when it was something else. */
export function planRefusalOf(error: string | undefined): PlanRefusal | null {
  if (error === PLAN_REFUSAL_MESSAGES.not_in_plan) return "not_in_plan";
  return error === PLAN_REFUSAL_MESSAGES.ended ? "ended" : null;
}
