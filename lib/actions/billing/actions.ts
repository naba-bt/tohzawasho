// lib/actions/billing/actions.ts
// The platform's Billing pages: every restaurant's subscription, invoices and payments (docs/plans/subscription-plans.md, 6.11 and
// 8.2). Seeing them needs platform:billing.view; every change needs platform:billing.manage. What a change does is decided in
// lib/plans/billing.ts; this file checks who asks and what they sent, and drops the restaurant's cached pages afterwards.
"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import type { z } from "zod";
import { auditContextFrom, type AuditContext } from "@/lib/audit/context";
import { requirePermission } from "@/lib/auth/roles";
import { invalidateAvailability } from "@/lib/menu/availability";
import {
  changeEndDate,
  chooseNext,
  issueCorrection,
  issueRenewal,
  issueUpgrade,
  recordPayment,
  reissueInvoice,
  reverseEndDate,
  reversePayment,
  voidInvoice,
  type BillingResult,
} from "@/lib/plans/billing";
import {
  countBillingAttention,
  getBillingOverview,
  getPrintedInvoice,
  getRestaurantBilling,
  type BillingOverview,
  type PrintedInvoice,
  type RestaurantBilling,
} from "@/lib/plans/billing-read";
import {
  choiceInput,
  correctionInput,
  endDateInput,
  paymentInput,
  reissueInput,
  restaurantInput,
  reverseEndDateInput,
  reversePaymentInput,
  upgradeInput,
  voidInput,
} from "@/lib/validations/billing";

type Loaded<T> = { success: true; data: T } | { success: false; error: string };
type Saved<T extends object = object> = { success: true; data: T } | { success: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Runs a read and answers instead of throwing. The cause goes to the log, never to the page. */
async function load<T>(read: () => Promise<T | null>, notFound = "Not found"): Promise<Loaded<T>> {
  try {
    const data = await read();
    return data === null ? { success: false, error: notFound } : { success: true, data };
  } catch (error) {
    console.error("[billing] could not read:", error);
    return { success: false, error: "Could not load the subscriptions. Please try again." };
  }
}

/** Every change goes through here: who asks, what they sent, the change itself, and the restaurant's cached pages. */
async function manage<S extends z.ZodTypeAny, T extends object>(
  schema: S,
  input: unknown,
  run: (input: z.output<S>, audit: AuditContext) => Promise<BillingResult<T>>,
): Promise<Saved<T>> {
  try {
    const guard = await requirePermission("platform:billing.manage");
    if (!guard.ok) return { success: false, error: guard.error };
    const checked = schema.safeParse(input);
    if (!checked.success) return { success: false, error: checked.error.issues[0]?.message ?? "Please check what you entered" };
    const result = await run(checked.data, await auditContextFrom(guard));
    if (!result.ok) return { success: false, error: result.error };
    // The restaurant may be on another plan now, or open again: guests see it within seconds.
    revalidateTag(`menu-${result.businessId}`, { expire: 0 });
    invalidateAvailability(result.businessId);
    revalidatePath("/super-admin-dashboard", "layout");
    revalidatePath("/owner-dashboard", "layout");
    return { success: true, data: result };
  } catch (error) {
    console.error("[billing] a change failed:", error);
    return { success: false, error: "Could not save this. Nothing was changed. Please try again." };
  }
}

export async function getSubscriptions(): Promise<Loaded<BillingOverview>> {
  const guard = await requirePermission("platform:billing.view");
  if (!guard.ok) return { success: false, error: guard.error };
  return load(() => getBillingOverview());
}

/** For the badge in the menu, on every platform page: a number that could not be read is no reason to lose the page. */
export async function getSubscriptionAttention(): Promise<number> {
  const guard = await requirePermission("platform:billing.view");
  if (!guard.ok) return 0;
  const counted = await load(() => countBillingAttention());
  return counted.success ? counted.data : 0;
}

export async function getRestaurantSubscription(businessId: string): Promise<Loaded<RestaurantBilling>> {
  const guard = await requirePermission("platform:billing.view");
  if (!guard.ok) return { success: false, error: guard.error };
  return load(async () => (UUID.test(businessId) ? getRestaurantBilling(businessId) : null));
}

export async function getSubscriptionInvoice(invoiceId: string): Promise<Loaded<PrintedInvoice>> {
  const guard = await requirePermission("platform:billing.view");
  if (!guard.ok) return { success: false, error: guard.error };
  return load(async () => (UUID.test(invoiceId) ? getPrintedInvoice(invoiceId) : null));
}

export async function issueRenewalInvoice(input: z.input<typeof restaurantInput>) {
  return manage(restaurantInput, input, (checked, audit) => issueRenewal(checked, audit));
}

export async function issueUpgradeInvoice(input: z.input<typeof upgradeInput>) {
  return manage(upgradeInput, input, (checked, audit) => issueUpgrade(checked, audit));
}

export async function issueCorrectionInvoice(input: z.input<typeof correctionInput>) {
  return manage(correctionInput, input, (checked, audit) => issueCorrection(checked, audit));
}

export async function cancelInvoice(input: z.input<typeof voidInput>) {
  return manage(voidInput, input, (checked, audit) => voidInvoice(checked, audit));
}

export async function recordSubscriptionPayment(input: z.input<typeof paymentInput>) {
  return manage(paymentInput, input, (checked, audit) => recordPayment(checked, audit));
}

export async function replaceInvoice(input: z.input<typeof reissueInput>) {
  return manage(reissueInput, input, (checked, audit) => reissueInvoice(checked, audit));
}

export async function takeBackPayment(input: z.input<typeof reversePaymentInput>) {
  return manage(reversePaymentInput, input, (checked, audit) => reversePayment(checked, audit));
}

export async function setEndDate(input: z.input<typeof endDateInput>) {
  return manage(endDateInput, input, (checked, audit) => changeEndDate(checked, audit));
}

export async function takeBackEndDate(input: z.input<typeof reverseEndDateInput>) {
  return manage(reverseEndDateInput, input, (checked, audit) => reverseEndDate(checked, audit));
}

export async function chooseNextPlan(input: z.input<typeof choiceInput>) {
  return manage(choiceInput, input, (checked, audit) => chooseNext(checked, audit));
}
