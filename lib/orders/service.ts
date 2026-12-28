// lib/orders/service.ts
//
// The one place that changes an order's lines (plan 14.2). Server actions call it after they have
// checked who is asking; it never checks roles itself except the status rules in `checkStatusChange`.
//
// How it works:
//  - The lines are rows in order_items. Every change runs in ONE short transaction that first locks
//    the order row (SELECT ... FOR UPDATE), so two people changing the same order wait for each other
//    instead of overwriting each other (the lost update in F11).
//  - Inside the transaction there are only database statements: no network call, no push, no cache
//    refresh. The pool has 10 connections and a held lock makes everyone else wait. Slow work, such as
//    the sold-out check, is done by the caller BEFORE it calls in here.
//  - orders.items (the old JSON array) is rewritten from the rows in the same transaction, and
//    subtotal and total with it, so receipts, payments, analytics and the order screens keep reading
//    what they always read, and the previous app version keeps working (plan 14.9, D29).
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, withTransaction } from "@/lib/db";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit } from "@/lib/audit/record";
import { lineDelta } from "@/lib/orders/line-delta";
import type { ItemStatus, Order } from "@/lib/types/order";
import { ALREADY_MOVED_ON, TOO_LATE_TO_UNDO, UNDO_SERVER_SECONDS } from "@/lib/utils/undo-window";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LineSnapshot = {
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  unit_price: number;
};

export type NewLine = LineSnapshot & {
  quantity: number;
  note?: string | null;
  // Absent = pending (not started). A dish added already preparing, ready or served is saved so and does not go to a queue.
  status?: "pending" | "preparing" | "ready" | "served";
  /** To be packed for the guest to take away (a table's dish eaten later). Absent = eaten here. */
  to_go?: boolean;
};

export type LineRow = LineSnapshot & {
  id: string;
  legacy_line_id: string | null;
  quantity: number;
  status: "pending" | "preparing" | "ready" | "served";
  note: string | null;
  station: Station;
  /** Absent = eaten here. */
  to_go?: boolean;
};

export type Station = "kitchen" | "bar";

// A staff role that works one station's queue. The owner is not one: they see everything.
export type StationRole = "kitchen" | "bar";

export type RequestedQuantity = {
  menu_item_id: string;
  size_id: string;
  quantity: number;
  /** The same dish to go is a line of its own. */
  to_go?: boolean;
};

export type ServiceError = {
  ok: false;
  error: string;
  code?: "conflict" | "busy" | "key_reused" | "not_pending" | "not_found";
};

/** The customer and packaging of a takeaway (cleaned and checked by the caller). */
export type TakeawayInput = {
  name: string;
  phone: string;
  handover: "pickup" | "delivery";
  /** Where a delivery goes; null for a pickup. */
  location: string | null;
  /** Staff gave the packaging free: the lines stay, nothing is charged. */
  waived: boolean;
  /** The packaging chosen from the owner's list. */
  packaging: Array<{ optionId: string; quantity: number }>;
};

/** One key per dish, size and way of eating: the same dish to go and eaten here are two lines, never merged. */
export const lineKey = (menuItemId: string, sizeId: string, toGo = false) => `${menuItemId}::${sizeId}${toGo ? "::go" : ""}`;

export function parseLineKey(key: string): { menu_item_id: string; size_id: string; to_go: boolean } {
  const [menu_item_id, size_id, mark] = key.split("::");
  return { menu_item_id, size_id, to_go: mark === "go" };
}

/**
 * True when an edit marks a dish to go that the order does not already hold to go (same dish and size). A line already to go
 * may stay and be changed; a new dish to go is a new mark. Pure.
 */
export function marksNewToGo(
  requested: Array<{ menu_item_id: string; size_id: string; quantity: number; to_go?: boolean }>,
  held: Array<{ menu_item_id: string; size_id: string; to_go?: boolean }>,
): boolean {
  const have = new Set(held.filter((l) => l.to_go).map((l) => lineKey(l.menu_item_id, l.size_id)));
  return requested.some((r) => r.to_go === true && r.quantity > 0 && !have.has(lineKey(r.menu_item_id, r.size_id)));
}

const STATUSES: ItemStatus[] =["pending", "preparing", "ready", "served"];
const MAX_NOTE_LENGTH = 200;

// ---------------------------------------------------------------------------
// Small pure helpers (unit tested without a database)
// ---------------------------------------------------------------------------

// A note is text for a person to read: control characters are removed, it is trimmed and limited to
// 200 characters. It is only ever rendered as text, never as markup.
export function cleanNote(
  note: string | null | undefined,
): { ok: true; note: string | null } | { ok: false; error: string } {
  if (note === undefined || note === null) return { ok: true, note: null };
  const cleaned = note.replace(/[\u0000-\u001F\u007F]/g, " ").trim();
  if (cleaned.length === 0) return { ok: true, note: null };
  if (cleaned.length > MAX_NOTE_LENGTH) {
    return { ok: false, error: `A note can be at most ${MAX_NOTE_LENGTH} characters` };
  }
  return { ok: true, note: cleaned };
}

// Same key with a different body is refused, so the hash covers everything that makes up the order.
export function hashPlacement(input: {
  tableId: string | null;
  specialNote: string | null;
  lines: NewLine[];
  /** A takeaway's customer and packaging; absent for a table order, so a table order hashes as it always did. */
  takeaway?: TakeawayInput;
}): string {
  const canonical = JSON.stringify({
    t: input.tableId,
    ...(input.takeaway
      ? {
          k: [
            input.takeaway.name,
            input.takeaway.phone,
            input.takeaway.handover,
            input.takeaway.location,
            input.takeaway.waived,
            [...input.takeaway.packaging].map((p) => [p.optionId, p.quantity]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
          ],
        }
      : {}),
    n: input.specialNote ?? null,
    // The status joins the fingerprint only when it is not "pending", so a request made before dishes could start with a
    // status still hashes the same.
    // "to go" joins it the same way, only when set.
    l: input.lines.map((l) => [
      l.menu_item_id,
      l.size_id,
      l.quantity,
      l.note ?? null,
      ...(l.status && l.status !== "pending" ? [l.status] : []),
      ...(l.to_go ? ["to_go"] : []),
    ]),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

// The roles that run the restaurant: they may do anything on an order that the station and waiter rules restrict.
// Whoever calls the service has already been through requirePermission; this is only the rule inside.
export type ManagerRole = "restaurant-owner" | "restaurant-admin";
const isManagerRole = (role: string): role is ManagerRole => role === "restaurant-owner" || role === "restaurant-admin";

// Who may move a line to which status (unchanged from the JSON version; bar works like kitchen). A role this does
// not know is refused, so a new role never gets the owner's freedom by default.
export function checkStatusChange(
  role: ManagerRole | "waiter" | "kitchen" | "bar",
  currentStatus: string,
  nextStatus: string,
): string | null {
  if (role === "kitchen" || role === "bar") {
    if (!["preparing", "ready"].includes(nextStatus)) {
      return "Kitchen and bar staff can only set items to preparing or ready";
    }
  } else if (role === "waiter") {
    // Waiters can only mark an item as served, and only once it is ready.
    if (nextStatus !== "served") return "Waiters can only mark items as served";
    if (currentStatus !== "ready") {
      return "Item must be marked ready by the kitchen before serving";
    }
  } else if (!isManagerRole(role)) {
    return "You cannot change item statuses";
  }
  return null; // the owner and an admin have no restrictions
}

// Which line a status change means. Prefers the stable line id (the row id, or the id the line had
// before it became a row), then the legacy lookup older screens used: the dish and size in the
// status that comes just before the requested one, then any line of that dish and size.
export function findLine(
  lines: LineRow[],
  target: { lineId?: string; menuItemId: string; sizeId: string; status: string },
): LineRow | null {
  if (target.lineId) {
    const byId = lines.find((l) => l.id === target.lineId || l.legacy_line_id === target.lineId);
    if (byId) return byId;
  }
  const preferredCurrent =
    target.status === "preparing"
      ? "pending"
      : target.status === "ready"
        ? "preparing"
        : target.status === "served"
          ? "ready"
          : null;
  if (preferredCurrent) {
    const hit = lines.find(
      (l) =>
        l.menu_item_id === target.menuItemId &&
        l.size_id === target.sizeId &&
        l.status === preferredCurrent,
    );
    if (hit) return hit;
  }
  return (
    lines.find((l) => l.menu_item_id === target.menuItemId && l.size_id === target.sizeId) ?? null
  );
}

export type EditPlan = {
  cancelIds: string[];
  updates: Array<{ id: string; quantity: number } & LineSnapshot>;
  inserts: NewLine[];
};

// The staff "edit order" screen sends the quantity it wants for each dish and size. Lines that are
// already preparing, ready or served are history and cannot shrink; the rest is pending work that is
// brought to the wanted quantity.
//
// Pending lines of one dish are NOT merged, because each may carry its own note ("no onions" and "no
// chilli" are two instructions): a line is only changed as far as the new quantity requires.
//  - same quantity: every line stays as it is (prices are refreshed to the menu's current price);
//  - more: the extra goes on the newest pending line when it has no note, otherwise on a new line;
//  - fewer: the newest pending lines give up quantity first (a line that reaches zero is cancelled).
export function planLineEdit(
  current: LineRow[],
  requested: RequestedQuantity[],
  freshSnapshots: Map<string, LineSnapshot>,
): { ok: true; plan: EditPlan } | { ok: false; error: string } {
  const locked = current.filter((l) => l.status !== "pending");
  const pending = current.filter((l) => l.status === "pending");

  const lockedQty = new Map<string, number>();
  for (const l of locked) {
    const key = lineKey(l.menu_item_id, l.size_id, l.to_go);
    lockedQty.set(key, (lockedQty.get(key) ?? 0) + l.quantity);
  }
  const wanted = new Map<string, number>();
  const order: string[] = [];
  for (const r of requested) {
    const key = lineKey(r.menu_item_id, r.size_id, r.to_go);
    wanted.set(key, r.quantity);
    order.push(key);
  }

  for (const [key, qty] of lockedQty) {
    if ((wanted.get(key) ?? 0) < qty) {
      return {
        ok: false,
        error: "Cannot remove items that are already preparing, ready, or served.",
      };
    }
  }

  const pendingByKey = new Map<string, LineRow[]>();
  for (const l of pending) {
    const key = lineKey(l.menu_item_id, l.size_id, l.to_go);
    pendingByKey.set(key, [...(pendingByKey.get(key) ?? []), l]);
  }
  // The name and price of a dish do not depend on how it is eaten, so these are kept by dish and size only.
  const knownSnapshot = new Map<string, LineSnapshot>();
  for (const l of current) {
    const key = lineKey(l.menu_item_id, l.size_id);
    if (!knownSnapshot.has(key)) knownSnapshot.set(key, l);
  }

  const plan: EditPlan = { cancelIds: [], updates: [], inserts: [] };
  const handled = new Set<string>();

  for (const key of order) {
    if (handled.has(key)) continue;
    handled.add(key);
    const wantPending = (wanted.get(key) ?? 0) - (lockedQty.get(key) ?? 0);
    const existing = pendingByKey.get(key) ?? [];
    if (wantPending <= 0) {
      plan.cancelIds.push(...existing.map((l) => l.id));
      continue;
    }
    const { menu_item_id, size_id, to_go } = parseLineKey(key);
    const dish = lineKey(menu_item_id, size_id);
    const snap = freshSnapshots.get(dish) ?? knownSnapshot.get(dish);
    if (!snap) {
      return { ok: false, error: "One or more selected items are no longer available." };
    }
    const snapshot: LineSnapshot = {
      menu_item_id,
      size_id,
      item_name: snap.item_name,
      size_name: snap.size_name,
      unit_price: snap.unit_price,
    };

    // Quantities after the change, line by line, oldest first.
    const quantities = existing.map((l) => l.quantity);
    const have = quantities.reduce((n, q) => n + q, 0);
    let extra = 0;
    if (wantPending > have) {
      const last = existing.length - 1;
      if (last >= 0 && existing[last].note === null) quantities[last] += wantPending - have;
      else extra = wantPending - have;
    } else if (wantPending < have) {
      let reduce = have - wantPending;
      for (let i = quantities.length - 1; i >= 0 && reduce > 0; i--) {
        const take = Math.min(reduce, quantities[i]);
        quantities[i] -= take;
        reduce -= take;
      }
    }

    existing.forEach((line, i) => {
      if (quantities[i] === 0) {
        plan.cancelIds.push(line.id);
        return;
      }
      const repriced =
        line.unit_price !== snapshot.unit_price ||
        line.item_name !== snapshot.item_name ||
        line.size_name !== snapshot.size_name;
      if (quantities[i] !== line.quantity || repriced) {
        plan.updates.push({ id: line.id, quantity: quantities[i], ...snapshot });
      }
    });
    if (extra > 0) plan.inserts.push({ ...snapshot, quantity: extra, ...(to_go ? { to_go: true } : {}) });
  }

  // Pending lines for dishes that are no longer in the request are removed.
  for (const [key, rows] of pendingByKey) {
    if (!handled.has(key)) plan.cancelIds.push(...rows.map((l) => l.id));
  }
  return { ok: true, plan };
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

const LINE_COLUMNS = `i.id, i.legacy_line_id, i.menu_item_id, i.size_id, i.item_name, i.size_name,
  i.unit_price, i.quantity, i.status, i.note, i.station, i.to_go`;

async function readLines(
  client: Pick<PoolClient, "query">,
  businessId: string,
  orderId: string,
): Promise<LineRow[]> {
  const { rows } = await client.query<LineRow>(
    `SELECT ${LINE_COLUMNS}
       FROM public.order_items i
      WHERE i.order_id = $1 AND i.business_id = $2 AND i.status NOT IN ('held','cancelled')
      ORDER BY i.seq`,
    [orderId, businessId],
  );
  return rows;
}

// Lines of an order as they are now, without a lock. Callers use it to decide which slow checks to
// do before they call a change in here; the change itself re-reads the lines under the lock.
export async function readOrderLines(businessId: string, orderId: string): Promise<LineRow[]> {
  return readLines(pool, businessId, orderId);
}

// Lock the order row for the rest of the transaction.
export async function lockOrder(
  client: PoolClient,
  businessId: string,
  orderId: string,
): Promise<{ payment_status: string; special_note: string | null } | null> {
  const { rows } = await client.query<{ payment_status: string; special_note: string | null }>(
    `SELECT payment_status, special_note FROM public.orders
      WHERE id = $1 AND business_id = $2 FOR UPDATE`,
    [orderId, businessId],
  );
  return rows[0] ?? null;
}

// For code outside this file that must classify or change an order only after the same preparation
// every mutation here does: lock the order, bring it up to date with anything the previous app version
// wrote (converting a JSON-only order), and refuse if the rows still do not agree with the JSON.
export async function reconcileOrderForChange(
  client: Pick<PoolClient, "query">,
  businessId: string,
  orderId: string,
): Promise<ServiceError | null> {
  if (!(await lockOrder(client as PoolClient, businessId, orderId))) {
    return { ok: false, code: "not_found", error: "Order not found" };
  }
  const refused = await syncFromLegacyWriter(client as PoolClient, orderId);
  if (refused) return refused;
  // The previous app version (a deploy overlap, a rollback) writes totals the old way, without rounding each charge.
  // A pending order is brought to the current rule here, under the lock, before anything compares or charges its total.
  // Paid and written-off orders are never rewritten (billing 3/5, #157).
  await client.query(
    `UPDATE public.orders o
        SET total = o.subtotal + round(o.subtotal * o.gst_rate / 100, 2) + round(o.subtotal * o.service_charge_rate / 100, 2) + o.packaging_amount
      WHERE o.id = $1 AND o.business_id = $2 AND o.payment_status = 'pending'
        AND o.total IS DISTINCT FROM (o.subtotal + round(o.subtotal * o.gst_rate / 100, 2) + round(o.subtotal * o.service_charge_rate / 100, 2) + o.packaging_amount)`,
    [orderId, businessId],
  );
  return null;
}

// Lock the order row only (no legacy sync, no recalculation): for a caller that must read something else first, such as
// a checkout request's recorded outcome, before the order is prepared for changes.
export async function lockOrderRow(
  client: Pick<PoolClient, "query">,
  businessId: string,
  orderId: string,
): Promise<{ payment_status: string } | null> {
  return lockOrder(client as PoolClient, businessId, orderId);
}

// The previous app version (a deploy window, a rollback) writes only the JSON. The new app writes the
// rows and the JSON together, so if the JSON differs from the rows it was written later by that
// older version and is the newer truth: the rows are brought up to date BEFORE anything is changed,
// so a change made here never overwrites a legacy edit with stale rows. Must run under the order lock.
// An order the previous app created after the conversion has no rows at all; it is converted here
// first. After the sync the rows must agree with the JSON, and if they do not the change is refused
// without touching anything: the order is never rebuilt from an empty or stale set of rows.
async function syncFromLegacyWriter(
  client: PoolClient,
  orderId: string,
): Promise<ServiceError | null> {
  await client.query("SELECT public.sync_order_from_json($1)", [orderId]);
  const { rows } = await client.query<{ agrees: boolean }>(
    `SELECT public.order_lines_fingerprint_json(items) = public.order_lines_fingerprint_rows(id) AS agrees
       FROM public.orders WHERE id = $1`,
    [orderId],
  );
  if (!rows[0]?.agrees) {
    return {
      ok: false,
      code: "conflict",
      error: "This order could not be prepared for changes. Please reload and try again.",
    };
  }
  return null;
}

// Rewrite orders.items, subtotal and total from the live rows (held and cancelled lines are not in
// the bill). The rates stay the ones stored on the order. This is the "derived copy" of plan 14.9.
export async function refreshOrder(
  client: PoolClient,
  businessId: string,
  orderId: string,
): Promise<Order> {
  const { rows } = await client.query<Order>(
    `UPDATE public.orders o
        SET items = coalesce(l.items, '[]'::jsonb),
            subtotal = coalesce(l.subtotal, 0),
            -- GST and service charge each rounded half-up to 2 decimals on the subtotal, then added (billing 3/5,
            -- #157). Must stay the same sum as lib/billing/money.ts.
            total = coalesce(l.subtotal, 0)
                    + round(coalesce(l.subtotal, 0) * o.gst_rate / 100, 2)
                    + round(coalesce(l.subtotal, 0) * o.service_charge_rate / 100, 2)
                    + o.packaging_amount,
            updated_at = now()
       FROM (
         SELECT jsonb_agg(
                  jsonb_strip_nulls(jsonb_build_object(
                    'line_id', i.id::text,
                    'menu_item_id', i.menu_item_id,
                    'size_id', i.size_id,
                    'item_name', i.item_name,
                    'size_name', i.size_name,
                    'unit_price', i.unit_price,
                    'quantity', i.quantity,
                    'subtotal', i.subtotal,
                    'status', i.status,
                    'kind_at_order', i.kind_at_order,
                    -- Only a line to go carries the key (the nulls are stripped), so an order without any reads as it always did.
                    'to_go', CASE WHEN i.to_go THEN true END,
                    'preparing_started_at', i.preparing_started_at,
                    'ready_at', i.ready_at,
                    'served_at', i.served_at,
                    'note', i.note))
                  ORDER BY i.seq) AS items,
                sum(i.subtotal) AS subtotal
           FROM public.order_items i
          WHERE i.order_id = $1 AND i.business_id = $2 AND i.status NOT IN ('held','cancelled')
       ) l
      WHERE o.id = $1 AND o.business_id = $2
      RETURNING o.*`,
    [orderId, businessId],
  );
  return rows[0];
}

// ---------------------------------------------------------------------------
// Packaging on a takeaway
// ---------------------------------------------------------------------------

/** True when the order is a takeaway with a payment recorded. A table order is never "paid" while it is pending. */
export async function takeawayIsPaid(client: Pick<PoolClient, "query">, businessId: string, orderId: string): Promise<boolean> {
  const { rows } = await client.query<{ paid: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM public.payments p WHERE p.order_id = o.id AND p.business_id = o.business_id) AS paid
       FROM public.orders o WHERE o.id = $1 AND o.business_id = $2 AND o.kind = 'takeaway'`,
    [orderId, businessId],
  );
  return rows[0]?.paid === true;
}

export type PackagingLineRow = { option_id: string | null; name: string; unit_price: number; quantity: number };

/**
 * The packaging lines a takeaway should have, from the choices made. A line the order already has keeps the name and price it
 * was chosen at (a later change to the list never alters it); a new one is copied from the owner's list as it is now. Read and
 * checked BEFORE anything is written, so a bad choice leaves nothing behind. An option that was archived can only stay on an
 * order that already holds it.
 */
export async function resolvePackaging(
  client: Pick<PoolClient, "query">,
  businessId: string,
  orderId: string | null,
  choices: TakeawayInput["packaging"],
): Promise<{ ok: true; lines: PackagingLineRow[] } | { ok: false; error: string }> {
  const merged = new Map<string, number>();
  for (const c of choices) {
    if (!Number.isInteger(c.quantity) || c.quantity < 1 || c.quantity > 99) return { ok: false, error: "Packaging needs a quantity from 1 to 99" };
    merged.set(c.optionId, (merged.get(c.optionId) ?? 0) + c.quantity);
  }
  if (merged.size === 0) return { ok: true, lines: [] };
  const ids = [...merged.keys()];
  const current = orderId
    ? (
        await client.query<PackagingLineRow>(
          `SELECT packaging_option_id::text AS option_id, name, unit_price::float8 AS unit_price, quantity
             FROM public.order_packaging_lines WHERE order_id = $1 AND business_id = $2`,
          [orderId, businessId],
        )
      ).rows
    : [];
  const held = new Map(current.filter((l) => l.option_id).map((l) => [l.option_id as string, l]));
  const { rows: options } = await client.query<{ id: string; name: string; price: number; archived: boolean }>(
    `SELECT id::text, name, price::float8 AS price, archived_at IS NOT NULL AS archived
       FROM public.packaging_options WHERE business_id = $1 AND id = ANY($2::uuid[])`,
    [businessId, ids],
  );
  const byId = new Map(options.map((o) => [o.id, o]));
  const lines: PackagingLineRow[] = [];
  for (const [optionId, quantity] of merged) {
    const kept = held.get(optionId);
    if (kept) {
      lines.push({ option_id: optionId, name: kept.name, unit_price: kept.unit_price, quantity });
      continue;
    }
    const option = byId.get(optionId);
    if (!option || option.archived) return { ok: false, error: "That packaging is not on the list any more. Choose again." };
    lines.push({ option_id: optionId, name: option.name, unit_price: option.price, quantity });
  }
  return { ok: true, lines };
}

/** Replace a takeaway's packaging lines with the resolved ones, and bring orders.packaging_amount in line (0 when waived). */
export async function writePackaging(
  client: PoolClient,
  businessId: string,
  orderId: string,
  lines: PackagingLineRow[],
  waived: boolean,
): Promise<void> {
  await client.query(`DELETE FROM public.order_packaging_lines WHERE order_id = $1 AND business_id = $2`, [orderId, businessId]);
  for (const l of lines) {
    await client.query(
      `INSERT INTO public.order_packaging_lines (business_id, order_id, packaging_option_id, name, unit_price, quantity)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [businessId, orderId, l.option_id, l.name, l.unit_price, l.quantity],
    );
  }
  await client.query(
    `UPDATE public.orders o
        SET packaging_waived = $3,
            packaging_amount = CASE WHEN $3 THEN 0 ELSE
              coalesce((SELECT sum(p.unit_price * p.quantity) FROM public.order_packaging_lines p WHERE p.order_id = o.id), 0) END
      WHERE o.id = $1 AND o.business_id = $2`,
    [orderId, businessId, waived],
  );
}

async function insertSubmission(
  client: PoolClient,
  args: {
    businessId: string;
    orderId: string;
    userId: string;
    clientRequestId: string;
    payloadHash: string;
  },
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.order_submissions
       (business_id, order_id, actor_user_id, source, status, client_request_id, payload_hash, decided_at)
     VALUES ($1, $2, $3, 'staff', 'accepted', $4, $5, now())
     RETURNING id`,
    [args.businessId, args.orderId, args.userId, args.clientRequestId, args.payloadHash],
  );
  return rows[0].id;
}

async function insertLines(
  client: PoolClient,
  args: {
    businessId: string;
    orderId: string;
    submissionId: string;
    lines: Array<NewLine & { addedByDeviceId?: string | null }>;
  },
): Promise<void> {
  if (args.lines.length === 0) return;
  const values: unknown[] = [];
  const tuples = args.lines.map((l, i) => {
    const base = i * 13;
    values.push(
      args.businessId,
      args.orderId,
      args.submissionId,
      l.menu_item_id,
      l.size_id,
      l.item_name,
      l.size_name,
      l.unit_price,
      l.quantity,
      l.note ?? null,
      l.addedByDeviceId ?? null,
      l.status ?? "pending",
      l.to_go === true,
    );
    const slots = Array.from({ length: 11 }, (_, k) => `$${base + k + 1}`);
    const status = `$${base + 12}::text`;
    // The station and the kind (food or drink) are decided now, when the line is placed, and copied onto it
    // like the name and price snapshot: a later menu change never moves work that is already in a queue
    // (plan 12) and never rewrites what was sold (Best sellers' Food and Drinks).
    // A line added already preparing, ready or served has those times stamped now, as if it had been moved by hand.
    // Only a pending line joins a batch and is announced (the triggers look at status = 'pending').
    return `(${slots.join(", ")}, ${status}, public.effective_station($${base + 1}, $${base + 4}), public.effective_kind($${base + 1}, $${base + 4}), CASE WHEN ${status} IN ('preparing', 'ready', 'served') THEN now() END, CASE WHEN ${status} IN ('ready', 'served') THEN now() END, CASE WHEN ${status} = 'served' THEN now() END, $${base + 13}::boolean)`;
  });
  await client.query(
    `INSERT INTO public.order_items
       (business_id, order_id, submission_id, menu_item_id, size_id, item_name, size_name,
        unit_price, quantity, note, added_by_device_id, status, station, kind_at_order,
        preparing_started_at, ready_at, served_at, to_go)
     VALUES ${tuples.join(", ")}`,
    values,
  );
}

// ---------------------------------------------------------------------------
// Customer orders: the lines of an accepted submission (plan 7.2, 8.2)
// ---------------------------------------------------------------------------

// What the owner's Accept (or a round the table's rules let through) does to the orders: the held submission's lines
// go on ONE named bill, or on a new one. Never on "the table's unpaid bill" (plan next-party 6.1): the caller says which
// bill, the group's own (groupBill) or the one the owner's answer named (6.3).
// Runs inside the caller's transaction, so Accept, the order and the session change together.
//   - `billId` given: that bill, locked, must still be an unpaid bill of this restaurant at this table, or nothing is
//     placed ("bill_gone").
//   - `billId` null: a new bill, beside any others at the table (migration 044 lets a table hold several).
export async function placeAcceptedCustomerLines(
  client: PoolClient,
  input: {
    businessId: string;
    tableId: string;
    submissionId: string;
    // the owner who accepted it; null when the table's own rules let it through (a later round)
    decidedBy: string | null;
    lines: Array<NewLine & { addedByDeviceId: string }>;
    billId: string | null;
  },
): Promise<
  | { ok: true; order: Order; appended: boolean }
  | { ok: false; code: "bill_gone" }
  | ServiceError
> {
  let orderId: string;
  let appended = false;
  if (input.billId) {
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM public.orders
        WHERE id = $1 AND business_id = $2 AND table_id = $3 AND payment_status = 'pending' FOR UPDATE`,
      [input.billId, input.businessId, input.tableId],
    );
    if (!existing.rows[0]) return { ok: false, code: "bill_gone" };
    orderId = existing.rows[0].id;
    const conflict = await syncFromLegacyWriter(client, orderId);
    if (conflict) return conflict;
    appended = true;
  } else {
    const rates = await client.query<{ gst_rate: number; service_charge_rate: number }>(
      `SELECT gst_rate, service_charge_rate FROM public.business_information WHERE id = $1`,
      [input.businessId],
    );
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO public.orders
         (business_id, table_id, items, special_note, subtotal, gst_rate, service_charge_rate, total, payment_status)
       VALUES ($1, $2, '[]'::jsonb, NULL, 0, $3, $4, 0, 'pending')
       RETURNING id`,
      [input.businessId, input.tableId, rates.rows[0]?.gst_rate ?? 0, rates.rows[0]?.service_charge_rate ?? 0],
    );
    orderId = inserted.rows[0].id;
  }

  await client.query(
    `UPDATE public.order_submissions
        SET status = 'accepted', order_id = $3, decided_at = now(), decided_by = $4
      WHERE id = $1 AND business_id = $2`,
    [input.submissionId, input.businessId, orderId, input.decidedBy],
  );
  await insertLines(client, {
    businessId: input.businessId,
    orderId,
    submissionId: input.submissionId,
    lines: input.lines,
  });
  const order = await refreshOrder(client, input.businessId, orderId);
  return { ok: true, order, appended };
}

// The owner's Reset wipes the group's bill (plan 7.4; plan next-party 6.1: ONE bill, never another group's at the same
// table): every line on it is cancelled in whatever state it is, a served one too, because the owner is starting over
// and nothing on it is charged. Runs inside the caller's transaction. Returns the number of lines cancelled; a bill
// that is no longer unpaid cancels nothing.
//
// What state each line was in when it was cancelled is kept in its reason, because status and the "when" columns
// cannot say it afterwards (a dish moved back from Served keeps its served_at): `reason` for a dish not started,
// `reason_started` for one being made or ready, `reason_served` for one already served, `reason_held` for a large
// order's dish that never reached the kitchen. The station's cancellation notice reads these.
export async function cancelBillLines(
  client: PoolClient,
  input: { businessId: string; orderId: string; reason: string; cancelledBy?: string },
): Promise<{ ok: true; cancelled: number } | ServiceError> {
  const order = await lockOrder(client, input.businessId, input.orderId);
  if (!order || order.payment_status !== "pending") return { ok: true, cancelled: 0 };
  const conflict = await syncFromLegacyWriter(client, input.orderId);
  if (conflict) return conflict;
  const result = await client.query(
    `UPDATE public.order_items
        SET status = 'cancelled', cancelled_at = now(), cancelled_by = $4,
            cancel_reason = CASE status
                              WHEN 'preparing' THEN $3 || '_started'
                              WHEN 'ready'     THEN $3 || '_started'
                              WHEN 'served'    THEN $3 || '_served'
                              WHEN 'held'      THEN $3 || '_held'
                              ELSE $3
                            END
      WHERE business_id = $1 AND order_id = $2 AND status <> 'cancelled'`,
    [input.businessId, input.orderId, input.reason, input.cancelledBy ?? null],
  );
  await refreshOrder(client, input.businessId, input.orderId);
  return { ok: true, cancelled: result.rowCount ?? 0 };
}

// The owner's "Cancel order" on a phone group (plan next-party D33): only the dishes nobody has started are cancelled.
// A dish being made, ready or served stays on the bill and is charged (the same rule as Remove on the bill's card);
// not charging it is a write-off of the bill, with a reason. A large order's dish held for the owner's answer is left
// to that answer. Runs inside the caller's transaction. Returns the number of lines cancelled; a bill that is no longer
// unpaid cancels nothing. The reason is the Reset's (`table_reset`), so the kitchen and bar are told the same way.
export async function cancelUnstartedBillLines(
  client: PoolClient,
  input: { businessId: string; orderId: string; cancelledBy: string },
): Promise<{ ok: true; cancelled: number } | ServiceError> {
  const order = await lockOrder(client, input.businessId, input.orderId);
  if (!order || order.payment_status !== "pending") return { ok: true, cancelled: 0 };
  const conflict = await syncFromLegacyWriter(client, input.orderId);
  if (conflict) return conflict;
  const result = await client.query(
    `UPDATE public.order_items
        SET status = 'cancelled', cancelled_at = now(), cancelled_by = $3, cancel_reason = 'table_reset'
      WHERE business_id = $1 AND order_id = $2 AND status = 'pending'`,
    [input.businessId, input.orderId, input.cancelledBy],
  );
  if (result.rowCount) await refreshOrder(client, input.businessId, input.orderId);
  return { ok: true, cancelled: result.rowCount ?? 0 };
}

// "Nobody at this table?" (plan 7.5): every line that the session's submissions put on the order(s) is
// cancelled while it is still in play (pending, preparing or ready; a served line stays, the food is
// gone). Runs inside the caller's transaction. Returns the number of lines cancelled.
export async function cancelSessionLines(
  client: PoolClient,
  input: { businessId: string; sessionId: string; reason: string },
): Promise<{ ok: true; cancelled: number } | ServiceError> {
  const orders = await client.query<{ order_id: string }>(
    `SELECT DISTINCT i.order_id FROM public.order_items i
       JOIN public.order_submissions s ON s.id = i.submission_id AND s.business_id = i.business_id
      WHERE s.session_id = $1 AND i.business_id = $2`,
    [input.sessionId, input.businessId],
  );
  let cancelled = 0;
  for (const { order_id } of orders.rows) {
    if (!(await lockOrder(client, input.businessId, order_id))) continue;
    const conflict = await syncFromLegacyWriter(client, order_id);
    if (conflict) return conflict;
    const result = await client.query(
      `UPDATE public.order_items i
          SET status = 'cancelled', cancelled_at = now(), cancel_reason = $3
         FROM public.order_submissions s
        WHERE s.id = i.submission_id AND s.business_id = i.business_id AND s.session_id = $1
          AND i.business_id = $2 AND i.order_id = $4 AND i.status IN ('pending','preparing','ready')`,
      [input.sessionId, input.businessId, input.reason, order_id],
    );
    cancelled += result.rowCount ?? 0;
    await refreshOrder(client, input.businessId, order_id);
  }
  return { ok: true, cancelled };
}

// The customer's undo of one send (plan 8.2): every line the submission put on its order is cancelled,
// as long as none of them has been started. All or nothing: one started line and nothing is touched, so
// the kitchen is never left with half a send. Runs inside the caller's transaction.
export async function cancelSubmissionLines(
  client: PoolClient,
  input: { businessId: string; submissionId: string; reason: string },
): Promise<{ ok: true; cancelled: number } | { ok: false; code: "too_late" | "not_found" } | ServiceError> {
  const found = await client.query<{ order_id: string | null }>(
    `SELECT order_id FROM public.order_submissions WHERE id = $1 AND business_id = $2`,
    [input.submissionId, input.businessId],
  );
  const orderId = found.rows[0]?.order_id;
  if (!orderId) return { ok: false, code: "not_found" };
  if (!(await lockOrder(client, input.businessId, orderId))) return { ok: false, code: "not_found" };
  const conflict = await syncFromLegacyWriter(client, orderId);
  if (conflict) return conflict;
  const started = await client.query(
    `SELECT 1 FROM public.order_items
      WHERE business_id = $1 AND submission_id = $2 AND status IN ('preparing','ready','served') LIMIT 1`,
    [input.businessId, input.submissionId],
  );
  if (started.rows.length > 0) return { ok: false, code: "too_late" };
  const result = await client.query(
    `UPDATE public.order_items
        SET status = 'cancelled', cancelled_at = now(), cancel_reason = $3
      WHERE business_id = $1 AND submission_id = $2 AND status = 'pending'`,
    [input.businessId, input.submissionId, input.reason],
  );
  await refreshOrder(client, input.businessId, orderId);
  return { ok: true, cancelled: result.rowCount ?? 0 };
}

// A customer cancels one line they can still take back (plan 8.2, S40): only while it is still Sent (not
// started), only a line of their own session, and only by the device that added it or the captain. Rights
// follow added_by_device_id, not who pressed Send and not a nickname. The line's list row does not come
// back (only the whole-send undo returns rows). Runs inside the caller's transaction.
export async function cancelCustomerLine(
  client: PoolClient,
  input: { businessId: string; sessionId: string; lineId: string; deviceId: string; isCaptain: boolean; reason: string },
): Promise<{ ok: true } | { ok: false; code: "not_found" | "not_allowed" | "too_late" } | ServiceError> {
  const found = await client.query<{ order_id: string }>(
    `SELECT i.order_id FROM public.order_items i
       JOIN public.order_submissions s ON s.id = i.submission_id AND s.business_id = i.business_id
      WHERE i.id = $1 AND i.business_id = $2 AND s.session_id = $3`,
    [input.lineId, input.businessId, input.sessionId],
  );
  const orderId = found.rows[0]?.order_id;
  if (!orderId) return { ok: false, code: "not_found" };
  const order = await lockOrder(client, input.businessId, orderId);
  if (!order || order.payment_status !== "pending") return { ok: false, code: "not_found" };
  const conflict = await syncFromLegacyWriter(client, orderId);
  if (conflict) return conflict;
  // read again under the lock: the line may have been started or cancelled since
  const line = await client.query<{ status: string; added_by_device_id: string | null }>(
    `SELECT status, added_by_device_id FROM public.order_items WHERE id = $1 AND business_id = $2`,
    [input.lineId, input.businessId],
  );
  if (!line.rows[0]) return { ok: false, code: "not_found" };
  if (line.rows[0].added_by_device_id !== input.deviceId && !input.isCaptain) return { ok: false, code: "not_allowed" };
  if (line.rows[0].status !== "pending") return { ok: false, code: "too_late" };
  await client.query(
    `UPDATE public.order_items SET status = 'cancelled', cancelled_at = now(), cancel_reason = $3
      WHERE id = $1 AND business_id = $2 AND status = 'pending'`,
    [input.lineId, input.businessId, input.reason],
  );
  await refreshOrder(client, input.businessId, orderId);
  return { ok: true };
}

// pg errors that have a plain-words answer.
export function describeDbError(error: unknown): ServiceError | null {
  const code = (error as { code?: string } | null)?.code;
  if (code === "55P03") {
    return {
      ok: false,
      code: "busy",
      error: "This order is being changed by someone else. Please try again.",
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Place a new order (staff)
// ---------------------------------------------------------------------------

// Has this staff user already placed an order with this request key? Used first, before any other
// check, so a retry after a lost answer gets the first order back even if the table now has an
// active order (this one) or a dish has sold out since. The same key with a different order is
// refused. `lines` and `specialNote` are only used for the hash, which ignores prices.
export async function lookupStaffReplay(input: {
  businessId: string;
  userId: string;
  tableId: string | null;
  lines: NewLine[];
  specialNote: string | null;
  clientRequestId: string;
  takeaway?: TakeawayInput;
}): Promise<
  | { state: "none" }
  | { state: "same"; order: Order }
  | { state: "different" }
> {
  const { rows } = await pool.query<{ order_id: string; payload_hash: string }>(
    `SELECT order_id, payload_hash FROM public.order_submissions
      WHERE business_id = $1 AND actor_user_id = $2 AND client_request_id = $3`,
    [input.businessId, input.userId, input.clientRequestId],
  );
  if (!rows[0]) return { state: "none" };
  const hash = hashPlacement({
    tableId: input.tableId,
    specialNote: input.specialNote,
    lines: input.lines,
    takeaway: input.takeaway,
  });
  if (rows[0].payload_hash !== hash) return { state: "different" };
  const order = await pool.query<Order>(
    `SELECT * FROM public.orders WHERE id = $1 AND business_id = $2`,
    [rows[0].order_id, input.businessId],
  );
  return order.rows[0] ? { state: "same", order: order.rows[0] } : { state: "none" };
}

export async function placeStaffOrder(input: {
  businessId: string;
  userId: string;
  /** null for a takeaway, which has no table. */
  tableId: string | null;
  lines: NewLine[];
  specialNote: string | null;
  gstRate: number;
  serviceChargeRate: number;
  clientRequestId: string;
  /** Makes this a takeaway (pickup or delivery): the customer, and the packaging chosen. */
  takeaway?: TakeawayInput;
  /**
   * A bill for a group of its own beside the bills already at the table (plan next-party 3.4, D30: "A new group: new
   * bill"). Without it, a table that has a bill refuses ("use edit instead"), as before migration 044 made that the
   * database's job.
   */
  newBill?: boolean;
}): Promise<{ ok: true; order: Order; replayed: boolean } | ServiceError> {
  const payloadHash = hashPlacement({
    tableId: input.tableId,
    specialNote: input.specialNote,
    lines: input.lines,
    takeaway: input.takeaway,
  });

  try {
    return await withTransaction(async (client) => {
      // A repeat of the same request (a retry after a lost answer) returns the first result.
      const previous = await client.query<{ order_id: string; payload_hash: string }>(
        `SELECT order_id, payload_hash FROM public.order_submissions
          WHERE business_id = $1 AND actor_user_id = $2 AND client_request_id = $3`,
        [input.businessId, input.userId, input.clientRequestId],
      );
      if (previous.rows[0]) {
        if (previous.rows[0].payload_hash !== payloadHash) {
          return {
            ok: false as const,
            code: "key_reused" as const,
            error: "That request was already used for a different order. Please try again.",
          };
        }
        const { rows } = await client.query<Order>(
          `SELECT * FROM public.orders WHERE id = $1 AND business_id = $2`,
          [previous.rows[0].order_id, input.businessId],
        );
        return { ok: true as const, order: rows[0], replayed: true };
      }

      // Without `newBill`, a table that already has a bill refuses. Two staff placing at once must not both win, so the
      // table row is locked first (FOR NO KEY UPDATE: it excludes another placement, a start or a resume at this table,
      // but not the foreign key of an order insert) and the check is made under it.
      if (!input.newBill && !input.takeaway) {
        await client.query(`SELECT 1 FROM public.restaurant_tables WHERE id = $1 AND business_id = $2 FOR NO KEY UPDATE`, [input.tableId, input.businessId]);
        const has = await client.query(
          `SELECT 1 FROM public.orders WHERE business_id = $1 AND table_id = $2 AND payment_status = 'pending' LIMIT 1`,
          [input.businessId, input.tableId],
        );
        if (has.rowCount) {
          return {
            ok: false as const,
            code: "conflict" as const,
            error: "This table already has an active order. Use edit instead.",
          };
        }
      }
      // A takeaway's packaging is read and checked before anything is written, so a bad choice leaves nothing behind.
      let packaging: PackagingLineRow[] = [];
      if (input.takeaway) {
        const resolved = await resolvePackaging(client, input.businessId, null, input.takeaway.packaging);
        if (!resolved.ok) return { ok: false as const, code: "conflict" as const, error: resolved.error };
        packaging = resolved.lines;
      }
      const inserted = input.takeaway
        ? await client.query<{ id: string }>(
            `INSERT INTO public.orders
               (business_id, table_id, items, special_note, subtotal, gst_rate, service_charge_rate, total, payment_status,
                kind, customer_name, customer_phone, handover, delivery_location)
             VALUES ($1, NULL, '[]'::jsonb, $2, 0, $3, $4, 0, 'pending', 'takeaway', $5, $6, $7, $8)
             RETURNING id`,
            [
              input.businessId,
              input.specialNote,
              input.gstRate,
              input.serviceChargeRate,
              input.takeaway.name,
              input.takeaway.phone,
              input.takeaway.handover,
              input.takeaway.location,
            ],
          )
        : await client.query<{ id: string }>(
            `INSERT INTO public.orders
               (business_id, table_id, items, special_note, subtotal, gst_rate, service_charge_rate, total, payment_status)
             VALUES ($1, $2, '[]'::jsonb, $3, 0, $4, $5, 0, 'pending')
             RETURNING id`,
            [input.businessId, input.tableId, input.specialNote, input.gstRate, input.serviceChargeRate],
          );
      const orderId: string = inserted.rows[0].id;

      const submissionId = await insertSubmission(client, {
        businessId: input.businessId,
        orderId,
        userId: input.userId,
        clientRequestId: input.clientRequestId,
        payloadHash,
      });
      await insertLines(client, {
        businessId: input.businessId,
        orderId,
        submissionId,
        lines: input.lines,
      });
      if (input.takeaway) await writePackaging(client, input.businessId, orderId, packaging, input.takeaway.waived);
      const order = await refreshOrder(client, input.businessId, orderId);
      return { ok: true as const, order, replayed: false };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Edit a pending order (staff): quantities per dish and size, and the order note
// ---------------------------------------------------------------------------

export async function editStaffOrder(input: {
  businessId: string;
  userId: string;
  orderId: string;
  // Present when the lines are edited; absent for a note-only edit.
  requested?: RequestedQuantity[];
  // Fresh menu snapshots for the requested dishes (read by the caller before calling in).
  snapshots?: Map<string, LineSnapshot>;
  // Dishes whose extra quantity the caller already checked is on the menu and not sold out. If the
  // order changed meanwhile and more demand is new, the edit is refused instead of skipping the check.
  verifiedDemandKeys?: Set<string>;
  // New rates, set only when the lines are edited (the order is then priced at the current rates).
  rates?: { gstRate: number; serviceChargeRate: number };
  specialNote?: string;
  /** Who is editing: the record of the edit is written in this transaction, so the edit and its record commit together. */
  audit: AuditContext;
  // Dishes added with a status of their own (owner only, checked by the caller): saved as given, outside the
  // quantity edit above.
  startedLines?: NewLine[];
  /** The caller's request key for the started lines: a retry with the same key does not add them again. */
  startedRequestId?: string;
}): Promise<{ ok: true; order: Order } | ServiceError> {
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return {
          ok: false as const,
          code: "not_pending" as const,
          error: "Cannot update a completed order",
        };
      }
      const notReady = await syncFromLegacyWriter(client, input.orderId);
      if (notReady) return notReady;
      // A takeaway that has been paid is a settled bill: its dishes can no longer change (it stays open only until it is handed over).
      if (await takeawayIsPaid(client, input.businessId, input.orderId)) {
        return { ok: false as const, code: "not_pending" as const, error: "This takeaway has been paid, so it cannot be changed." };
      }

      // The order as the lock found it (plan 5.2): what the record's "from" says.
      let linesBefore: LineRow[] | null = null;
      const { rows: totalRows } = await client.query<{ total: number }>(`SELECT total FROM public.orders WHERE id = $1`, [input.orderId]);
      const totalBefore = totalRows[0]?.total ?? null;

      if (input.requested) {
        const current = await readLines(client, input.businessId, input.orderId);
        linesBefore = current;

        // Any dish asked for in a larger quantity than the order holds now must have been checked.
        const heldQty = new Map<string, number>();
        for (const l of current) {
          const key = lineKey(l.menu_item_id, l.size_id, l.to_go);
          heldQty.set(key, (heldQty.get(key) ?? 0) + l.quantity);
        }
        for (const r of input.requested) {
          const key = lineKey(r.menu_item_id, r.size_id, r.to_go);
          if (r.quantity > (heldQty.get(key) ?? 0) && !input.verifiedDemandKeys?.has(key)) {
            return {
              ok: false as const,
              code: "conflict" as const,
              error: "The order changed while you were editing it. Please check it and try again.",
            };
          }
        }

        const planned = planLineEdit(current, input.requested, input.snapshots ?? new Map());
        if (!planned.ok) return { ok: false as const, error: planned.error };
        const { plan } = planned;

        const now = new Date().toISOString();
        if (plan.cancelIds.length > 0) {
          await client.query(
            `UPDATE public.order_items
                SET status = 'cancelled', cancelled_at = $3, cancelled_by = $4, cancel_reason = 'edited'
              WHERE business_id = $1 AND id = ANY($2::uuid[]) AND status = 'pending'`,
            [input.businessId, plan.cancelIds, now, input.userId],
          );
        }
        for (const u of plan.updates) {
          await client.query(
            `UPDATE public.order_items
                SET quantity = $3, item_name = $4, size_name = $5, unit_price = $6
              WHERE business_id = $1 AND id = $2 AND status = 'pending'`,
            [input.businessId, u.id, u.quantity, u.item_name, u.size_name, u.unit_price],
          );
        }
        if (plan.inserts.length > 0) {
          const submissionId = await insertSubmission(client, {
            businessId: input.businessId,
            orderId: input.orderId,
            userId: input.userId,
            clientRequestId: `edit-${randomUUID()}`,
            payloadHash: createHash("sha256").update(JSON.stringify(plan.inserts)).digest("hex"),
          });
          await insertLines(client, {
            businessId: input.businessId,
            orderId: input.orderId,
            submissionId,
            lines: plan.inserts,
          });
        }
      }

      // A retry of a press whose answer was lost: its started dishes are already on the order.
      const startedKey = input.startedRequestId ? `edit-start-${input.startedRequestId}` : null;
      const alreadyAdded = startedKey
        ? (await client.query(
            `SELECT 1 FROM public.order_submissions WHERE business_id = $1 AND order_id = $2 AND client_request_id = $3`,
            [input.businessId, input.orderId, startedKey],
          )).rowCount! > 0
        : false;
      if (input.startedLines && input.startedLines.length > 0 && !alreadyAdded) {
        // An edit that only adds dishes with a status still has a "from" for its record.
        linesBefore ??= await readLines(client, input.businessId, input.orderId);
        const submissionId = await insertSubmission(client, {
          businessId: input.businessId,
          orderId: input.orderId,
          userId: input.userId,
          clientRequestId: startedKey ?? `edit-${randomUUID()}`,
          payloadHash: createHash("sha256").update(JSON.stringify(input.startedLines)).digest("hex"),
        });
        await insertLines(client, {
          businessId: input.businessId,
          orderId: input.orderId,
          submissionId,
          lines: input.startedLines,
        });
      }

      const setters: string[] = [];
      const params: unknown[] = [input.orderId, input.businessId];
      if (input.rates) {
        params.push(input.rates.gstRate, input.rates.serviceChargeRate);
        setters.push(`gst_rate = $${params.length - 1}`, `service_charge_rate = $${params.length}`);
      }
      if (input.specialNote !== undefined) {
        params.push(input.specialNote);
        setters.push(`special_note = $${params.length}`);
      }
      if (setters.length > 0) {
        await client.query(
          `UPDATE public.orders SET ${setters.join(", ")} WHERE id = $1 AND business_id = $2`,
          params,
        );
      }
      const refreshed = await refreshOrder(client, input.businessId, input.orderId);

      // One record per edit that changed the dishes, in this transaction. A note-only edit is not an event (nothing was sold or removed).
      if (linesBefore) {
        const delta = lineDelta(linesBefore, await readLines(client, input.businessId, input.orderId));
        if (delta.added.length > 0 || delta.removed.length > 0) {
          const { rows: where } = await client.query<{ table_number: string | null }>(
            `SELECT t.table_number FROM public.orders o LEFT JOIN public.restaurant_tables t ON t.id = o.table_id WHERE o.id = $1`,
            [input.orderId],
          );
          const table = where[0]?.table_number ?? null;
          await recordAudit(client, input.audit, {
            action: "order.update",
            target: { type: "order", id: input.orderId, label: table ? `Table ${table}` : "an order" },
            changes: {
              total: { from: totalBefore, to: refreshed.total },
              lines_added: delta.added.length,
              lines_removed: delta.removed.length,
            },
            // A dish added already preparing, ready or served is a correction (a wrong plate eaten elsewhere): the
            // record says so, with the status each was added with.
            detail: {
              added: delta.added,
              removed: delta.removed,
              table,
              ...(input.startedLines && input.startedLines.length > 0 && !alreadyAdded
                ? { added_with_status: input.startedLines.map((l) => ({ item: l.item_name, quantity: l.quantity, status: l.status ?? "pending" })) }
                : {}),
            },
          });
        }
      }
      return { ok: true as const, order: refreshed };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Move a line to another status (kitchen, waiter, owner)
// ---------------------------------------------------------------------------

export async function setLineStatus(input: {
  businessId: string;
  orderId: string;
  role: ManagerRole | "waiter" | "kitchen" | "bar";
  lineId?: string;
  menuItemId: string;
  sizeId: string;
  status: string;
}): Promise<{ ok: true; order: Order } | ServiceError> {
  if (!STATUSES.includes(input.status as ItemStatus)) {
    return { ok: false, error: "Invalid item status" };
  }
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return {
          ok: false as const,
          code: "not_pending" as const,
          error: "Cannot update item status on a completed order",
        };
      }
      const notReady = await syncFromLegacyWriter(client, input.orderId);
      if (notReady) return notReady;

      const lines = await readLines(client, input.businessId, input.orderId);
      const line = findLine(lines, {
        lineId: input.lineId,
        menuItemId: input.menuItemId,
        sizeId: input.sizeId,
        status: input.status,
      });
      if (!line) return { ok: false as const, error: "Item not found in order" };

      // Kitchen and bar staff only move their own station's lines (plan section 5).
      if ((input.role === "kitchen" || input.role === "bar") && line.station !== input.role) {
        return { ok: false as const, error: `This item is made by the ${line.station}` };
      }

      const refused = checkStatusChange(input.role, line.status, input.status);
      if (refused) return { ok: false as const, error: refused };

      // A line the owner moves to Preparing by hand is a press of its own (its own preparation-group id).
      await client.query(
        `UPDATE public.order_items
            SET status = $3,
                preparing_started_at = CASE WHEN $3 = 'preparing' THEN now() ELSE preparing_started_at END,
                preparation_group_id = CASE WHEN $3 = 'preparing' THEN $4::uuid ELSE preparation_group_id END,
                ready_at = CASE WHEN $3 = 'ready' THEN now() ELSE ready_at END,
                served_at = CASE WHEN $3 = 'served' THEN now() ELSE served_at END
          WHERE business_id = $1 AND id = $2`,
        [input.businessId, line.id, input.status, randomUUID()],
      );
      return { ok: true as const, order: await refreshOrder(client, input.businessId, input.orderId) };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Station queues (plan sections 9.2 and 12)
// ---------------------------------------------------------------------------

export type StationTicketLine = {
  id: string;
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  quantity: number;
  note: string | null;
  /** To be packed for the guest to take away: the kitchen and bar pack it and the waiter hands it over. Absent = eaten here. */
  to_go?: boolean;
  status: "pending" | "preparing" | "ready";
  placed_at: string;
  // When Start was pressed for the line.
  preparing_started_at: string | null;
  // Which Start press moved it: lines with the same id were started in the same press, and are made and finished
  // together. Null for a line started before this existed (the screen then falls back to start times).
  preparation_group_id: string | null;
  ready_at: string | null;
};

// One table on a station screen: only that station's live lines, oldest order first. The age
// shown on a ticket comes from its lines (placed_at / ready_at), not from the order's creation:
// a table that orders again an hour later has a fresh line on an old order.
export type StationTicket = {
  order_id: string;
  /** Null for a takeaway. */
  table_id: string | null;
  /** A takeaway has no table: `table_number` then holds its label ("Takeaway · Karma") and the screen does not add "Table". */
  kind: "table" | "takeaway";
  table_number: string;
  // When the bill's first dish was placed (all stations): "T1 · 3:30 pm" on every ticket, so two groups' bills at one
  // table are never taken for one (plan next-party 3.4, D29).
  bill_since: string | null;
  special_note: string | null;
  lines: StationTicketLine[];
};

const isoOf = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

// Every screen that READS lines (the station queues, the To serve list, the ticket counts) first
// brings any active order whose JSON disagrees with its rows up to date: an order the previous app
// version created or edited during the deploy window. A reader may be the first to see it and a
// mutation may never come, so the read does what the mutations do. Fingerprints agree for every
// order the new app wrote, so this costs one cheap comparison per active order and locks nothing
// when nothing differs.
export async function resyncStaleOrders(businessId: string): Promise<void> {
  const stale = await pool.query<{ id: string }>(
    `SELECT o.id FROM public.orders o
      WHERE o.business_id = $1 AND o.payment_status = 'pending'
        AND public.order_lines_fingerprint_json(o.items) <> public.order_lines_fingerprint_rows(o.id)`,
    [businessId],
  );
  for (const row of stale.rows) {
    await pool.query("SELECT public.sync_order_from_json($1)", [row.id]);
  }
}

// Everything a station screen shows, read in one query (after the re-sync above).
export async function readStationQueue(
  businessId: string,
  station: Station,
): Promise<StationTicket[]> {
  await resyncStaleOrders(businessId);

  const { rows } = await pool.query<
    Omit<StationTicketLine, "placed_at" | "preparing_started_at" | "ready_at"> & {
      order_id: string;
      table_id: string | null;
      kind: "table" | "takeaway";
      table_number: string;
      bill_since: string | Date | null;
      special_note: string | null;
      placed_at: string | Date;
      preparing_started_at: string | Date | null;
      ready_at: string | Date | null;
    }
  >(
    `SELECT i.id, i.order_id, i.menu_item_id, i.size_id, i.item_name, i.size_name,
            i.quantity, i.note, i.to_go, i.status, i.placed_at, i.preparing_started_at, i.preparation_group_id, i.ready_at,
            o.table_id, o.special_note, o.kind,
            CASE WHEN o.kind = 'takeaway' THEN 'Takeaway · ' || coalesce(o.customer_name, '') ELSE coalesce(t.table_number, '?') END AS table_number,
            (SELECT min(x.placed_at) FROM public.order_items x
              WHERE x.order_id = o.id AND x.business_id = o.business_id) AS bill_since
       FROM public.order_items i
       JOIN public.orders o ON o.id = i.order_id AND o.business_id = i.business_id
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
      WHERE i.business_id = $1 AND i.station = $2
        AND i.status IN ('pending','preparing','ready')
        AND o.payment_status = 'pending'
      ORDER BY o.created_at, o.id, i.seq`,
    [businessId, station],
  );

  const tickets: StationTicket[] = [];
  for (const row of rows) {
    const last = tickets[tickets.length - 1];
    const ticket =
      last && last.order_id === row.order_id
        ? last
        : (tickets.push({
            order_id: row.order_id,
            table_id: row.table_id,
            kind: row.kind,
            table_number: row.table_number,
            bill_since: row.bill_since ? isoOf(row.bill_since) : null,
            special_note: row.special_note,
            lines: [],
          }),
          tickets[tickets.length - 1]);
    ticket.lines.push({
      id: row.id,
      menu_item_id: row.menu_item_id,
      size_id: row.size_id,
      item_name: row.item_name,
      size_name: row.size_name,
      quantity: row.quantity,
      note: row.note,
      ...(row.to_go ? { to_go: true } : {}),
      status: row.status,
      placed_at: isoOf(row.placed_at),
      preparing_started_at: row.preparing_started_at ? isoOf(row.preparing_started_at) : null,
      preparation_group_id: row.preparation_group_id,
      ready_at: row.ready_at ? isoOf(row.ready_at) : null,
    });
  }
  return tickets;
}

// How long a station screen keeps telling the cooks that a table's dishes were cancelled by the owner.
export const CANCELLATION_NOTICE_MINUTES = 15;

// One table whose dishes the owner cancelled (a write-off), as the station that was making them sees it:
// the dishes it had not finished, so a cook stops making them instead of finding them gone.
export type StationCancellation = {
  order_id: string;
  table_number: string;
  bill_since: string | null;
  cancelled_at: string;
  lines: Array<{ id: string; item_name: string; size_name: string; quantity: number; started: boolean }>;
};

// The dishes of this station the owner took away in the last CANCELLATION_NOTICE_MINUTES, newest table first. Two ways
// leave the same notice:
//  - a Reset or Cancel order CANCELS the lines. What each was doing comes from its cancel reason (see cancelBillLines),
//    not from the status columns, which keep old values: a dish that was not started or was being made or ready is
//    listed (`started` for the last two); one already served, or held back for approval, is left out.
//  - Write off this bill keeps the lines as they were (migration 039) and only ends the bill, which hides it from the
//    stations; so a dish of a written-off bill that was still waiting, being made or ready is listed too, by its status
//    (`started` for being made or ready), timed from when the bill was written off. Without this the cook loses the card
//    and cannot tell that the dish is no longer wanted. An empty bill, and a bill the guests paid, have nothing to tell.
export async function readStationCancellations(businessId: string, station: Station): Promise<StationCancellation[]> {
  const { rows } = await pool.query<{
    id: string;
    order_id: string;
    item_name: string;
    size_name: string;
    quantity: number;
    started: boolean;
    cancelled_at: string | Date;
    table_number: string;
    bill_since: string | Date | null;
  }>(
    `SELECT n.id, n.order_id, n.item_name, n.size_name, n.quantity, n.cancelled_at, n.started,
            CASE WHEN o.kind = 'takeaway' THEN 'Takeaway · ' || coalesce(o.customer_name, '') ELSE coalesce(t.table_number, '?') END AS table_number,
            (SELECT min(x.placed_at) FROM public.order_items x
              WHERE x.order_id = o.id AND x.business_id = o.business_id) AS bill_since
       FROM (
         SELECT i.id, i.order_id, i.business_id, i.item_name, i.size_name, i.quantity, i.seq, i.cancelled_at,
                (i.cancel_reason = 'table_reset_started') AS started
           FROM public.order_items i
          WHERE i.business_id = $1 AND i.station = $2
            AND i.status = 'cancelled' AND i.cancel_reason IN ('table_reset', 'table_reset_started')
            AND i.cancelled_at > now() - make_interval(mins => $3)
         UNION ALL
         SELECT i.id, i.order_id, i.business_id, i.item_name, i.size_name, i.quantity, i.seq, w.written_off_at,
                (i.status IN ('preparing', 'ready')) AS started
           FROM public.order_items i
           JOIN public.orders w ON w.id = i.order_id AND w.business_id = i.business_id
          WHERE i.business_id = $1 AND i.station = $2
            AND w.payment_status = 'written_off' AND w.write_off_reason IN ('owner', 'new_party')
            AND w.written_off_at > now() - make_interval(mins => $3)
            AND i.status IN ('pending', 'preparing', 'ready')
       ) n
       JOIN public.orders o ON o.id = n.order_id AND o.business_id = n.business_id
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
      ORDER BY n.cancelled_at DESC, n.seq`,
    [businessId, station, CANCELLATION_NOTICE_MINUTES],
  );
  const byOrder = new Map<string, StationCancellation>();
  for (const row of rows) {
    const entry =
      byOrder.get(row.order_id) ??
      {
        order_id: row.order_id,
        table_number: row.table_number,
        bill_since: row.bill_since ? isoOf(row.bill_since) : null,
        cancelled_at: isoOf(row.cancelled_at),
        lines: [],
      };
    entry.lines.push({ id: row.id, item_name: row.item_name, size_name: row.size_name, quantity: row.quantity, started: row.started });
    byOrder.set(row.order_id, entry);
  }
  return [...byOrder.values()];
}

// A customer's send has an undo time after it was sent (plan 9.2, S48), but Start does not wait for it: the moment the
// kitchen starts a line the dish is being made, so the customer's undo of that send ends (undoRound answers
// `too_late`, and the guest's screen drops the Undo button). Waiting for the window made a bulk Start skip the
// tables that had just sent, and the second press then formed a group of its own.

// A station's button (plan 9.2): Start moves pending lines of this station forward to preparing, Ready
// preparing lines to ready, Served ready lines to served (the kitchen or bar hands the plate over itself). Since 2026-11-21 a press names the lines it moves (one dish of a table, or a bulk
// group's lines of this order); omitted, every line of the order at this station in the right state moves.
// When two devices press the same button, the second finds nothing to move and is told so (rule 9).
// Returns the moved line ids so the caller can offer Undo for exactly these lines.
//
// A Start stamps one preparation-group id on the lines it moves (migration 032). A press that moves several
// orders passes the same id to each, so they are one group on the Preparing column however long the tables took;
// without one, this call is a press of its own and makes up a fresh id.
export async function advanceStationTicket(input: {
  businessId: string;
  orderId: string;
  role: ManagerRole | StationRole;
  station: Station;
  to: "preparing" | "ready" | "served";
  lineIds?: string[];
  preparationGroupId?: string;
}): Promise<{ ok: true; order: Order; movedLineIds: string[]; at: string } | ServiceError> {
  if (!isManagerRole(input.role) && input.role !== input.station) {
    return { ok: false, error: `This ticket belongs to the ${input.station}` };
  }
  const from = input.to === "preparing" ? "pending" : input.to === "ready" ? "preparing" : "ready";
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return {
          ok: false as const,
          code: "not_pending" as const,
          error: "Cannot update items on a completed order",
        };
      }
      const notReady = await syncFromLegacyWriter(client, input.orderId);
      if (notReady) return notReady;

      // A takeaway is handed over by the owner or a waiter (they choose paid or pay later); the station only cooks it.
      if (input.to === "served") {
        const kind = await client.query(`SELECT 1 FROM public.orders WHERE id = $1 AND business_id = $2 AND kind = 'takeaway'`, [input.orderId, input.businessId]);
        if (kind.rowCount) {
          return { ok: false as const, code: "conflict" as const, error: "A takeaway is handed over by the owner or a waiter" };
        }
      }

      // `at` is the exact time this press stamped on its lines (as text, to the microsecond): the Undo of this press
      // must name it, so it can never undo a later press of the same dish.
      const { rows } = await client.query<{ id: string; at: string }>(
        `UPDATE public.order_items i
            SET status = $4,
                preparing_started_at = CASE WHEN $4 = 'preparing' THEN now() ELSE preparing_started_at END,
                preparation_group_id = CASE WHEN $4 = 'preparing' THEN $7::uuid ELSE preparation_group_id END,
                ready_at = CASE WHEN $4 = 'ready' THEN now() ELSE ready_at END,
                served_at = CASE WHEN $4 = 'served' THEN now() ELSE served_at END
          WHERE i.business_id = $1 AND i.order_id = $2 AND i.station = $3 AND i.status = $5
            AND ($6::uuid[] IS NULL OR i.id = ANY($6::uuid[]))
          RETURNING i.id, (CASE WHEN $4 = 'preparing' THEN i.preparing_started_at WHEN $4 = 'ready' THEN i.ready_at ELSE i.served_at END)::text AS at`,
        [input.businessId, input.orderId, input.station, input.to, from, input.lineIds ?? null, input.preparationGroupId ?? randomUUID()],
      );
      if (rows.length === 0) {
        return { ok: false as const, code: "conflict" as const, error: "Already done" };
      }
      return {
        ok: true as const,
        order: await refreshOrder(client, input.businessId, input.orderId),
        movedLineIds: rows.map((r) => r.id),
        at: rows[0].at,
      };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// Which of the lines an Undo names it may still undo (audit F11): lines that are still in the state the press left
// them in, that carry the stamp of THAT press (when the request names it), and that the press made within the undo
// window. Anything else is counted, so the answer can say why nothing happened instead of pretending it worked.
async function classifyUndo(
  client: PoolClient,
  input: {
    businessId: string;
    orderId: string;
    lineIds: string[];
    status: "preparing" | "ready" | "served";
    stamp: "preparing_started_at" | "ready_at" | "served_at";
    at: string | null;
    station?: Station;
  },
): Promise<{ eligible: string[]; late: number; movedOn: number }> {
  const { rows } = await client.query<{ id: string; status: string; fresh: boolean; same: boolean }>(
    `SELECT i.id, i.status,
            (i.${input.stamp} IS NOT NULL AND i.${input.stamp} >= now() - make_interval(secs => $5)) AS fresh,
            ($6::timestamptz IS NULL OR i.${input.stamp} = $6::timestamptz) AS same
       FROM public.order_items i
      WHERE i.business_id = $1 AND i.order_id = $2 AND i.id = ANY($3::uuid[])
        AND ($4::text IS NULL OR i.station = $4)`,
    [input.businessId, input.orderId, input.lineIds, input.station ?? null, UNDO_SERVER_SECONDS, input.at],
  );
  const mine = rows.filter((r) => r.status === input.status && r.same);
  const eligible = mine.filter((r) => r.fresh).map((r) => r.id);
  return { eligible, late: mine.length - eligible.length, movedOn: input.lineIds.length - mine.length };
}

const refusal = (c: { late: number }): ServiceError => ({
  ok: false,
  code: "conflict",
  error: c.late > 0 ? TOO_LATE_TO_UNDO : ALREADY_MOVED_ON,
});

// What an owner's reversal or override of a dish says in the activity log (plan 5.2): the table and the dishes ("2 × Momo"),
// written in the reversal's own transaction. Staff-made, so it is audited; the press it undoes is routine and is not.
export async function recordLineChange(
  client: PoolClient,
  audit: AuditContext,
  action: "station.lines.undo" | "station.lines.back" | "order.serve.undo" | "order.line.cancel" | "order.settle.serve",
  orderId: string,
  lineIds: string[],
): Promise<void> {
  const { rows } = await client.query<{ table_number: string | null; lines: string[] | null }>(
    `SELECT t.table_number,
            (SELECT array_agg(i.quantity || ' × ' || i.item_name || CASE WHEN coalesce(i.size_name, '') = '' THEN '' ELSE ' (' || i.size_name || ')' END ORDER BY i.seq)
               FROM public.order_items i WHERE i.order_id = o.id AND i.id = ANY($2::uuid[])) AS lines
       FROM public.orders o LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
      WHERE o.id = $1`,
    [orderId, lineIds],
  );
  const table = rows[0]?.table_number ?? null;
  const lines = rows[0]?.lines ?? [];
  await recordAudit(client, audit, {
    action,
    target: { type: "order", id: orderId, label: table ? `Table ${table}` : "an order" },
    detail: action === "order.line.cancel" ? { table, dish: lines[0] ?? null } : { table, lines },
  });
}

// The 10-second Undo of a Start or Ready press (plan 9.5 rule 4): exactly the lines that press moved
// go back one step. The server enforces what the screen shows (audit F11): only within the undo window (see
// lib/utils/undo-window.ts), only while the lines still sit where the press put them, and, when the request names
// the press (`at`, the stamp it returned), only lines that press moved, so an Undo that arrives late can never undo
// a newer Start or Ready of the same dish. A refused Undo says why; it does not pretend to have worked.
export async function undoStationTicket(input: {
  businessId: string;
  orderId: string;
  role: ManagerRole | StationRole;
  station: Station;
  lineIds: string[];
  undoOf: "preparing" | "ready" | "served";
  at?: string;
  /** Who is undoing it, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<{ ok: true; order: Order } | ServiceError> {
  if (!isManagerRole(input.role) && input.role !== input.station) {
    return { ok: false, error: `This ticket belongs to the ${input.station}` };
  }
  if (input.lineIds.length === 0) return { ok: false, error: "Nothing to undo" };
  const backTo = input.undoOf === "preparing" ? "pending" : input.undoOf === "ready" ? "preparing" : "ready";
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return {
          ok: false as const,
          code: "not_pending" as const,
          error: "Cannot update items on a completed order",
        };
      }
      const notReady = await syncFromLegacyWriter(client, input.orderId);
      if (notReady) return notReady;

      const checked = await classifyUndo(client, {
        businessId: input.businessId,
        orderId: input.orderId,
        lineIds: input.lineIds,
        status: input.undoOf,
        stamp: input.undoOf === "preparing" ? "preparing_started_at" : input.undoOf === "ready" ? "ready_at" : "served_at",
        at: input.at ?? null,
        station: input.station,
      });
      if (checked.eligible.length === 0) return refusal(checked);

      await client.query(
        `UPDATE public.order_items
            SET status = $4,
                preparing_started_at = CASE WHEN $4 = 'pending' THEN NULL ELSE preparing_started_at END,
                preparation_group_id = CASE WHEN $4 = 'pending' THEN NULL ELSE preparation_group_id END,
                ready_at = CASE WHEN $5 = 'ready' THEN NULL ELSE ready_at END,
                served_at = CASE WHEN $5 = 'served' THEN NULL ELSE served_at END
          WHERE business_id = $1 AND order_id = $2 AND station = $3
            AND id = ANY($6::uuid[]) AND status = $5`,
        [input.businessId, input.orderId, input.station, backTo, input.undoOf, checked.eligible],
      );
      await recordLineChange(client, input.audit, "station.lines.undo", input.orderId, checked.eligible);
      return { ok: true as const, order: await refreshOrder(client, input.businessId, input.orderId) };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

/** What a line had before it was moved back, so the 5-second Undo can put exactly that back (times as Postgres text). */
export type RestoreLine = { id: string; started: string | null; group: string | null; ready: string | null };

// A station's card dragged one column back, for a mistake found after the Undo has gone: Preparing to New, or Ready to
// Preparing. Unlike the Undo it has no time limit, so it never trusts a stamp: it moves only the named lines of its own
// station that still sit in `from`, on a bill that is still open, and leaves anything that moved on meanwhile alone.
// Going back to New clears the start (the dish is not being made); going back to Preparing clears the finish and keeps
// the start. It returns what it cleared (`restore`) and when (`at`), for the Undo of this move.
export async function moveStationLinesBack(input: {
  businessId: string;
  orderId: string;
  role: ManagerRole | StationRole;
  station: Station;
  lineIds: string[];
  from: "preparing" | "ready";
  /** Who moved it back, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<{ ok: true; movedLineIds: string[]; at: string; restore: RestoreLine[] } | ServiceError> {
  if (!isManagerRole(input.role) && input.role !== input.station) {
    return { ok: false, error: `This ticket belongs to the ${input.station}` };
  }
  if (input.lineIds.length === 0) return { ok: false, error: "Nothing to move back" };
  const backTo = input.from === "preparing" ? "pending" : "preparing";
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return { ok: false as const, code: "not_pending" as const, error: "Cannot update items on a completed order" };
      }
      const notReady = await syncFromLegacyWriter(client, input.orderId);
      if (notReady) return notReady;

      // `old` is read in the same statement, under the order lock, so the values handed back are exactly what was cleared.
      const { rows } = await client.query<{ id: string; started: string | null; grp: string | null; ready: string | null; at: string }>(
        `WITH old AS (
           SELECT id, preparing_started_at, preparation_group_id, ready_at
             FROM public.order_items
            WHERE business_id = $1 AND order_id = $2 AND station = $3
              AND id = ANY($6::uuid[]) AND status = $5
         )
         UPDATE public.order_items i
            SET status = $4,
                preparing_started_at = CASE WHEN $4 = 'pending' THEN NULL ELSE i.preparing_started_at END,
                preparation_group_id = CASE WHEN $4 = 'pending' THEN NULL ELSE i.preparation_group_id END,
                ready_at = CASE WHEN $5 = 'ready' THEN NULL ELSE i.ready_at END
           FROM old
          WHERE i.id = old.id
          RETURNING i.id, old.preparing_started_at::text AS started, old.preparation_group_id::text AS grp,
                    old.ready_at::text AS ready, now()::text AS at`,
        [input.businessId, input.orderId, input.station, backTo, input.from, input.lineIds],
      );
      if (rows.length === 0) return { ok: false as const, code: "conflict" as const, error: ALREADY_MOVED_ON };
      const moved = rows.map((r) => r.id);
      await recordLineChange(client, input.audit, "station.lines.back", input.orderId, moved);
      // the order's own copy of its dishes follows, like every other move (or the next sync would put them back)
      await refreshOrder(client, input.businessId, input.orderId);
      return {
        ok: true as const,
        movedLineIds: moved,
        at: rows[0].at,
        restore: rows.map((r) => ({ id: r.id, started: r.started, group: r.grp, ready: r.ready })),
      };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// The 5-second Undo of a card dragged back: the lines go forward to `from` again WITH the times the move cleared, so a
// plate that was Ready for 8 minutes is still Ready for 8 minutes and keeps its place in the queue (a fresh Ready press
// would stamp now and send it to the bottom). The times come from the screen, which got them from the move, so they are
// checked here: only within the undo window of the move (`at`, the move's own stamp), only for lines still exactly where
// the move left them, and only times that fit the dish (a start no later than now, a ready time between its start and
// now). Anything else is left alone.
export async function restoreStationLinesBack(input: {
  businessId: string;
  orderId: string;
  role: ManagerRole | StationRole;
  station: Station;
  /** The column the lines were dragged back FROM, where the Undo puts them again. */
  from: "preparing" | "ready";
  at: string;
  lines: RestoreLine[];
  audit: AuditContext;
}): Promise<{ ok: true; restoredLineIds: string[] } | ServiceError> {
  if (!isManagerRole(input.role) && input.role !== input.station) {
    return { ok: false, error: `This ticket belongs to the ${input.station}` };
  }
  if (input.lines.length === 0) return { ok: false, error: "Nothing to undo" };
  const leftIn = input.from === "preparing" ? "pending" : "preparing";
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return { ok: false as const, code: "not_pending" as const, error: "Cannot update items on a completed order" };
      }
      const notReady = await syncFromLegacyWriter(client, input.orderId);
      if (notReady) return notReady;

      const fresh = await client.query<{ fresh: boolean }>(
        `SELECT ($1::timestamptz >= now() - make_interval(secs => $2) AND $1::timestamptz <= now()) AS fresh`,
        [input.at, UNDO_SERVER_SECONDS],
      );
      if (!fresh.rows[0]?.fresh) return { ok: false as const, code: "conflict" as const, error: TOO_LATE_TO_UNDO };

      const { rows } = await client.query<{ id: string }>(
        `UPDATE public.order_items i
            SET status = $4,
                preparing_started_at = CASE WHEN $4 = 'preparing' THEN p.started ELSE i.preparing_started_at END,
                preparation_group_id = CASE WHEN $4 = 'preparing' THEN p.grp ELSE i.preparation_group_id END,
                ready_at = CASE WHEN $4 = 'ready' THEN p.ready ELSE i.ready_at END
           FROM unnest($6::uuid[], $7::timestamptz[], $8::uuid[], $9::timestamptz[]) AS p(id, started, grp, ready)
          WHERE i.id = p.id AND i.business_id = $1 AND i.order_id = $2 AND i.station = $3 AND i.status = $5
            -- an empty old time (rows written by the older order format) is put back empty
            AND ($4 <> 'preparing' OR (i.preparing_started_at IS NULL AND (p.started IS NULL OR p.started <= now())))
            AND ($4 <> 'ready' OR (i.ready_at IS NULL AND (p.ready IS NULL OR (p.ready <= now()
                                   AND (i.preparing_started_at IS NULL OR p.ready >= i.preparing_started_at)))))
          RETURNING i.id`,
        [
          input.businessId,
          input.orderId,
          input.station,
          input.from,
          leftIn,
          input.lines.map((l) => l.id),
          input.lines.map((l) => l.started),
          input.lines.map((l) => l.group),
          input.lines.map((l) => l.ready),
        ],
      );
      if (rows.length === 0) return { ok: false as const, code: "conflict" as const, error: ALREADY_MOVED_ON };
      const restored = rows.map((r) => r.id);
      await recordLineChange(client, input.audit, "station.lines.undo", input.orderId, restored);
      await refreshOrder(client, input.businessId, input.orderId);
      return { ok: true as const, restoredLineIds: restored };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// Cancel a line that has not been started, with a reason (plan section 5: the owner anywhere,
// kitchen and bar on their own station only). The row is kept as history; the JSON and totals are
// rewritten without it.
export async function cancelPendingLine(input: {
  businessId: string;
  orderId: string;
  userId: string;
  role: ManagerRole | StationRole;
  lineId: string;
  reason: string;
  /** Who is cancelling it, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<{ ok: true; order: Order } | ServiceError> {
  const reason = cleanNote(input.reason);
  if (!reason.ok) return { ok: false, error: reason.error };
  if (!reason.note) return { ok: false, error: "A cancellation needs a reason" };
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return {
          ok: false as const,
          code: "not_pending" as const,
          error: "Cannot update items on a completed order",
        };
      }
      const notReady = await syncFromLegacyWriter(client, input.orderId);
      if (notReady) return notReady;
      // A takeaway that has been paid is a settled bill (it stays open only until it is handed over): dropping a dish would lower
      // the order below what the customer paid, and nothing records a refund. The owner settles it by hand.
      if (await takeawayIsPaid(client, input.businessId, input.orderId)) {
        return {
          ok: false as const,
          code: "not_pending" as const,
          error: "This takeaway has been paid, so a dish cannot be cancelled. Ask the owner to settle it.",
        };
      }

      const lines = await readLines(client, input.businessId, input.orderId);
      const line = lines.find((l) => l.id === input.lineId);
      if (!line) return { ok: false as const, error: "Item not found in order" };
      if ((input.role === "kitchen" || input.role === "bar") && line.station !== input.role) {
        return { ok: false as const, error: `This item is made by the ${line.station}` };
      }
      if (line.status !== "pending") {
        return { ok: false as const, error: "Only an item that has not been started can be cancelled here" };
      }

      await client.query(
        `UPDATE public.order_items
            SET status = 'cancelled', cancelled_at = now(), cancelled_by = $3, cancel_reason = $4
          WHERE business_id = $1 AND id = $2`,
        [input.businessId, input.lineId, input.userId, reason.note],
      );
      await recordLineChange(client, input.audit, "order.line.cancel", input.orderId, [input.lineId]);
      return { ok: true as const, order: await refreshOrder(client, input.businessId, input.orderId) };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// The owner's "To serve" list (plan 9.2): ready lines across all tables and both stations
// ---------------------------------------------------------------------------

export type ReadyTable = {
  order_id: string;
  table_id: string | null;
  kind: "table" | "takeaway";
  table_number: string;
  // When the newest of these ready lines became ready: "Ready 3 min ago" counts from here.
  ready_at: string;
  lines: Array<{
    id: string;
    item_name: string;
    size_name: string;
    quantity: number;
    note: string | null;
    station: Station;
    /** Absent = eaten here. */
    to_go?: boolean;
  }>;
};

export async function readReadyLines(businessId: string): Promise<ReadyTable[]> {
  await resyncStaleOrders(businessId);
  const { rows } = await pool.query<{
    id: string;
    order_id: string;
    table_id: string | null;
    kind: "table" | "takeaway";
    table_number: string;
    item_name: string;
    size_name: string;
    quantity: number;
    note: string | null;
    station: Station;
    to_go: boolean;
    ready_at: string | Date | null;
  }>(
    `SELECT i.id, i.order_id, i.item_name, i.size_name, i.quantity, i.note, i.station, i.to_go, i.ready_at,
            o.table_id, o.kind, CASE WHEN o.kind = 'takeaway' THEN 'Takeaway · ' || coalesce(o.customer_name, '') ELSE coalesce(t.table_number, '?') END AS table_number
       FROM public.order_items i
       JOIN public.orders o ON o.id = i.order_id AND o.business_id = i.business_id
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
      WHERE i.business_id = $1 AND i.status = 'ready' AND o.payment_status = 'pending'
      ORDER BY min(i.ready_at) OVER (PARTITION BY i.order_id), i.order_id, i.seq`,
    [businessId],
  );
  const tables: ReadyTable[] = [];
  for (const row of rows) {
    const last = tables[tables.length - 1];
    const table =
      last && last.order_id === row.order_id
        ? last
        : (tables.push({
            order_id: row.order_id,
            table_id: row.table_id,
            kind: row.kind,
            table_number: row.table_number,
            ready_at: isoOf(row.ready_at ?? new Date()),
            lines: [],
          }),
          tables[tables.length - 1]);
    if (row.ready_at && isoOf(row.ready_at) > table.ready_at) table.ready_at = isoOf(row.ready_at);
    table.lines.push({
      id: row.id,
      item_name: row.item_name,
      size_name: row.size_name,
      quantity: row.quantity,
      note: row.note,
      station: row.station,
      ...(row.to_go ? { to_go: true } : {}),
    });
  }
  return tables;
}

// "Served" on a table's card: every ready line of the order, both stations, becomes served at once.
// Pressed twice (two staff carrying plates), the second press finds nothing and is told so.
export async function serveReadyLines(input: {
  businessId: string;
  orderId: string;
  role: ManagerRole | "waiter";
}): Promise<{ ok: true; order: Order; movedLineIds: string[]; at: string } | ServiceError> {
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return {
          ok: false as const,
          code: "not_pending" as const,
          error: "Cannot update items on a completed order",
        };
      }
      const notReady = await syncFromLegacyWriter(client, input.orderId);
      if (notReady) return notReady;

      // `at`: the exact time this press stamped (as text), which its Undo must name (audit F11).
      const { rows } = await client.query<{ id: string; at: string }>(
        `UPDATE public.order_items
            SET status = 'served', served_at = now()
          WHERE business_id = $1 AND order_id = $2 AND status = 'ready'
          RETURNING id, served_at::text AS at`,
        [input.businessId, input.orderId],
      );
      if (rows.length === 0) {
        return { ok: false as const, code: "conflict" as const, error: "Already done" };
      }
      return {
        ok: true as const,
        order: await refreshOrder(client, input.businessId, input.orderId),
        movedLineIds: rows.map((r) => r.id),
        at: rows[0].at,
      };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// The 10-second Undo of a Served press: exactly those lines go back to ready. Like the station Undo (audit F11) it is
// refused after the undo window, and when the request names the press (`at`) it only undoes lines that press served.
export async function unserveLines(input: {
  businessId: string;
  orderId: string;
  role: ManagerRole | "waiter";
  lineIds: string[];
  at?: string;
  /** Who is undoing it, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<{ ok: true; order: Order } | ServiceError> {
  if (input.lineIds.length === 0) return { ok: false, error: "Nothing to undo" };
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return {
          ok: false as const,
          code: "not_pending" as const,
          error: "Cannot update items on a completed order",
        };
      }
      const notReady = await syncFromLegacyWriter(client, input.orderId);
      if (notReady) return notReady;

      const checked = await classifyUndo(client, {
        businessId: input.businessId,
        orderId: input.orderId,
        lineIds: input.lineIds,
        status: "served",
        stamp: "served_at",
        at: input.at ?? null,
      });
      if (checked.eligible.length === 0) return refusal(checked);

      await client.query(
        `UPDATE public.order_items
            SET status = 'ready', served_at = NULL
          WHERE business_id = $1 AND order_id = $2 AND id = ANY($3::uuid[]) AND status = 'served'`,
        [input.businessId, input.orderId, checked.eligible],
      );
      await recordLineChange(client, input.audit, "order.serve.undo", input.orderId, checked.eligible);
      return { ok: true as const, order: await refreshOrder(client, input.businessId, input.orderId) };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// The owner's Kitchen | Bar tabs: what each station has waiting, and whether the bar exists
// ---------------------------------------------------------------------------

export type StationCounts = {
  separate_bar: boolean;
  // new: tickets with at least one line not started yet; open: tickets with any live line.
  kitchen: { new: number; open: number };
  bar: { new: number; open: number };
};

export async function readStationCounts(businessId: string): Promise<StationCounts> {
  await resyncStaleOrders(businessId);
  const [settings, counts] = await Promise.all([
    pool.query<{ separate_bar: boolean }>(
      `SELECT separate_bar FROM public.business_settings WHERE business_id = $1`,
      [businessId],
    ),
    pool.query<{ station: Station; new_tickets: string; open_tickets: string }>(
      `SELECT i.station,
              count(DISTINCT i.order_id) FILTER (WHERE i.status = 'pending') AS new_tickets,
              count(DISTINCT i.order_id) AS open_tickets
         FROM public.order_items i
         JOIN public.orders o ON o.id = i.order_id AND o.business_id = i.business_id
        WHERE i.business_id = $1 AND i.status IN ('pending','preparing','ready')
          AND o.payment_status = 'pending'
        GROUP BY i.station`,
      [businessId],
    ),
  ]);
  const result: StationCounts = {
    // A missing settings row means "all defaults" (migration 015).
    separate_bar: settings.rows[0]?.separate_bar ?? false,
    kitchen: { new: 0, open: 0 },
    bar: { new: 0, open: 0 },
  };
  for (const row of counts.rows) {
    result[row.station] = { new: Number(row.new_tickets), open: Number(row.open_tickets) };
  }
  return result;
}
