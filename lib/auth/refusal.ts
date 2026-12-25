// lib/auth/refusal.ts
// Where to send a person a page has turned away. The "no access" notice (lib/auth/routing.ts) goes only with a real refusal:
// the permission check said no. A page that could not load, or whose check threw (the database did not answer), sends the
// person home quietly: telling them they have no access would be wrong. When it was the restaurant's plan that refused, they go
// to the page the plan does open, and are told that.
import { FORBIDDEN_MESSAGE } from "@/lib/auth/roles";
import { BASIC_HOME, ENDED_HOME, NOT_IN_PLAN_NOTICE, withNoAccessNotice, withNotice } from "@/lib/auth/routing";
import type { PlanRefusal } from "@/lib/plans/features";
import { planRefusalOf } from "@/lib/plans/messages";

export const homeAfterPlanRefusal = (refusal: PlanRefusal): string => (refusal === "ended" ? ENDED_HOME : withNotice(BASIC_HOME, NOT_IN_PLAN_NOTICE));

export function homeAfterRefusal(home: string, error: string | undefined): string {
  const byPlan = planRefusalOf(error);
  if (byPlan) return homeAfterPlanRefusal(byPlan);
  return error === FORBIDDEN_MESSAGE ? withNoAccessNotice(home) : home;
}

/** Was this a "you may not", from the role or from the plan? For routes that answer it with 403 and anything else with 400. */
export const isRefusal = (error: string | undefined): boolean => error === FORBIDDEN_MESSAGE || planRefusalOf(error) !== null;
