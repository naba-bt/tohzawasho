// lib/plans/words.ts
// Plans, days and amounts as people read them, the same on the screens, the invoice and in a refusal. Pure.
import type { Day } from "@/lib/plans/days";
import type { InvoiceKind, PlanChoice } from "@/lib/plans/invoicing";
import type { Period, Plan } from "@/lib/plans/prices";
import type { SubscriptionState } from "@/lib/plans/state";
import { APP_TIME_ZONE } from "@/lib/utils/timezone";

export const PLAN_NAMES: Record<Plan, string> = { basic: "Basic", premium: "Premium" };
export const PERIOD_NAMES: Record<Period, string> = { monthly: "Monthly", yearly: "Yearly" };
export const STATE_NAMES: Record<SubscriptionState, string> = {
  trial: "Trial",
  active: "Active",
  due_soon: "Due soon",
  grace: "Grace",
  expired: "Expired",
};
export const KIND_NAMES: Record<InvoiceKind, string> = {
  trial_end: "First period",
  renewal: "Renewal",
  upgrade: "Upgrade",
  correction: "Correction",
};

/** "Premium, yearly". */
export const choiceText = ({ plan, period }: PlanChoice): string => `${PLAN_NAMES[plan]}, ${period}`;

/** "Nu. 1,480.00". */
export const nu = (amount: number): string =>
  `Nu. ${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "15 Apr 2027". A billing day is a plain date, so no time zone can move it. */
export const dayText = (day: Day): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** "22 Apr 2027, 4:00 am", in Bhutan. */
export const momentText = (moment: Date): string =>
  moment
    .toLocaleString("en-GB", { timeZone: APP_TIME_ZONE, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true })
    .replace(/\u202f/g, " ");

export const daysText = (from: Day, to: Day): string => `${dayText(from)} to ${dayText(to)}`;
