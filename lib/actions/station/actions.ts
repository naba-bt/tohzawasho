// lib/actions/station/actions.ts
"use server";

// The station screens (plan 9.2): the kitchen's and the bar's queue, a Start or Ready button per dish (or per
// bulk group), and its 10-second undo. Every action resolves the caller's role itself and fails closed; kitchen and bar
// only ever reach their own station (the service checks it again per line). The owner and a restaurant admin may call
// everything for either station: part 3's "All" view uses that. A station neither cancels a dish nor marks one sold
// out (decision of 2026-11-21): the owner does both from the Tables screen and Menu Setup.

import { revalidatePath, revalidateTag } from "next/cache";
import { requirePermission, type RoleCheck } from "@/lib/auth/roles";
import { auditContextFrom } from "@/lib/audit/context";
import { notifyAnalyticsUpdate } from "@/lib/realtime/eventBus";
import {
  advanceLines as advanceLinesService,
  moveLinesBack as moveLinesBackService,
  undoLineMoves,
  undoMoveBack as undoMoveBackService,
  type BackMove,
  type LineMove,
} from "@/lib/orders/line-moves";
import { PRESS_STAMP } from "@/lib/utils/undo-window";
import {
  readStationCancellations,
  readStationQueue,
  serveReadyLines,
  type ManagerRole,
  unserveLines,
  type Station,
  type StationCancellation,
  type StationTicket,
} from "@/lib/orders/service";

type Caller = {
  businessId: string;
  userId: string;
  role: ManagerRole | "kitchen" | "bar";
  station: Station;
};

// Who is asking, and which station they mean. Kitchen and bar always get their own station,
// whatever the screen sent; only the owner and a restaurant admin choose.
function stationCaller(check: RoleCheck, requested?: Station): Caller | { error: string } {
  if (!check.ok) return { error: check.error };
  const role = check.role as Caller["role"];
  const station = role === "kitchen" || role === "bar" ? role : (requested ?? "kitchen");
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

export async function getStationQueue(
  station?: Station,
): Promise<
  | { success: true; station: Station; tickets: StationTicket[]; cancelled: StationCancellation[] }
  | { success: false; error: string }
> {
  try {
    const caller = stationCaller(await requirePermission("station:view"), station);
    if ("error" in caller) return { success: false, error: caller.error };
    const [tickets, cancelled] = await Promise.all([
      readStationQueue(caller.businessId, caller.station),
      readStationCancellations(caller.businessId, caller.station),
    ]);
    return { success: true, station: caller.station, tickets, cancelled };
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
    if (m.at !== undefined && !(typeof m.at === "string" && PRESS_STAMP.test(m.at))) return null;
    clean.push({ orderId: m.orderId, lineIds: [...new Set(m.lineIds)], ...(m.at ? { at: m.at } : {}) });
  }
  return clean;
}

// Start, Ready or Served for the lines a press names: one dish of a table, or a bulk group's lines across tables.
export async function advanceLines(data: {
  moves: LineMove[];
  to: "preparing" | "ready" | "served";
  station?: Station;
}): Promise<{ success: true; moves: LineMove[]; skipped: number } | { success: false; error: string }> {
  try {
    const caller = stationCaller(await requirePermission("station:advance"), data.station);
    if ("error" in caller) return { success: false, error: caller.error };
    const moves = cleanMoves(data.moves);
    if (!moves || (data.to !== "preparing" && data.to !== "ready" && data.to !== "served")) return { success: false, error: "That is not a valid request" };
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

// A card dragged back one column on the station screen (Preparing to New, Ready to Preparing): no time limit, only lines
// still where the screen saw them. Audited, like the Undo.
export async function moveLinesBack(data: {
  moves: LineMove[];
  from: "preparing" | "ready";
  station?: Station;
}): Promise<{ success: true; moves: LineMove[]; restore: BackMove[]; skipped: number } | { success: false; error: string }> {
  try {
    const access = await requirePermission("station:advance");
    const caller = stationCaller(access, data.station);
    if ("error" in caller || !access.ok) return { success: false, error: "error" in caller ? caller.error : "Not allowed" };
    const moves = cleanMoves(data.moves);
    if (!moves || (data.from !== "preparing" && data.from !== "ready")) return { success: false, error: "That is not a valid request" };
    const moved = await moveLinesBackService({
      businessId: caller.businessId,
      role: caller.role,
      station: caller.station,
      from: data.from,
      moves: moves.map(({ orderId, lineIds }) => ({ orderId, lineIds })),
      audit: await auditContextFrom(access),
    });
    if (!moved.ok) return { success: false, error: moved.error };
    invalidate(caller.businessId);
    return { success: true, moves: moved.moves, restore: moved.restore, skipped: moved.skipped };
  } catch (error) {
    console.error("Error moving lines back:", error);
    return { success: false, error: "Failed to move the dish back" };
  }
}

// What the screen sent back for the Undo of a move back, checked before it reaches SQL: the move's stamp and, per line,
// the times and press id it had. The service then checks the values against the dish itself.
function cleanRestore(restore: unknown): BackMove[] | null {
  if (!Array.isArray(restore) || restore.length === 0 || restore.length > MAX_MOVES) return null;
  const stamp = (v: unknown) => v === null || (typeof v === "string" && PRESS_STAMP.test(v));
  const clean: BackMove[] = [];
  for (const m of restore as Array<Partial<BackMove>>) {
    if (typeof m?.orderId !== "string" || !UUID.test(m.orderId)) return null;
    if (typeof m.at !== "string" || !PRESS_STAMP.test(m.at)) return null;
    if (!Array.isArray(m.lines) || m.lines.length === 0 || m.lines.length > MAX_LINES_PER_MOVE) return null;
    const lines: BackMove["lines"] = [];
    for (const l of m.lines) {
      if (typeof l?.id !== "string" || !UUID.test(l.id)) return null;
      if (!stamp(l.started) || !stamp(l.ready)) return null;
      if (!(l.group === null || (typeof l.group === "string" && UUID.test(l.group)))) return null;
      lines.push({ id: l.id, started: l.started, group: l.group, ready: l.ready });
    }
    clean.push({ orderId: m.orderId, at: m.at, lines });
  }
  return clean;
}

// The 5-second Undo of a card dragged back: the dishes go forward again with the times they had, so they keep their
// place (a new press would stamp now). Only within the window and only for dishes still where the move left them.
export async function undoMoveBack(data: {
  restore: BackMove[];
  from: "preparing" | "ready";
  station?: Station;
}): Promise<{ success: true; skipped: number } | { success: false; error: string }> {
  try {
    const access = await requirePermission("station:advance");
    const caller = stationCaller(access, data.station);
    if ("error" in caller || !access.ok) return { success: false, error: "error" in caller ? caller.error : "Not allowed" };
    const restore = cleanRestore(data.restore);
    if (!restore || (data.from !== "preparing" && data.from !== "ready")) return { success: false, error: "That is not a valid request" };
    const undone = await undoMoveBackService({
      businessId: caller.businessId,
      role: caller.role,
      station: caller.station,
      from: data.from,
      restore,
      audit: await auditContextFrom(access),
    });
    if (!undone.ok) return { success: false, error: undone.error };
    invalidate(caller.businessId);
    return { success: true, skipped: undone.skipped };
  } catch (error) {
    console.error("Error undoing a move back:", error);
    return { success: false, error: "Failed to undo" };
  }
}

// The 5-second Undo of a press: exactly the lines it moved go back one step.
export async function undoLines(data: {
  moves: LineMove[];
  undo_of: "preparing" | "ready" | "served";
  station?: Station;
}): Promise<{ success: true; skipped: number } | { success: false; error: string }> {
  try {
    const access = await requirePermission("station:advance");
    const caller = stationCaller(access, data.station);
    if ("error" in caller || !access.ok) return { success: false, error: "error" in caller ? caller.error : "Not allowed" };
    const moves = cleanMoves(data.moves);
    if (!moves || (data.undo_of !== "preparing" && data.undo_of !== "ready" && data.undo_of !== "served")) return { success: false, error: "That is not a valid request" };
    const undone = await undoLineMoves({
      businessId: caller.businessId,
      role: caller.role,
      station: caller.station,
      undoOf: data.undo_of,
      moves,
      audit: await auditContextFrom(access),
    });
    if (!undone.ok) return { success: false, error: undone.error };
    invalidate(caller.businessId);
    return { success: true, skipped: undone.skipped };
  } catch (error) {
    console.error("Error undoing:", error);
    return { success: false, error: "Failed to undo" };
  }
}

// ---------------------------------------------------------------------------
// Serve (owner and waiter): every ready dish of a table in one tap, with an Undo
// ---------------------------------------------------------------------------

export async function serveTable(data: {
  order_id: string;
}): Promise<{ success: true; movedLineIds: string[]; at: string } | { success: false; error: string }> {
  try {
    const check = await requirePermission("order:serve");
    if (!check.ok) return { success: false, error: check.error };
    const served = await serveReadyLines({
      businessId: check.businessId,
      orderId: data.order_id,
      role: check.role as ManagerRole | "waiter",
    });
    if (!served.ok) return { success: false, error: served.error };
    invalidate(check.businessId);
    return { success: true, movedLineIds: served.movedLineIds, at: served.at };
  } catch (error) {
    console.error("Error serving the table:", error);
    return { success: false, error: "Failed to mark the table served" };
  }
}

export async function undoServe(data: {
  order_id: string;
  line_ids: string[];
  /** The stamp serveTable returned for this press. */
  at?: string;
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const check = await requirePermission("order:serve");
    if (!check.ok) return { success: false, error: check.error };
    if (data.at !== undefined && !(typeof data.at === "string" && PRESS_STAMP.test(data.at))) {
      return { success: false, error: "That is not a valid request" };
    }
    const undone = await unserveLines({
      businessId: check.businessId,
      orderId: data.order_id,
      role: check.role as ManagerRole | "waiter",
      lineIds: data.line_ids,
      at: data.at,
      audit: await auditContextFrom(check),
    });
    if (!undone.ok) return { success: false, error: undone.error };
    invalidate(check.businessId);
    return { success: true };
  } catch (error) {
    console.error("Error undoing serve:", error);
    return { success: false, error: "Failed to undo" };
  }
}
