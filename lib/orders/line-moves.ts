// The lines a station press moves (decision of 2026-11-21): one dish of a table, or a bulk group's lines
// across tables. The press names its lines; each order moves in a transaction of its own, one after another in
// a fixed order, through the same service call every station button uses, so the order lock, the legacy-JSON
// check applies exactly as it always did (Start does not wait for the customer's undo time: it ends it), and an order that has moved on meanwhile
// is skipped without stopping the rest. The moves come back so the screen can offer an Undo for exactly them.
//
// Kitchen and bar move their own station's lines only; the owner and a restaurant admin either.

import { randomUUID } from "node:crypto";
import type { AuditContext } from "@/lib/audit/envelope";
import {
  advanceStationTicket,
  moveStationLinesBack,
  restoreStationLinesBack,
  type ManagerRole,
  type RestoreLine,
  undoStationTicket,
  type ServiceError,
  type Station,
  type StationRole,
} from "@/lib/orders/service";

type Role = ManagerRole | StationRole;

const wrongStation = (role: Role, station: Station) => role !== "restaurant-owner" && role !== "restaurant-admin" && role !== station;

// The lines of one order a press moved (or is asked to move).
// `at` is the stamp the press put on that order's lines; the Undo of the press sends it back (audit F11).
export type LineMove = { orderId: string; lineIds: string[]; at?: string };

// Start (pending to preparing), Ready (preparing to ready) or Served (ready to served) for the named lines. Fails only when nothing at
// all could move; a press that moved some and skipped others reports how many orders it skipped.
export async function advanceLines(input: {
  businessId: string;
  role: Role;
  station: Station;
  to: "preparing" | "ready" | "served";
  moves: LineMove[];
}): Promise<{ ok: true; moves: LineMove[]; skipped: number } | ServiceError> {
  if (wrongStation(input.role, input.station)) return { ok: false, error: `These lines belong to the ${input.station}` };
  const wanted = input.moves.filter((m) => m.lineIds.length > 0).sort((a, b) => (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0));
  if (wanted.length === 0) return { ok: false, error: "Nothing to move" };

  const moves: LineMove[] = [];
  let skipped = 0;
  let firstError: ServiceError | null = null;
  // One press, one preparation-group id: every line this press moves to Preparing carries it, however long the tables
  // take one after another. A line the press skipped (it moved on meanwhile) is left as it is, with no id from this press.
  const preparationGroupId = randomUUID();
  for (const { orderId, lineIds } of wanted) {
    const moved = await advanceStationTicket({
      businessId: input.businessId,
      orderId,
      role: input.role,
      station: input.station,
      to: input.to,
      lineIds,
      preparationGroupId,
    });
    if (moved.ok) moves.push({ orderId, lineIds: moved.movedLineIds, at: moved.at });
    else {
      skipped += 1;
      firstError ??= moved;
    }
  }
  if (moves.length === 0) return firstError ?? { ok: false, error: "Already done", code: "conflict" };
  return { ok: true, moves, skipped };
}

// A card dragged back one column (a mistake found after the Undo has gone): each order's named lines that still sit in
// `from` go back one step, any time. Fails only when nothing at all could move; the moves come back so the screen can
// offer an Undo (moving them forward again) for exactly them.
export async function moveLinesBack(input: {
  businessId: string;
  role: Role;
  station: Station;
  from: "preparing" | "ready";
  moves: LineMove[];
  audit: AuditContext;
}): Promise<{ ok: true; moves: LineMove[]; restore: BackMove[]; skipped: number } | ServiceError> {
  if (wrongStation(input.role, input.station)) return { ok: false, error: `These lines belong to the ${input.station}` };
  const wanted = input.moves.filter((m) => m.lineIds.length > 0).sort((a, b) => (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0));
  if (wanted.length === 0) return { ok: false, error: "Nothing to move back" };
  const moves: LineMove[] = [];
  const restore: BackMove[] = [];
  let skipped = 0;
  let firstError: ServiceError | null = null;
  for (const { orderId, lineIds } of wanted) {
    const moved = await moveStationLinesBack({
      businessId: input.businessId,
      orderId,
      role: input.role,
      station: input.station,
      lineIds,
      from: input.from,
      audit: input.audit,
    });
    if (moved.ok) {
      moves.push({ orderId, lineIds: moved.movedLineIds });
      restore.push({ orderId, at: moved.at, lines: moved.restore });
    } else {
      skipped += 1;
      firstError ??= moved;
    }
  }
  if (moves.length === 0) return firstError ?? { ok: false, error: "Already moved on", code: "conflict" };
  return { ok: true, moves, restore, skipped };
}

// The Undo of a press: each order's lines go back one step, only within the undo window, only for the press named
// by `at`, and only while they still sit where the press put them (audit F11), so a late Undo never destroys newer
// work. If it could not undo anything it says why; if it undid some orders and not others it says how many it skipped.
export async function undoLineMoves(input: {
  businessId: string;
  role: Role;
  station: Station;
  undoOf: "preparing" | "ready" | "served";
  moves: LineMove[];
  /** Who is undoing it: each order's record is written in that order's own transaction. */
  audit: AuditContext;
}): Promise<{ ok: true; skipped: number } | ServiceError> {
  if (wrongStation(input.role, input.station)) return { ok: false, error: `These lines belong to the ${input.station}` };
  if (input.moves.length === 0) return { ok: false, error: "Nothing to undo" };
  let undone = 0;
  let skipped = 0;
  let firstError: ServiceError | null = null;
  for (const move of input.moves) {
    const result = await undoStationTicket({
      businessId: input.businessId,
      orderId: move.orderId,
      role: input.role,
      station: input.station,
      lineIds: move.lineIds,
      undoOf: input.undoOf,
      at: move.at,
      audit: input.audit,
    });
    if (result.ok) undone += 1;
    else if (result.code === "not_pending") skipped += 1; // the table was paid meanwhile: nothing left to undo there
    else {
      skipped += 1;
      firstError ??= result;
    }
  }
  if (undone === 0 && firstError) return firstError;
  return { ok: true, skipped };
}

// One order's part of a move back, as its Undo needs it: when the move happened and what each line had before.
export type BackMove = { orderId: string; at: string; lines: RestoreLine[] };

// The Undo of a move back: each order's lines go forward again with the times the move cleared (see
// restoreStationLinesBack for what is checked). Same reporting as the Undo of a press.
export async function undoMoveBack(input: {
  businessId: string;
  role: Role;
  station: Station;
  from: "preparing" | "ready";
  restore: BackMove[];
  audit: AuditContext;
}): Promise<{ ok: true; skipped: number } | ServiceError> {
  if (wrongStation(input.role, input.station)) return { ok: false, error: `These lines belong to the ${input.station}` };
  if (input.restore.length === 0) return { ok: false, error: "Nothing to undo" };
  let undone = 0;
  let skipped = 0;
  let firstError: ServiceError | null = null;
  for (const move of [...input.restore].sort((a, b) => (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0))) {
    const result = await restoreStationLinesBack({
      businessId: input.businessId,
      orderId: move.orderId,
      role: input.role,
      station: input.station,
      from: input.from,
      at: move.at,
      lines: move.lines,
      audit: input.audit,
    });
    if (result.ok) undone += 1;
    else if (result.code === "not_pending") skipped += 1;
    else {
      skipped += 1;
      firstError ??= result;
    }
  }
  if (undone === 0 && firstError) return firstError;
  return { ok: true, skipped };
}
