// lib/actions/station/actions.ts
"use server";

// The station screens (plan 9.2): the kitchen's and the bar's queue, the one big button per ticket,
// its 10-second undo, the pending-line cancel and the one-tap "sold out". Every action resolves the
// caller's role itself and fails closed; kitchen and bar only ever reach their own station (the
// service checks it again per line). The owner may call everything for either station: part 3's
// "All" view uses that.

import { revalidatePath, revalidateTag } from "next/cache";
import { pool } from "@/lib/db";
import { OWNER_ONLY, OWNER_OR_WAITER, requireRole } from "@/lib/auth/roles";
import { invalidateAvailability } from "@/lib/menu/availability";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import type { Order } from "@/lib/types/order";
import {
  advanceBatch,
  readPrepList,
  sendBatchNow as sendBatchNowService,
  undoBatchMoves,
  type BatchMove,
  type PrepBatch,
} from "@/lib/orders/batches";
import {
  advanceStationTicket,
  cancelPendingLine,
  readReadyLines,
  readStationCounts,
  readStationQueue,
  serveReadyLines,
  undoStationTicket,
  unserveLines,
  type ReadyTable,
  type Station,
  type StationCounts,
  type StationTicket,
} from "@/lib/orders/service";

const STATION_SCREEN_ROLES = ["restaurant-owner", "kitchen", "bar"] as const;

type Caller = {
  businessId: string;
  userId: string;
  role: "restaurant-owner" | "kitchen" | "bar";
  station: Station;
};

// Who is asking, and which station they mean. Kitchen and bar always get their own station,
// whatever the screen sent; only the owner chooses.
async function stationCaller(requested?: Station): Promise<Caller | { error: string }> {
  const check = await requireRole(STATION_SCREEN_ROLES);
  if (!check.ok) return { error: check.error };
  const role = check.role as Caller["role"];
  const station = role === "restaurant-owner" ? (requested ?? "kitchen") : role;
  return { businessId: check.businessId, userId: check.userId, role, station };
}

function invalidate(businessId: string) {
  revalidatePath("/owner-dashboard/order");
  revalidateTag(`order-tables-${businessId}`, { expire: 0 });
  // A station press changes line statuses, which the analytics read; drop the same tags the
  // owner's updateItemStatus drops, so analytics do not lag the cache's 5 minutes behind.
  revalidateTag(`revenue-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`menu-item-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`peak-hours-analytics-${businessId}`, { expire: 0 });
  revalidateTag(`item-combinations-analytics-${businessId}`, { expire: 0 });
  notifyAnalyticsUpdate(businessId);
}

// A sold-out change is a menu change: the owner's menu setup (cached 300 s), the staff ordering
// check and the customers' sold-out poll all read these caches, so they are dropped the same way
// the menu actions drop them (invalidateMenuCache there; the helper cannot be shared because a
// "use server" file may only export async functions).
function invalidateMenu(businessId: string) {
  revalidateTag(`menu-${businessId}`, { expire: 0 });
  invalidateAvailability(businessId);
  revalidatePath("/owner-dashboard/order");
  revalidatePath("/owner-dashboard/menu-setup");
}

// The restaurant's prep list window, 0 = off. A missing row means the defaults, which is off (migration 024):
// a restaurant batches only after its owner chose a window in Settings.
async function readWindowMinutes(businessId: string): Promise<number> {
  const { rows } = await pool.query<{ batch_window_minutes: number }>(
    `SELECT batch_window_minutes FROM public.business_settings WHERE business_id = $1`,
    [businessId],
  );
  return rows[0]?.batch_window_minutes ?? 0;
}

// windowMinutes tells the screen whether to show the Prep list tab at all.
export async function getStationQueue(
  station?: Station,
): Promise<
  { success: true; station: Station; tickets: StationTicket[]; windowMinutes: number } | { success: false; error: string }
> {
  try {
    const caller = await stationCaller(station);
    if ("error" in caller) return { success: false, error: caller.error };
    const [tickets, windowMinutes] = await Promise.all([
      readStationQueue(caller.businessId, caller.station),
      readWindowMinutes(caller.businessId),
    ]);
    return { success: true, station: caller.station, tickets, windowMinutes };
  } catch (error) {
    console.error("Error reading station queue:", error);
    return { success: false, error: "Failed to load the queue" };
  }
}

// The prep list (plan 13): what the station has to make, added up across tables, batch by batch.
export async function getPrepList(
  station?: Station,
): Promise<
  { success: true; station: Station; batches: PrepBatch[]; windowMinutes: number } | { success: false; error: string }
> {
  try {
    const caller = await stationCaller(station);
    if ("error" in caller) return { success: false, error: caller.error };
    const [batches, windowMinutes] = await Promise.all([
      readPrepList(caller.businessId, caller.station),
      readWindowMinutes(caller.businessId),
    ]);
    return { success: true, station: caller.station, batches, windowMinutes };
  } catch (error) {
    console.error("Error reading the prep list:", error);
    return { success: false, error: "Failed to load the prep list" };
  }
}

// Start batch and Mark all ready: the ticket's one big button, for every table of the batch at once.
export async function advanceBatchLines(data: {
  batch_id: string;
  to: "preparing" | "ready";
  station?: Station;
}): Promise<{ success: true; moves: BatchMove[]; skipped: number } | { success: false; error: string }> {
  try {
    const caller = await stationCaller(data.station);
    if ("error" in caller) return { success: false, error: caller.error };
    const moved = await advanceBatch({
      businessId: caller.businessId,
      batchId: data.batch_id,
      role: caller.role,
      station: caller.station,
      to: data.to,
    });
    if (!moved.ok) return { success: false, error: moved.error };
    invalidate(caller.businessId);
    return { success: true, moves: moved.moves, skipped: moved.skipped };
  } catch (error) {
    console.error("Error advancing batch:", error);
    return { success: false, error: "Failed to update the batch" };
  }
}

export async function undoBatchLines(data: {
  moves: BatchMove[];
  undo_of: "preparing" | "ready";
  station?: Station;
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const caller = await stationCaller(data.station);
    if ("error" in caller) return { success: false, error: caller.error };
    const undone = await undoBatchMoves({
      businessId: caller.businessId,
      role: caller.role,
      station: caller.station,
      undoOf: data.undo_of,
      moves: data.moves,
    });
    if (!undone.ok) return { success: false, error: undone.error };
    invalidate(caller.businessId);
    return { success: true };
  } catch (error) {
    console.error("Error undoing batch:", error);
    return { success: false, error: "Failed to undo" };
  }
}

// "Send now": close the open batch before its time runs out.
export async function sendBatchNow(data: {
  station?: Station;
}): Promise<{ success: true; closed: boolean } | { success: false; error: string }> {
  try {
    const caller = await stationCaller(data.station);
    if ("error" in caller) return { success: false, error: caller.error };
    const sent = await sendBatchNowService({ businessId: caller.businessId, role: caller.role, station: caller.station });
    if (!sent.ok) return { success: false, error: sent.error };
    return { success: true, closed: sent.batchId !== null };
  } catch (error) {
    console.error("Error sending the batch:", error);
    return { success: false, error: "Failed to send the batch" };
  }
}

export async function advanceTicket(data: {
  order_id: string;
  to: "preparing" | "ready";
  station?: Station;
}): Promise<{ success: true; order: Order; movedLineIds: string[] } | { success: false; error: string }> {
  try {
    const caller = await stationCaller(data.station);
    if ("error" in caller) return { success: false, error: caller.error };
    const moved = await advanceStationTicket({
      businessId: caller.businessId,
      orderId: data.order_id,
      role: caller.role,
      station: caller.station,
      to: data.to,
    });
    if (!moved.ok) return { success: false, error: moved.error };
    invalidate(caller.businessId);
    return { success: true, order: moved.order, movedLineIds: moved.movedLineIds };
  } catch (error) {
    console.error("Error advancing ticket:", error);
    return { success: false, error: "Failed to update the ticket" };
  }
}

export async function undoTicket(data: {
  order_id: string;
  line_ids: string[];
  undo_of: "preparing" | "ready";
  station?: Station;
}): Promise<{ success: true; order: Order } | { success: false; error: string }> {
  try {
    const caller = await stationCaller(data.station);
    if ("error" in caller) return { success: false, error: caller.error };
    const undone = await undoStationTicket({
      businessId: caller.businessId,
      orderId: data.order_id,
      role: caller.role,
      station: caller.station,
      lineIds: data.line_ids,
      undoOf: data.undo_of,
    });
    if (!undone.ok) return { success: false, error: undone.error };
    invalidate(caller.businessId);
    return { success: true, order: undone.order };
  } catch (error) {
    console.error("Error undoing ticket:", error);
    return { success: false, error: "Failed to undo" };
  }
}

export async function cancelLine(data: {
  order_id: string;
  line_id: string;
  reason: string;
}): Promise<{ success: true; order: Order } | { success: false; error: string }> {
  try {
    const caller = await stationCaller();
    if ("error" in caller) return { success: false, error: caller.error };
    const cancelled = await cancelPendingLine({
      businessId: caller.businessId,
      orderId: data.order_id,
      userId: caller.userId,
      role: caller.role,
      lineId: data.line_id,
      reason: data.reason,
    });
    if (!cancelled.ok) return { success: false, error: cancelled.error };
    invalidate(caller.businessId);
    return { success: true, order: cancelled.order };
  } catch (error) {
    console.error("Error cancelling line:", error);
    return { success: false, error: "Failed to cancel the item" };
  }
}

// One tap on the ticket marks a dish sold out (plan 9.2, D10). Kitchen and bar may do it only for a
// dish their own station makes, and may only turn availability OFF; turning it back on is the
// owner's (the existing menu setup screen). The guard lives in the SQL so there is no gap between
// the check and the write.
export async function markItemSoldOut(data: {
  menu_item_id: string;
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const caller = await stationCaller();
    if ("error" in caller) return { success: false, error: caller.error };
    const { rowCount } = await pool.query(
      `UPDATE public.menu_items mi
          SET is_available = false, updated_at = now()
         FROM public.menu_categories mc
        WHERE mi.id = $1 AND mc.id = mi.category_id AND mc.business_id = $2
          AND ($3 OR public.effective_station($2, $1) = $4)`,
      [data.menu_item_id, caller.businessId, caller.role === "restaurant-owner", caller.station],
    );
    if (!rowCount) return { success: false, error: "This dish is not one your station makes" };
    invalidateMenu(caller.businessId);
    return { success: true };
  } catch (error) {
    console.error("Error marking item sold out:", error);
    return { success: false, error: "Failed to mark the dish sold out" };
  }
}

// The undo of one's own sold-out tap, within its 15-second window. After that only the owner can
// bring a dish back (menu setup), so a mistap is cheap but the owner's rule (D10) still holds.
export async function undoItemSoldOut(data: {
  menu_item_id: string;
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const caller = await stationCaller();
    if ("error" in caller) return { success: false, error: caller.error };
    const { rowCount } = await pool.query(
      `UPDATE public.menu_items mi
          SET is_available = true, updated_at = now()
         FROM public.menu_categories mc
        WHERE mi.id = $1 AND mc.id = mi.category_id AND mc.business_id = $2
          AND mi.is_available = false
          AND ($3 OR (public.effective_station($2, $1) = $4
                      AND mi.updated_at > now() - interval '15 seconds'))`,
      [data.menu_item_id, caller.businessId, caller.role === "restaurant-owner", caller.station],
    );
    if (!rowCount) return { success: false, error: "The undo window has passed; ask the owner" };
    invalidateMenu(caller.businessId);
    return { success: true };
  } catch (error) {
    console.error("Error undoing sold out:", error);
    return { success: false, error: "Failed to undo" };
  }
}

// ---------------------------------------------------------------------------
// The "To serve" list (owner and waiter): ready lines across all tables and both stations
// ---------------------------------------------------------------------------

export async function getToServe(): Promise<
  { success: true; tables: ReadyTable[] } | { success: false; error: string }
> {
  try {
    const check = await requireRole(OWNER_OR_WAITER);
    if (!check.ok) return { success: false, error: check.error };
    return { success: true, tables: await readReadyLines(check.businessId) };
  } catch (error) {
    console.error("Error reading the to-serve list:", error);
    return { success: false, error: "Failed to load the list" };
  }
}

export async function serveTable(data: {
  order_id: string;
}): Promise<{ success: true; movedLineIds: string[] } | { success: false; error: string }> {
  try {
    const check = await requireRole(OWNER_OR_WAITER);
    if (!check.ok) return { success: false, error: check.error };
    const served = await serveReadyLines({
      businessId: check.businessId,
      orderId: data.order_id,
      role: check.role as "restaurant-owner" | "waiter",
    });
    if (!served.ok) return { success: false, error: served.error };
    invalidate(check.businessId);
    return { success: true, movedLineIds: served.movedLineIds };
  } catch (error) {
    console.error("Error serving the table:", error);
    return { success: false, error: "Failed to mark the table served" };
  }
}

export async function undoServe(data: {
  order_id: string;
  line_ids: string[];
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const check = await requireRole(OWNER_OR_WAITER);
    if (!check.ok) return { success: false, error: check.error };
    const undone = await unserveLines({
      businessId: check.businessId,
      orderId: data.order_id,
      role: check.role as "restaurant-owner" | "waiter",
      lineIds: data.line_ids,
    });
    if (!undone.ok) return { success: false, error: undone.error };
    invalidate(check.businessId);
    return { success: true };
  } catch (error) {
    console.error("Error undoing serve:", error);
    return { success: false, error: "Failed to undo" };
  }
}

// What each station has waiting, for the owner's Kitchen | Bar tabs.
export async function getStationCounts(): Promise<
  { success: true; counts: StationCounts } | { success: false; error: string }
> {
  try {
    const check = await requireRole(OWNER_ONLY);
    if (!check.ok) return { success: false, error: check.error };
    return { success: true, counts: await readStationCounts(check.businessId) };
  } catch (error) {
    console.error("Error reading station counts:", error);
    return { success: false, error: "Failed to load the counts" };
  }
}
