// The prep list (plan 13): what a station has to make, added up across tables per batch, and the actions
// on a whole batch. A batch is a view and a notification, never a delay (13.1): its lines are on the
// ticket queue the moment they are placed, and everything here reads and moves the same lines.
//
// Privacy and roles follow the ticket queue: no names, only the station's own lines, kitchen and bar on
// their own station only, the owner on either.

import { pool } from "@/lib/db";
import {
  advanceStationTicket,
  inUndoWindow,
  resyncStaleOrders,
  undoStationTicket,
  type ServiceError,
  type Station,
  type StationRole,
} from "@/lib/orders/service";

export type PrepTable = { table_number: string; quantity: number };

// One row of the prep list: the same dish, size and note, added up across tables. A different note is a
// different row ("no onions" is not merged with plain, E43).
export type PrepGroup = {
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  note: string | null;
  quantity: number; // still to make: not started plus started
  started: number; // of those, already being made
  tables: PrepTable[];
};

// A line cancelled after its batch was announced: "minus 1 Pork Momo, T4" (E38).
export type PrepRemoval = { item_name: string; size_name: string; quantity: number; table_number: string };

export type PrepBatch = {
  id: string;
  status: "open" | "sent" | "done";
  opened_at: string;
  closes_at: string;
  closed_at: string | null;
  portions: number;
  dishes: number;
  tables: number;
  // Lines still inside their customer's undo time: Start batch leaves them for the next tap.
  just_sent: number;
  groups: PrepGroup[];
  removed: PrepRemoval[];
};

const isoOf = (value: string | Date): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

// The batches a station still has work in: the one collecting lines now, and every closed batch with a line
// that is not ready yet. A batch whose last line is ready drops off; a batch whose line is taken back (an
// undo of Ready) comes back, because the list looks at the lines, not at the batch's stored status.
export async function readPrepList(businessId: string, station: Station): Promise<PrepBatch[]> {
  await resyncStaleOrders(businessId);

  const batches = await pool.query<{
    id: string;
    status: PrepBatch["status"];
    opened_at: string | Date;
    closes_at: string | Date;
    closed_at: string | Date | null;
  }>(
    `SELECT b.id, b.status, b.opened_at, b.closes_at, b.closed_at
       FROM public.batches b
      WHERE b.business_id = $1 AND b.station = $2
        AND (b.status = 'open' OR EXISTS (
              SELECT 1 FROM public.order_items i JOIN public.orders o ON o.id = i.order_id
               WHERE i.batch_id = b.id AND i.status IN ('pending','preparing') AND o.payment_status = 'pending'))
      ORDER BY b.opened_at, b.id`,
    [businessId, station],
  );
  if (batches.rows.length === 0) return [];
  const ids = batches.rows.map((b) => b.id);

  const lines = await pool.query<{
    batch_id: string;
    menu_item_id: string;
    size_id: string;
    item_name: string;
    size_name: string;
    quantity: number;
    note: string | null;
    status: "pending" | "preparing";
    table_number: string;
    just_sent: boolean;
  }>(
    `SELECT i.batch_id, i.menu_item_id, i.size_id, i.item_name, i.size_name, i.quantity, i.note, i.status,
            coalesce(t.table_number, '?') AS table_number,
            (i.status = 'pending' AND ${inUndoWindow("i")}) AS just_sent
       FROM public.order_items i
       JOIN public.orders o ON o.id = i.order_id AND o.business_id = i.business_id
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
      WHERE i.business_id = $1 AND i.station = $2 AND i.batch_id = ANY($3::uuid[])
        AND i.status IN ('pending','preparing') AND o.payment_status = 'pending'
      ORDER BY i.item_name, i.size_name, i.seq`,
    [businessId, station, ids],
  );

  const removals = await pool.query<{ batch_id: string; item_name: string; size_name: string; quantity: number; table_number: string }>(
    `SELECT i.batch_id, i.item_name, i.size_name, i.quantity, coalesce(t.table_number, '?') AS table_number
       FROM public.order_items i
       JOIN public.batches b ON b.id = i.batch_id
       JOIN public.orders o ON o.id = i.order_id AND o.business_id = i.business_id
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
      WHERE i.business_id = $1 AND i.station = $2 AND i.batch_id = ANY($3::uuid[])
        AND i.status = 'cancelled' AND b.closed_at IS NOT NULL AND i.cancelled_at > b.closed_at
        AND o.payment_status = 'pending'
      ORDER BY i.cancelled_at`,
    [businessId, station, ids],
  );

  return batches.rows.map((b) => {
    const groups = new Map<string, PrepGroup>();
    const dishes = new Set<string>();
    const tables = new Set<string>();
    let justSent = 0;
    for (const l of lines.rows.filter((x) => x.batch_id === b.id)) {
      const key = `${l.menu_item_id}|${l.size_id}|${l.note ?? ""}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          menu_item_id: l.menu_item_id,
          size_id: l.size_id,
          item_name: l.item_name,
          size_name: l.size_name,
          note: l.note,
          quantity: 0,
          started: 0,
          tables: [],
        };
        groups.set(key, group);
      }
      group.quantity += l.quantity;
      if (l.status === "preparing") group.started += l.quantity;
      const table = group.tables.find((t) => t.table_number === l.table_number);
      if (table) table.quantity += l.quantity;
      else group.tables.push({ table_number: l.table_number, quantity: l.quantity });
      dishes.add(`${l.menu_item_id}|${l.size_id}`);
      tables.add(l.table_number);
      if (l.just_sent) justSent += 1;
    }
    const list = [...groups.values()];
    return {
      id: b.id,
      status: b.status,
      opened_at: isoOf(b.opened_at),
      closes_at: isoOf(b.closes_at),
      closed_at: b.closed_at ? isoOf(b.closed_at) : null,
      portions: list.reduce((n, g) => n + g.quantity, 0),
      dishes: dishes.size,
      tables: tables.size,
      just_sent: justSent,
      groups: list,
      removed: removals.rows
        .filter((r) => r.batch_id === b.id)
        .map((r) => ({ item_name: r.item_name, size_name: r.size_name, quantity: r.quantity, table_number: r.table_number })),
    };
  });
}

type Role = "restaurant-owner" | StationRole;

const wrongStation = (role: Role, station: Station) => role !== "restaurant-owner" && role !== station;

export type BatchMove = { orderId: string; lineIds: string[] };

// Start batch (every pending line of the batch, not yet started) and Mark all ready (every line being
// made). Each table's lines move in a transaction of their own, one table after another in a fixed order,
// through the same service call the ticket button uses, so the order lock, the legacy-JSON check and the
// customer's undo time apply exactly as they do on a ticket, and a table that has moved on meanwhile is
// skipped without stopping the rest. The moves come back so the screen can offer an Undo for exactly them.
export async function advanceBatch(input: {
  businessId: string;
  batchId: string;
  role: Role;
  station: Station;
  to: "preparing" | "ready";
}): Promise<{ ok: true; moves: BatchMove[]; skipped: number } | ServiceError> {
  if (wrongStation(input.role, input.station)) return { ok: false, error: `This batch belongs to the ${input.station}` };
  const from = input.to === "preparing" ? "pending" : "preparing";

  const batch = await pool.query(`SELECT 1 FROM public.batches WHERE id = $1 AND business_id = $2 AND station = $3`, [
    input.batchId,
    input.businessId,
    input.station,
  ]);
  if (batch.rows.length === 0) return { ok: false, error: "Batch not found", code: "not_found" };

  const orders = await pool.query<{ order_id: string }>(
    `SELECT DISTINCT i.order_id FROM public.order_items i
      WHERE i.business_id = $1 AND i.station = $2 AND i.batch_id = $3 AND i.status = $4
      ORDER BY i.order_id`,
    [input.businessId, input.station, input.batchId, from],
  );

  const moves: BatchMove[] = [];
  let skipped = 0;
  let firstError: ServiceError | null = null;
  for (const { order_id } of orders.rows) {
    const moved = await advanceStationTicket({
      businessId: input.businessId,
      orderId: order_id,
      role: input.role,
      station: input.station,
      to: input.to,
      batchId: input.batchId,
    });
    if (moved.ok) moves.push({ orderId: order_id, lineIds: moved.movedLineIds });
    else {
      skipped += 1;
      firstError ??= moved;
    }
  }
  if (moves.length === 0) {
    return firstError ?? { ok: false, error: "Already done", code: "conflict" };
  }
  return { ok: true, moves, skipped };
}

// The Undo of a batch press: each table's lines go back one step, only if they still sit where the press
// put them (the same rule as the ticket's undo, so newer work is never destroyed).
export async function undoBatchMoves(input: {
  businessId: string;
  role: Role;
  station: Station;
  undoOf: "preparing" | "ready";
  moves: BatchMove[];
}): Promise<{ ok: true } | ServiceError> {
  if (wrongStation(input.role, input.station)) return { ok: false, error: `This batch belongs to the ${input.station}` };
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

// "Send now": close the station's open batch early (13.2). Null when there was nothing open, which is not an
// error: someone else pressed it first, or the window had just ended.
export async function sendBatchNow(input: {
  businessId: string;
  role: Role;
  station: Station;
}): Promise<{ ok: true; batchId: string | null } | ServiceError> {
  if (wrongStation(input.role, input.station)) return { ok: false, error: `This is the ${input.station}'s batch` };
  const { rows } = await pool.query<{ id: string | null }>(`SELECT public.close_batch_now($1, $2) AS id`, [
    input.businessId,
    input.station,
  ]);
  return { ok: true, batchId: rows[0].id };
}
