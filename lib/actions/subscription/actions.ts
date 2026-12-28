// lib/actions/subscription/actions.ts
"use server";

// A restaurant's own subscription, for its Billing page (docs/plans/subscription-plans.md, 8.1), and the bills left open when it
// moved to Basic (6.6). The restaurant always comes from the signed-in person, never from the request. They can do two things
// themselves: ask for Premium now, and choose the plan of the next renewal. Neither gives them anything before we have recorded
// a payment; everything else is the platform's (lib/actions/billing/actions.ts).
import { revalidatePath, revalidateTag } from "next/cache";
import type { z } from "zod";
import { auditContextFrom, type AuditContext } from "@/lib/audit/context";
import { EntitlementLost } from "@/lib/auth/entitlement";
import { requirePermission } from "@/lib/auth/roles";
import { readOpenBills, serveToSettle, type OpenBills, type ServedToSettle } from "@/lib/orders/settle";
import { chooseNext, issueUpgrade, type BillingResult } from "@/lib/plans/billing";
import { getOwnerBilling, getOwnerInvoice, type InvoiceToPrint, type OwnerBilling } from "@/lib/plans/owner-read";
import { myChoiceInput, myUpgradeInput } from "@/lib/validations/billing";

type Loaded<T> = { success: true; data: T } | { success: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = "Not found";

async function load<T>(what: string, read: () => Promise<T | null>): Promise<Loaded<T>> {
  try {
    const data = await read();
    return data === null ? { success: false, error: NOT_FOUND } : { success: true, data };
  } catch (error) {
    console.error(`Error reading ${what}:`, error);
    return { success: false, error: `Could not load ${what}. Please try again.` };
  }
}

export async function getMySubscription(): Promise<Loaded<OwnerBilling>> {
  const access = await requirePermission("billing:view");
  if (!access.ok) return { success: false, error: access.error };
  return load("your subscription", () => getOwnerBilling(access.businessId));
}

/** An invoice of another restaurant gives the same answer as one that does not exist. */
export async function getMyInvoice(invoiceId: string): Promise<Loaded<InvoiceToPrint>> {
  const access = await requirePermission("billing:view");
  if (!access.ok) return { success: false, error: access.error };
  return load("the invoice", async () => (UUID.test(invoiceId) ? getOwnerInvoice(access.businessId, invoiceId) : null));
}

/** Both changes go through here: who asks, what they sent, and the change, for their own restaurant. */
async function changeMine<S extends z.ZodTypeAny, T extends object>(
  schema: S,
  input: unknown,
  run: (input: z.output<S>, businessId: string, audit: AuditContext) => Promise<BillingResult<T>>,
): Promise<Loaded<T>> {
  try {
    const access = await requirePermission("billing:manage");
    if (!access.ok) return { success: false, error: access.error };
    const checked = schema.safeParse(input);
    if (!checked.success) return { success: false, error: checked.error.issues[0]?.message ?? "Please check what you chose" };
    const result = await run(checked.data, access.businessId, await auditContextFrom(access));
    if (!result.ok) return { success: false, error: result.error };
    revalidatePath("/owner-dashboard", "layout"); // the reminder on every page may name another invoice now
    revalidatePath("/super-admin-dashboard", "layout");
    return { success: true, data: result };
  } catch (error) {
    console.error("Error changing a restaurant's own subscription:", error);
    return { success: false, error: "Could not save this. Nothing was changed. Please try again." };
  }
}

/** Issues the invoice that brings Premium, exactly as it was shown. Premium starts when we have recorded its payment. */
export async function upgradeMyPlan(input: z.input<typeof myUpgradeInput>) {
  return changeMine(myUpgradeInput, input, ({ shown }, businessId, audit) => issueUpgrade({ businessId, newPeriod: null, shown, unlessOpen: true }, audit));
}

export async function chooseMyNextPlan(input: z.input<typeof myChoiceInput>) {
  return changeMine(myChoiceInput, input, (choice, businessId, audit) => chooseNext({ businessId, ...choice }, audit));
}

/** Not found when there is nothing to settle, which is nearly always. */
export async function getOpenBills(): Promise<Loaded<OpenBills>> {
  const access = await requirePermission("payment:record");
  if (!access.ok) return { success: false, error: access.error };
  return load("the open bills", () => readOpenBills(access.businessId));
}

/** Before its payment: the dishes nobody marked as served are, on a bill from before the move to Basic. */
export async function markServedToSettle(orderId: string): Promise<ServedToSettle> {
  const access = await requirePermission("payment:record");
  if (!access.ok) return { ok: false, error: access.error };
  if (typeof orderId !== "string" || !UUID.test(orderId)) return { ok: false, error: "That bill is not valid" };
  try {
    const { businessId, role } = access;
    const done = await serveToSettle({ businessId, orderId, entitlement: { role, businessId, permission: "payment:record" }, audit: await auditContextFrom(access) });
    if (done.ok) {
      revalidateTag(`order-tables-${businessId}`, { expire: 0 });
      revalidatePath("/owner-dashboard/billing");
    }
    return done;
  } catch (error) {
    if (error instanceof EntitlementLost) return { ok: false, error: error.message };
    console.error("Error marking a bill as served:", error);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}
