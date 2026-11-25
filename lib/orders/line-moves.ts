// The lines a station press moves (decision of 2026-11-21): one dish of a table, or a bulk group's lines
// across tables. The press names its lines; each order moves in a transaction of its own, one after another in
// a fixed order, through the same service call every station button uses, so the order lock, the legacy-JSON
// check and the customer's undo time apply exactly as they always did, and an order that has moved on meanwhile
// is skipped without stopping the rest. The moves come back so the screen can offer an Undo for exactly them.
//
// Kitchen and bar move their own station's lines only, the owner either.

import { randomUUID } from "node:crypto";
import {
  advanceStationTicket,
  undoStationTicket,
  type ServiceError,
  type Station,
  type StationRole,
} from "@/lib/orders/service";

type Role = "restaurant-owner" | StationRole;

const wrongStation = (role: Role, station: Station) => role !== "restaurant-owner" && role !== station;

// The lines of one order a press moved (or is asked to move).
export type LineMove = { orderId: string; lineIds: string[] };

// Start (pending to preparing) or Ready (preparing to ready) for the named lines. Fails only when nothing at
// all could move; a press that moved some and skipped others reports how many orders it skipped.
export async function advanceLines(input: {
  businessId: string;
  role: Role;
  station: Station;
  to: "preparing" | "ready";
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
    if (moved.ok) moves.push({ orderId, lineIds: moved.movedLineIds });
    else {
      skipped += 1;
      firstError ??= moved;
    }
  }
  if (moves.length === 0) return firstError ?? { ok: false, error: "Already done", code: "conflict" };
  return { ok: true, moves, skipped };
}

// The Undo of a press: each order's lines go back one step, only if they still sit where the press put them
// (the same rule as every station undo, so newer work is never destroyed).
export async function undoLineMoves(input: {
  businessId: string;
  role: Role;
  station: Station;
  undoOf: "preparing" | "ready";
  moves: LineMove[];
}): Promise<{ ok: true } | ServiceError> {
  if (wrongStation(input.role, input.station)) return { ok: false, error: `These lines belong to the ${input.station}` };
  if (input.moves.length === 0) return { ok: false, error: "Nothing to undo" };
  for (const move of input.moves) {
    const undone = await undoStationTicket({
      businessId: input.businessId,
      orderId: move.orderId,
      role: input.role,
      station: input.station,
      lineIds: move.lineIds,
      undoOf: input.undoOf,
    });
    if (!undone.ok && undone.code !== "not_pending") return undone;
  }
  return { ok: true };
}
