// lib/plans/banner.ts
// The reminder on top of the owner's pages (docs/plans/subscription-plans.md, 8.3), read once per request by the layout.
import { getCurrentUserContext } from "@/lib/auth/business";
import { holdsPermission } from "@/lib/auth/roles";
import { isRestaurantManagerRole } from "@/lib/auth/routing";
import { readOpenBills } from "@/lib/orders/settle";
import { readStanding } from "@/lib/plans/billing-read";
import type { Day } from "@/lib/plans/days";
import { isEnforced } from "@/lib/plans/enforced";
import { billingNotice, settleNotice, shownOnEveryPage, type BillingNotice } from "@/lib/plans/notice";

export interface Banner extends BillingNotice {
  today: Day;
  /** May this person open the Billing page? */
  opens: boolean;
}

/** Null for staff (a reminder about money does not belong on a kitchen screen) and when there is nothing to say. */
export async function readBanner(): Promise<Banner | null> {
  const context = await getCurrentUserContext();
  if (!context?.businessId || !isRestaurantManagerRole(context.role)) return null;
  const [standing, open] = await Promise.all([readStanding(context.businessId), readOpenBills(context.businessId)]);
  if (!standing) return null;
  const about = billingNotice(standing, isEnforced());
  // One banner at a time: what has run out comes first, then the open bills, which cannot be settled any more after some days.
  const notice = !about?.late && open && open.bills.length > 0 ? settleNotice(open.bills.length, new Date(open.until)) : about;
  if (!notice || !shownOnEveryPage(notice, isEnforced())) return null;
  const opens = await holdsPermission("billing:view");
  // The invoice and its amount are for whoever may see the subscription.
  return { ...notice, ask: opens ? notice.ask : null, today: standing.today, opens };
}
