// lib/plans/features.ts
// Which plan each restaurant permission needs (docs/plans/subscription-plans.md, sections 3, 9.1 and 12.4).
//
// THE RULE: what is not in Basic is in Premium. The list is complete by type, so a new restaurant permission does not compile
// until it is put in one of the three, and a test holds Basic to the agreed list so nothing slips into it by accident.
// Platform permissions are not here: our own staff have no restaurant and no plan.
import type { Permission, Role } from "@/lib/auth/permissions";
import type { EffectivePlan, PlanAccess } from "@/lib/plans/state";

type PlatformPermission = Extract<
  Permission,
  `platform:${string}` | `platform-admin:${string}` | `signup:${string}` | `restaurant:${string}`
>;
export type BusinessPermission = Exclude<Permission, PlatformPermission>;

/** always: even when the subscription has ended, or the owner could not pay. basic: in both plans. */
export type PlanNeeded = "always" | "basic" | "premium";

export const PERMISSION_PLAN: Record<BusinessPermission, PlanNeeded> = {
  "billing:view": "always",
  "billing:manage": "always",

  "menu:view": "basic",
  "menu:edit": "basic",
  "table:manage": "basic",
  "qr-card:edit": "basic",
  "waiter-call:answer": "basic",
  "waiter-call:configure": "basic",

  "settings:manage": "premium", // not the Profile page: that goes by who the owner is, and works on every plan and after it has ended
  "finance-settings:manage": "premium",
  "analytics:view": "premium",
  "staff:manage": "premium",
  "restaurant-admin:manage": "premium",
  "permissions:delegate": "premium",
  "account-audit:view": "premium",
  "audit:view": "premium",
  "access-log:view": "premium",
  "order:view": "premium",
  "order:create": "premium",
  "order:edit": "premium",
  "order:serve": "premium",
  "order:add-with-status": "premium",
  "order:item-status": "premium",
  "station:view": "premium",
  "station:advance": "premium",
  "session:answer": "premium",
  "session:write-off": "premium",
  "payment:record": "premium",
  "payment:correct": "premium",
  "payment:combine": "premium",
  "payment:discount": "premium",
  "payment:history": "premium",
  "day:close": "premium",
  "day:reopen": "premium",
  "receipt:view": "premium",
  "push:receive": "premium",
};

/** Does the plan include this? Only the plan: whether the role may do it is still asked separately (lib/auth/permissions.ts). */
export function planIncludes(plan: EffectivePlan, permission: BusinessPermission): boolean {
  const needed = PERMISSION_PLAN[permission];
  if (needed === "always") return true;
  return plan === "premium" || plan === needed;
}

/**
 * What an owner who just moved to Basic may still do, for the bills that were open at that moment: exactly these four
 * (section 6.6). Knowing only a permission, planRefusal lets them through; which bill it is about is checked where the bill
 * is known (assertEntitled in lib/auth/entitlement.ts).
 */
const TO_SETTLE_OPEN_BILLS: readonly Permission[] = ["payment:record", "payment:combine", "session:write-off", "receipt:view"];

/** not_in_plan: the plan does not include it. ended: the subscription is over. */
export type PlanRefusal = "not_in_plan" | "ended";

/** Why the plan refuses this, or null when it does not. Whether the ROLE may do it is asked separately, and first. */
export function planRefusal(access: PlanAccess, role: Role, permission: Permission): PlanRefusal | null {
  const { plan, settleBefore } = access;
  // Staff accounts are part of Premium, so below it only the owner has anything: a waiter who is still signed in when the
  // plan changes does not keep the parts of their work that Basic happens to include.
  const mayUseThePlan = plan === "premium" || role === "restaurant-owner";
  if (mayUseThePlan && planIncludes(plan, permission as BusinessPermission)) return null;
  if (plan === "none") return "ended";
  if (mayUseThePlan && settleBefore !== null && TO_SETTLE_OPEN_BILLS.includes(permission)) return null;
  return "not_in_plan";
}

/** What guests may use on each plan (section 9.5). The owner's own switches still apply on top. */
export interface GuestAccess {
  menu: boolean;
  /** Ordering from the phone, joining a table and takeaway. */
  ordering: boolean;
  waiterCall: boolean;
}

export const GUEST_ACCESS: Record<EffectivePlan, GuestAccess> = {
  premium: { menu: true, ordering: true, waiterCall: true },
  basic: { menu: true, ordering: false, waiterCall: true },
  none: { menu: false, ordering: false, waiterCall: false },
};
