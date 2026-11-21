// lib/actions/station/actions.ts
"use server";

// The station screens (plan 9.2): the kitchen's and the bar's queue, a Start or Ready button per dish (or per
// bulk group), and its 10-second undo. Every action resolves the caller's role itself and fails closed; kitchen and bar
// only ever reach their own station (the service checks it again per line). The owner may call everything
// for either station: part 3's "All" view uses that. A station neither cancels a dish nor marks one sold
// out (decision of 2026-11-21): the owner does both from the Tables screen and Menu Setup.

import { revalidatePath, revalidateTag } from "next/cache";
import { pool } from "@/lib/db";
import { OWNER_ONLY, OWNER_OR_WAITER, requireRole } from "@/lib/auth/roles";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import { advanceLines as advanceLinesService, undoLineMoves, type LineMove } from "@/lib/orders/line-moves";
import {
  readReadyLines,
  readStationCounts,
  readStationQueue,
  serveReadyLines,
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

// The restaurant's bulk-grouping window, 0 = off. A missing row means the defaults, which is off (migration 024):
// a restaurant groups orders only after its owner chose a window in Settings.
async function readWindowMinutes(businessId: string): Promise<number> {
  const { rows } = await pool.query<{ batch_window_minutes: number }>(
    `SELECT batch_window_minutes FROM public.business_settings WHERE business_id = $1`,
    [businessId],
  );
  return rows[0]?.batch_window_minutes ?? 0;
}

// windowMinutes tells the screen whether a window is on (the extra bell when one closes).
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MOVES = 100;
const MAX_LINES_PER_MOVE = 200;

// What the screen sent, checked before it reaches SQL: a list of orders, each with the lines to move.
function cleanMoves(moves: unknown): LineMove[] | null {
  if (!Array.isArray(moves) || moves.length === 0 || moves.length > MAX_MOVES) return null;
  const clean: LineMove[] = [];
  for (const m of moves as Array<Partial<LineMove>>) {
    if (typeof m?.orderId !== "string" || !UUID.test(m.orderId)) return null;
    if (!Array.isArray(m.lineIds) || m.lineIds.length === 0 || m.lineIds.length > MAX_LINES_PER_MOVE) return null;
    if (!m.lineIds.every((id) => typeof id === "string" && UUID.test(id))) return null;
    clean.push({ orderId: m.orderId, lineIds: [...new Set(m.lineIds)] });
  }
  return clean;
}

// Start or Ready for the lines a press names: one dish of a table, or a bulk group's lines across tables.
export async function advanceLines(data: {
  moves: LineMove[];
  to: "preparing" | "ready";
  station?: Station;
}): Promise<{ success: true; moves: LineMove[]; skipped: number } | { success: false; error: string }> {
  try {
    const caller = await stationCaller(data.station);
    if ("error" in caller) return { success: false, error: caller.error };
    const moves = cleanMoves(data.moves);
    if (!moves || (data.to !== "preparing" && data.to !== "ready")) return { success: false, error: "That is not a valid request" };
    const moved = await advanceLinesService({
      businessId: caller.businessId,
      role: caller.role,
      station: caller.station,
      to: data.to,
      moves,
    });
    if (!moved.ok) return { success: false, error: moved.error };
    invalidate(caller.businessId);
    return { success: true, moves: moved.moves, skipped: moved.skipped };
  } catch (error) {
    console.error("Error moving lines:", error);
    return { success: false, error: "Failed to update the order" };
  }
}

// The 10-second Undo of a press: exactly the lines it moved go back one step.
export async function undoLines(data: {
  moves: LineMove[];
  undo_of: "preparing" | "ready";
  station?: Station;
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const caller = await stationCaller(data.station);
    if ("error" in caller) return { success: false, error: caller.error };
    const moves = cleanMoves(data.moves);
    if (!moves || (data.undo_of !== "preparing" && data.undo_of !== "ready")) return { success: false, error: "That is not a valid request" };
    const undone = await undoLineMoves({
      businessId: caller.businessId,
      role: caller.role,
      station: caller.station,
      undoOf: data.undo_of,
      moves,
    });
    if (!undone.ok) return { success: false, error: undone.error };
    invalidate(caller.businessId);
    return { success: true };
  } catch (error) {
    console.error("Error undoing:", error);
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
