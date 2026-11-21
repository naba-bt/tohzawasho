// lib/actions/station/actions.ts
"use server";

// The station screens (plan 9.2): the kitchen's and the bar's queue, the one big button per ticket,
// and its 10-second undo. Every action resolves the caller's role itself and fails closed; kitchen and bar
// only ever reach their own station (the service checks it again per line). The owner may call everything
// for either station: part 3's "All" view uses that. A station neither cancels a dish nor marks one sold
// out (decision of 2026-11-21): the owner does both from the Tables screen and Menu Setup.

import { revalidatePath, revalidateTag } from "next/cache";
import { pool } from "@/lib/db";
import { OWNER_ONLY, OWNER_OR_WAITER, requireRole } from "@/lib/auth/roles";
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
