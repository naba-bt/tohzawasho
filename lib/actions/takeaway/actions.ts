// lib/actions/takeaway/actions.ts
"use server";

// Takeaway orders (pickup or delivery): reading the open ones, changing the customer's details and packaging, handing one
// over, cancelling an unpaid one, and the owner's packaging list. Placing a takeaway is createTakeaway in
// lib/actions/order/actions.ts (it shares that file's menu and tax helpers); editing its dishes is updateOrder; paying is
// the ordinary payment action. Every action resolves the caller's permission itself and fails closed.
import { revalidatePath, revalidateTag } from "next/cache";
import { requirePermission } from "@/lib/auth/roles";
import { auditContextFrom } from "@/lib/audit/context";
import { recordAuditAfter } from "@/lib/audit/record";
import { takeawayEnabled } from "@/lib/billing/switches";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import {
  archivePackagingOption,
  cancelTakeaway as cancelTakeawayService,
  cleanPackaging,
  cleanPackagingChoices,
  cleanTakeawayInput,
  createPackagingOption,
  handOverTakeaway as handOverTakeawayService,
  listPackagingOptions,
  packagingOnlyShrinks,
  readTablePackaging,
  readTakeawayRates,
  readTakeaways,
  setTablePackaging,
  updatePackagingOption,
  updateTakeawayDetails,
  type OpenTakeaway,
  type PackagingOptionRow,
  type TablePackaging,
} from "@/lib/orders/takeaway";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalidate(businessId: string) {
  revalidatePath("/owner-dashboard/order");
  revalidateTag(`order-tables-${businessId}`, { expire: 0 });
  revalidateTag(`revenue-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`menu-item-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`peak-hours-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`item-combinations-analytics-${businessId}`, { expire: 0 });
  notifyAnalyticsUpdate(businessId);
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export async function getTakeaways(): Promise<
  { success: true; takeaways: OpenTakeaway[]; rates: { gst: number; service: number } } | { success: false; error: string }
> {
  try {
    const access = await requirePermission("order:view");
    if (!access.ok) return { success: false, error: access.error };
    const [all, rates] = await Promise.all([readTakeaways(access.businessId), readTakeawayRates(access.businessId)]);
    // The customer's phone and the delivery place are for the people who hand the order over, not the kitchen or the bar.
    const seesContact = access.role !== "kitchen" && access.role !== "bar";
    return {
      success: true,
      rates,
      takeaways: seesContact ? all : all.map((t) => {
        const copy = { ...t, phone: "" };
        delete copy.location;
        return copy;
      }),
    };
  } catch (error) {
    console.error("Error reading takeaways:", error);
    return { success: false, error: "Failed to load takeaways" };
  }
}

/** Change the customer, the handover and the packaging of an unpaid takeaway. */
export async function updateTakeaway(data: {
  order_id: string;
  name: string;
  phone: string;
  handover: "pickup" | "delivery";
  location?: string | null;
  packaging_waived?: boolean;
  packaging?: Array<{ optionId: string; quantity: number }>;
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const access = await requirePermission("order:edit");
    if (!access.ok) return { success: false, error: access.error };
    if (typeof data?.order_id !== "string" || !UUID.test(data.order_id)) return { success: false, error: "That is not a valid request" };
    const details = cleanTakeawayInput({
      name: data.name,
      phone: data.phone,
      handover: data.handover,
      location: data.location,
      waived: data.packaging_waived,
      packaging: data.packaging,
    });
    if (!details.ok) return { success: false, error: details.error };
    const done = await updateTakeawayDetails({
      businessId: access.businessId,
      userId: access.userId,
      orderId: data.order_id,
      details: details.value,
      audit: await auditContextFrom(access),
    });
    if (!done.ok) return { success: false, error: done.error };
    invalidate(access.businessId);
    return { success: true };
  } catch (error) {
    console.error("Error updating takeaway:", error);
    return { success: false, error: "Failed to update the takeaway" };
  }
}

/** The packaging on a table's open bill (food packed to take away from a dine-in order). */
export async function getTablePackaging(
  orderId: string,
): Promise<{ success: true; packaging: TablePackaging } | { success: false; error: string }> {
  try {
    const access = await requirePermission("order:view");
    if (!access.ok) return { success: false, error: access.error };
    if (typeof orderId !== "string" || !UUID.test(orderId)) return { success: false, error: "That is not a valid request" };
    const packaging = await readTablePackaging(access.businessId, orderId);
    if (!packaging) return { success: false, error: "Order not found" };
    return { success: true, packaging };
  } catch (error) {
    console.error("Error reading table packaging:", error);
    return { success: false, error: "Failed to load the packaging" };
  }
}

/** Pack leftovers, or food to take away, on a table's open bill: the packaging is added to that bill (waivable). */
export async function updateTablePackaging(data: {
  order_id: string;
  packaging?: Array<{ optionId: string; quantity: number }>;
  packaging_waived?: boolean;
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const access = await requirePermission("order:edit");
    if (!access.ok) return { success: false, error: access.error };
    if (typeof data?.order_id !== "string" || !UUID.test(data.order_id)) return { success: false, error: "That is not a valid request" };
    const choices = cleanPackagingChoices(data.packaging);
    if (!choices.ok) return { success: false, error: choices.error };
    if (!takeawayEnabled()) {
      // Switched off: packaging may still be reduced, taken off or waived (so a mistaken charge can be undone), never added or raised.
      const now = await readTablePackaging(access.businessId, data.order_id);
      const raisesCharge =
        !now ||
        !packagingOnlyShrinks(now.lines, choices.value) ||
        (choices.value.length > 0 && now.waived && data.packaging_waived !== true);
      if (raisesCharge) return { success: false, error: "Takeaway orders are switched off." };
    }
    const done = await setTablePackaging({
      businessId: access.businessId,
      userId: access.userId,
      orderId: data.order_id,
      packaging: choices.value,
      waived: data.packaging_waived === true,
      audit: await auditContextFrom(access),
    });
    if (!done.ok) return { success: false, error: done.error };
    invalidate(access.businessId);
    return { success: true };
  } catch (error) {
    console.error("Error updating table packaging:", error);
    return { success: false, error: "Failed to update the packaging" };
  }
}

/** Hand the takeaway over (collected, or given to the rider): every ready dish becomes served. */
export async function handOverTakeaway(data: {
  order_id: string;
}): Promise<{ success: true; finished: boolean } | { success: false; error: string }> {
  try {
    const access = await requirePermission("order:serve");
    if (!access.ok) return { success: false, error: access.error };
    if (typeof data?.order_id !== "string" || !UUID.test(data.order_id)) return { success: false, error: "That is not a valid request" };
    const done = await handOverTakeawayService({ businessId: access.businessId, orderId: data.order_id });
    if (!done.ok) return { success: false, error: done.error };
    invalidate(access.businessId);
    return { success: true, finished: done.finished };
  } catch (error) {
    console.error("Error handing over takeaway:", error);
    return { success: false, error: "Failed to hand the takeaway over" };
  }
}

/** Cancel a takeaway nobody has paid for (the owner or an admin). */
export async function cancelTakeaway(data: {
  order_id: string;
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const access = await requirePermission("session:write-off");
    if (!access.ok) return { success: false, error: access.error };
    if (typeof data?.order_id !== "string" || !UUID.test(data.order_id)) return { success: false, error: "That is not a valid request" };
    const done = await cancelTakeawayService({
      businessId: access.businessId,
      userId: access.userId,
      orderId: data.order_id,
      audit: await auditContextFrom(access),
    });
    if (!done.ok) return { success: false, error: done.error };
    invalidate(access.businessId);
    return { success: true };
  } catch (error) {
    console.error("Error cancelling takeaway:", error);
    return { success: false, error: "Failed to cancel the takeaway" };
  }
}

// ---------------------------------------------------------------------------
// The owner's packaging list
// ---------------------------------------------------------------------------

type OptionResult = { success: true; option: PackagingOptionRow } | { success: false; error: string };

/** The list the takeaway screens pick from (anyone who takes orders). */
export async function getPackagingOptions(): Promise<{ success: true; options: PackagingOptionRow[] } | { success: false; error: string }> {
  try {
    const access = await requirePermission("order:view");
    if (!access.ok) return { success: false, error: access.error };
    return { success: true, options: await listPackagingOptions(access.businessId) };
  } catch (error) {
    console.error("Error reading packaging list:", error);
    return { success: false, error: "Failed to load the packaging list" };
  }
}

export async function createPackaging(data: { name: string; price: number }): Promise<OptionResult> {
  try {
    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    if (!takeawayEnabled()) return { success: false, error: "Takeaway orders are switched off." };
    const checked = cleanPackaging(data?.name, data?.price);
    if (!checked.ok) return { success: false, error: checked.error };
    const made = await createPackagingOption({ businessId: access.businessId, name: checked.name, price: checked.price });
    if (!made.ok) return { success: false, error: made.error };
    recordAuditAfter(await auditContextFrom(access), {
      action: "packaging.option.create",
      target: { id: made.option.id, label: made.option.name },
      changes: { name: { from: null, to: made.option.name }, price: { from: null, to: made.option.price } },
    });
    revalidatePath("/owner-dashboard/order");
    return { success: true, option: made.option };
  } catch (error) {
    console.error("Error creating packaging:", error);
    return { success: false, error: "Failed to add the packaging" };
  }
}

export async function updatePackaging(data: { id: string; name: string; price: number }): Promise<OptionResult> {
  try {
    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    if (!takeawayEnabled()) return { success: false, error: "Takeaway orders are switched off." };
    if (typeof data?.id !== "string" || !UUID.test(data.id)) return { success: false, error: "That is not a valid request" };
    const checked = cleanPackaging(data.name, data.price);
    if (!checked.ok) return { success: false, error: checked.error };
    const changed = await updatePackagingOption({ businessId: access.businessId, id: data.id, name: checked.name, price: checked.price });
    if (!changed.ok) return { success: false, error: changed.error };
    recordAuditAfter(await auditContextFrom(access), {
      action: "packaging.option.update",
      target: { id: changed.option.id, label: changed.option.name },
      changes: {
        name: { from: changed.before.name, to: changed.option.name },
        price: { from: changed.before.price, to: changed.option.price },
      },
    });
    revalidatePath("/owner-dashboard/order");
    return { success: true, option: changed.option };
  } catch (error) {
    console.error("Error updating packaging:", error);
    return { success: false, error: "Failed to change the packaging" };
  }
}

/** Removing packaging archives it: takeaways that used it keep their copy. */
export async function deletePackaging(data: { id: string }): Promise<OptionResult> {
  try {
    const access = await requirePermission("menu:edit");
    if (!access.ok) return { success: false, error: access.error };
    if (!takeawayEnabled()) return { success: false, error: "Takeaway orders are switched off." };
    if (typeof data?.id !== "string" || !UUID.test(data.id)) return { success: false, error: "That is not a valid request" };
    const gone = await archivePackagingOption({ businessId: access.businessId, id: data.id });
    if (!gone.ok) return { success: false, error: gone.error };
    recordAuditAfter(await auditContextFrom(access), {
      action: "packaging.option.delete",
      target: { id: gone.option.id, label: gone.option.name },
    });
    revalidatePath("/owner-dashboard/order");
    return { success: true, option: gone.option };
  } catch (error) {
    console.error("Error removing packaging:", error);
    return { success: false, error: "Failed to remove the packaging" };
  }
}
