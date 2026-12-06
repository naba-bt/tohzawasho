// Later rounds of an open table (plan 7.3, 7.5, 7.10, 8.2): once the table is open, a send goes straight
// to the stations and nobody has to be asked, unless it is a large order.
//
//   send    open table, rows named with their versions, one key per press
//             small    the lines join the table's order at once (accepted, nobody is asked)
//             large    over the limits in 7.10: held, a large_order request goes to the owner, the rows
//                      stay consumed until the owner answers or the request runs out
//   undo    the sender (or the captain) takes a whole send back within the undo window: its lines are
//           cancelled while none has been started and its rows return to the shared list; a large
//           order that is still waiting can be withdrawn at any time
//   decide  the owner's Accept or Decline of a large order, bound to the request and to the total on the card
//
// Who may send comes from business_settings.who_can_send (the captain always may). Limits are per device
// and per table (7.10). resolveMember takes the order and then the session (the canonical lock order in
// service.ts) before anything else here.

import { pool, withTransaction } from "@/lib/db";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordTableEvent } from "@/lib/sessions/staff-audit";
import { cancelCustomerLine, cancelSubmissionLines, placeAcceptedCustomerLines, type NewLine } from "@/lib/orders/service";
import { totalWithCharges, MAX_ROWS_IN_LIST } from "@/lib/sessions/basket";
import { payloadHash } from "@/lib/sessions/first-order";
import { quoteDifference, type PriceChange, type ReviewedRow } from "@/lib/sessions/quote";
import { ratesFor, type Rates } from "@/lib/sessions/rates";
import { canSend } from "@/lib/sessions/send-rules";
import {
  audit,
  closeExpiredSession,
  customerOrderingOn,
  groupBill,
  linkGroupBill,
  lockSessionOrderFirst,
  MAX_OPEN_REQUESTS_PER_TABLE,
  resolveMember,
  returnRowsToList,
  type Db,
} from "@/lib/sessions/service";

export const MAX_SENDS_PER_DEVICE = 6;
export const SEND_WINDOW_MINUTES = 10;
export const MIN_SECONDS_BETWEEN_SENDS = 10;
export const MAX_SENDS_PER_TABLE_PER_HOUR = 40;

export type BadLine = { rowId: string; reason: "unavailable" };

type RoundSettings = {
  who_can_send: "anyone" | "captain";
  undo_seconds: number;
  request_expiry_minutes: number;
  large_order_lines: number;
  large_order_quantity: number;
  large_order_value: number;
};

const DEFAULT_SETTINGS: RoundSettings = {
  who_can_send: "anyone",
  undo_seconds: 10,
  request_expiry_minutes: 5,
  large_order_lines: 15,
  large_order_quantity: 60,
  large_order_value: 5000,
};

async function settingsOf(db: Db, businessId: string): Promise<RoundSettings> {
  const { rows } = await db.query<RoundSettings>(
    `SELECT who_can_send, undo_seconds, request_expiry_minutes, large_order_lines, large_order_quantity,
            large_order_value::float8 AS large_order_value
       FROM public.business_settings WHERE business_id = $1`,
    [businessId],
  );
  return rows[0] ?? DEFAULT_SETTINGS;
}

type Snapshot = { item_name: string; size_name: string; unit_price: number };

// The dish as it is on the menu now, or null when it is sold out or off the menu.
async function dishNow(db: Db, businessId: string, menuItemId: string, sizeId: string): Promise<Snapshot | null> {
  const { rows } = await db.query<Snapshot>(
    `SELECT mi.name AS item_name, sz.size_name, sz.price::float8 AS unit_price
       FROM public.menu_items mi
       JOIN public.menu_categories mc ON mc.id = mi.category_id
       JOIN public.menu_item_sizes sz ON sz.item_id = mi.id
      WHERE mi.id = $1 AND sz.id = $2 AND mc.business_id = $3
        AND coalesce(mi.is_available, true) AND NOT coalesce(mi.is_hidden, false) AND coalesce(mc.is_active, true)`,
    [menuItemId, sizeId, businessId],
  );
  return rows[0] ?? null;
}

type HeldRow = { id: string; device_id: string; menu_item_id: string; size_id: string; quantity: number; note: string | null; to_go?: boolean };

// The lines a set of rows become on the order, or the dishes that can no longer be ordered.
async function linesFor(
  db: Db,
  businessId: string,
  rows: HeldRow[],
): Promise<{ lines: Array<NewLine & { addedByDeviceId: string }>; bad: Array<{ rowId: string; name: string }>; prices: Map<string, number> }> {
  const lines: Array<NewLine & { addedByDeviceId: string }> = [];
  const bad: Array<{ rowId: string; name: string }> = [];
  // The unit price each row is billed at, taken from the very lines built here (audit F06: consent is checked against these).
  const prices = new Map<string, number>();
  for (const row of rows) {
    const dish = await dishNow(db, businessId, row.menu_item_id, row.size_id);
    if (!dish) {
      const name = await db.query<{ name: string }>(`SELECT name FROM public.menu_items WHERE id = $1`, [row.menu_item_id]);
      bad.push({ rowId: row.id, name: name.rows[0]?.name ?? "A dish" });
      continue;
    }
    lines.push({
      menu_item_id: row.menu_item_id,
      size_id: row.size_id,
      item_name: dish.item_name,
      size_name: dish.size_name,
      unit_price: dish.unit_price,
      quantity: row.quantity,
      note: row.note,
      ...(row.to_go ? { to_go: true } : {}),
      addedByDeviceId: row.device_id,
    });
    prices.set(row.id, dish.unit_price);
  }
  return { lines, bad, prices };
}

const subtotalOf = (lines: Array<{ unit_price: number; quantity: number }>) =>
  lines.reduce((sum, l) => sum + l.unit_price * l.quantity, 0);

// ---------------------------------------------------------------------------
// Send
// ---------------------------------------------------------------------------

export type SendRoundResult =
  | { ok: true; status: "placed"; submissionId: string; orderId: string; undoSeconds: number; replayed: boolean }
  | { ok: true; status: "waiting"; submissionId: string; requestId: string; expiresAt: string; replayed: boolean }
  | {
      ok: false;
      reason:
        | "bad_request_id"
        | "not_a_member"
        | "not_available"
        | "not_open"
        | "not_captain"
        | "nothing_to_send"
        | "too_many_rows"
        | "duplicate_rows"
        | "key_reused"
        | "request_withdrawn"
        | "too_fast"
        | "too_many_sends"
        | "table_busy"
        | "request_pending"
        | "too_many_requests"
        | "list_changed"
        | "price_changed"
        | "already_sent"
        | "bad_lines"
        | "order_conflict";
      badLines?: BadLine[];
      retryAfterSeconds?: number;
      /** "price_changed": each dish whose price is not the one shown, and whether the tax or service rates are not. */
      changes?: PriceChange[];
      ratesChanged?: boolean;
    };

// `rows[].unitPrice` and `rates` are what the guest was shown (audit F06): when any of them is different now the send is
// refused with "price_changed", and the guest looks again. Left out by a page from before this, they are not checked.
export async function sendRound(input: {
  cookieToken: string | undefined;
  rows: Array<{ id: string; version: number; unitPrice?: number | null }>;
  clientRequestId: string;
  rates?: Rates | null;
}): Promise<SendRoundResult> {
  if (input.clientRequestId.length < 8 || input.clientRequestId.length > 64) return { ok: false, reason: "bad_request_id" };
  if (input.rows.length === 0) return { ok: false, reason: "nothing_to_send" };
  if (input.rows.length > MAX_ROWS_IN_LIST) return { ok: false, reason: "too_many_rows" };
  // One list row is one billable line: naming it twice must never become two portions.
  if (new Set(input.rows.map((r) => r.id)).size !== input.rows.length) return { ok: false, reason: "duplicate_rows" };

  return withTransaction(async (db): Promise<SendRoundResult> => {
    const member = await resolveMember(db, input.cookieToken);
    if (!member) return { ok: false, reason: "not_a_member" };
    const { businessId, tableId } = member.session;

    // A retry after a lost answer gets the first answer back, whatever has changed since.
    const previous = await db.query<{ id: string; status: string; payload_hash: string; order_id: string | null }>(
      `SELECT id, status, payload_hash, order_id FROM public.order_submissions
        WHERE actor_device_id = $1 AND client_request_id = $2`,
      [member.device.id, input.clientRequestId],
    );
    const old = previous.rows[0];
    if (old) {
      // A send that was undone, declined or ran out gave its rows back: it must be sent again with a new key.
      if (old.status !== "accepted" && old.status !== "held") return { ok: false, reason: "request_withdrawn" };
      const sent = await db.query<HeldRow>(
        `SELECT id, device_id, menu_item_id, size_id, quantity, note, to_go FROM public.basket_items
          WHERE session_id = $1 AND consumed_by_submission_id = $2`,
        [member.session.id, old.id],
      );
      // The same rows as the first send. Consumed rows cannot be edited, and the table is not part of this
      // check: a tab that was moved since the first send is still the same request.
      const sameContent = sent.rows.length === input.rows.length && input.rows.every((r) => sent.rows.some((s) => s.id === r.id));
      if (!sameContent) return { ok: false, reason: "key_reused" };
      if (old.status === "accepted" && old.order_id) {
        const settings = await settingsOf(db, businessId);
        return { ok: true, status: "placed", submissionId: old.id, orderId: old.order_id, undoSeconds: settings.undo_seconds, replayed: true };
      }
      const request = await db.query<{ id: string; expires_at: string }>(
        `SELECT id, expires_at FROM public.table_access_requests WHERE submission_id = $1`,
        [old.id],
      );
      if (request.rows[0]) {
        return { ok: true, status: "waiting", submissionId: old.id, requestId: request.rows[0].id, expiresAt: request.rows[0].expires_at, replayed: true };
      }
      return { ok: false, reason: "request_withdrawn" };
    }

    if (!(await customerOrderingOn(db, businessId))) return { ok: false, reason: "not_available" }; // the kill switches (7.11)
    if (member.session.status !== "open") return { ok: false, reason: "not_open" };
    const settings = await settingsOf(db, businessId);
    if (!canSend({ status: "open", isCaptain: member.device.role === "captain", whoCanSend: settings.who_can_send })) return { ok: false, reason: "not_captain" };

    // limits (7.10): a few sends per device, spaced out, and a ceiling per table
    const recent = await db.query<{ n: number; last_seconds: number | null; oldest_seconds: number | null }>(
      `SELECT count(*)::int AS n,
              extract(epoch FROM now() - max(created_at))::float8 AS last_seconds,
              extract(epoch FROM now() - min(created_at))::float8 AS oldest_seconds
         FROM public.order_submissions
        WHERE actor_device_id = $1 AND created_at > now() - make_interval(mins => $2)`,
      [member.device.id, SEND_WINDOW_MINUTES],
    );
    const { n, last_seconds, oldest_seconds } = recent.rows[0];
    if (last_seconds !== null && last_seconds < MIN_SECONDS_BETWEEN_SENDS) {
      return { ok: false, reason: "too_fast", retryAfterSeconds: Math.ceil(MIN_SECONDS_BETWEEN_SENDS - last_seconds) };
    }
    if (n >= MAX_SENDS_PER_DEVICE) {
      return { ok: false, reason: "too_many_sends", retryAfterSeconds: Math.ceil(SEND_WINDOW_MINUTES * 60 - (oldest_seconds ?? 0)) };
    }
    const tableCount = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.order_submissions
        WHERE session_id IN (SELECT id FROM public.table_sessions WHERE table_id = $1)
          AND source = 'customer' AND created_at > now() - interval '1 hour'`,
      [tableId],
    );
    if (tableCount.rows[0].n >= MAX_SENDS_PER_TABLE_PER_HOUR) return { ok: false, reason: "table_busy" };

    const named = await db.query<HeldRow & { version: number; consumed: boolean }>(
      `SELECT id, device_id, menu_item_id, size_id, quantity, note, to_go, version,
              (consumed_by_submission_id IS NOT NULL) AS consumed
         FROM public.basket_items WHERE session_id = $1 AND id = ANY($2::uuid[]) ORDER BY created_at, id FOR UPDATE`,
      [member.session.id, input.rows.map((r) => r.id)],
    );
    const byId = new Map(named.rows.map((r) => [r.id, r]));
    if (input.rows.some((r) => !byId.has(r.id))) return { ok: false, reason: "list_changed" };
    if (input.rows.some((r) => byId.get(r.id)!.consumed)) return { ok: false, reason: "already_sent" };
    if (input.rows.some((r) => byId.get(r.id)!.version !== r.version)) return { ok: false, reason: "list_changed" };

    const chosen = input.rows.map((r) => byId.get(r.id)!);
    const { lines, bad, prices } = await linesFor(db, businessId, chosen);
    if (bad.length > 0) {
      return { ok: false, reason: "bad_lines", badLines: bad.map((b) => ({ rowId: b.rowId, reason: "unavailable" as const })) };
    }

    // What the guest saw is compared with the prices of the lines that are about to be placed (not a second read of the
    // menu, which could have moved in between), and with the rates they will be billed at (the restaurant's row is held
    // until the end of this transaction, so a table with no tab yet is opened at the rates compared here).
    // The group's own bill (plan next-party 6.1): its rates, and where the lines go. At a table whose bills cannot be
    // told apart for a group from before they were linked, nothing is sent.
    const bill = await groupBill(db, member.session);
    if (bill === "unknown") return { ok: false, reason: "order_conflict" };
    const ratesNow = input.rates ? await ratesFor(db, businessId, bill, true) : null;
    const moved = quoteDifference({ reviewed: input.rows as ReviewedRow[], prices, reviewedRates: input.rates, ratesNow });
    if (moved) return { ok: false, reason: "price_changed", ...moved };

    const quantity = lines.reduce((sum, l) => sum + l.quantity, 0);
    const large =
      lines.length > settings.large_order_lines ||
      quantity > settings.large_order_quantity ||
      subtotalOf(lines) > settings.large_order_value;

    if (large) {
      const open = await db.query<{ mine: number; on_table: number }>(
        `SELECT count(*) FILTER (WHERE device_id = $1)::int AS mine, count(*)::int AS on_table
           FROM public.table_access_requests
          WHERE table_id = $2 AND status = 'pending' AND expires_at > now()`,
        [member.device.id, tableId],
      );
      if (open.rows[0].mine >= 1) return { ok: false, reason: "request_pending" };
      if (open.rows[0].on_table >= MAX_OPEN_REQUESTS_PER_TABLE) return { ok: false, reason: "too_many_requests" };
    }

    const hash = payloadHash(tableId, chosen);
    const submission = await db.query<{ id: string }>(
      `INSERT INTO public.order_submissions
         (business_id, session_id, actor_device_id, source, status, client_request_id, payload_hash)
       VALUES ($1, $2, $3, 'customer', 'held', $4, $5) RETURNING id`,
      [businessId, member.session.id, member.device.id, input.clientRequestId, hash],
    );
    const submissionId = submission.rows[0].id;
    await db.query(
      `UPDATE public.basket_items SET consumed_by_submission_id = $2, consumed_at = now()
        WHERE session_id = $1 AND id = ANY($3::uuid[])`,
      [member.session.id, submissionId, input.rows.map((r) => r.id)],
    );
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [member.session.id]);

    if (large) {
      const request = await db.query<{ id: string; expires_at: string }>(
        `INSERT INTO public.table_access_requests
           (business_id, table_id, session_id, device_id, kind, submission_id, payload_hash, status, expires_at)
         VALUES ($1, $2, $3, $4, 'large_order', $5, $6, 'pending', now() + make_interval(mins => $7))
         RETURNING id, expires_at`,
        [businessId, tableId, member.session.id, member.device.id, submissionId, hash, settings.request_expiry_minutes],
      );
      await audit(db, { businessId, sessionId: member.session.id, deviceId: member.device.id, kind: "large_order_held" });
      return { ok: true, status: "waiting", submissionId, requestId: request.rows[0].id, expiresAt: request.rows[0].expires_at, replayed: false };
    }

    const placed = await placeAcceptedCustomerLines(db, { businessId, tableId, submissionId, decidedBy: null, lines, billId: bill });
    if (!placed.ok) return { ok: false, reason: "order_conflict" };
    await linkGroupBill(db, member.session.id, placed.order.id);
    await audit(db, { businessId, sessionId: member.session.id, deviceId: member.device.id, kind: "round_sent" });
    return { ok: true, status: "placed", submissionId, orderId: placed.order.id, undoSeconds: settings.undo_seconds, replayed: false };
  });
}

// ---------------------------------------------------------------------------
// What became of a send (audit F05b)
// ---------------------------------------------------------------------------

export type SendStatusResult =
  | {
      ok: true;
      // placed: the lines are on the table's order. waiting: held for the owner (the first order, or a large
      // one). withdrawn: undone, declined or run out, its rows are back on the list. not_received: the
      // server never saw this key, so nothing was sent (and nothing will be taken for it later but a new send).
      state: "placed" | "waiting" | "withdrawn" | "not_received";
      submissionId: string | null;
      undoSeconds: number | null;
    }
  | { ok: false; reason: "bad_request_id" | "not_a_member" };

// A phone that sent and never got the answer (a dropped connection, a gateway timeout) asks this before it
// does anything else, with the key it sent under. It only reads: the key is per device, so one phone cannot
// ask about another's send, and nothing is placed by asking. It answers for the first order and for later rounds.
export async function readSendStatus(input: { cookieToken: string | undefined; clientRequestId: string }): Promise<SendStatusResult> {
  if (input.clientRequestId.length < 8 || input.clientRequestId.length > 64) return { ok: false, reason: "bad_request_id" };
  // a paying group (settling, PR 5) may still ask what happened to its send
  const member = await withTransaction((db) => resolveMember(db, input.cookieToken, { settling: "read" }));
  if (!member) return { ok: false, reason: "not_a_member" };
  const { rows } = await pool.query<{ id: string; status: string; order_id: string | null }>(
    `SELECT id, status, order_id FROM public.order_submissions WHERE actor_device_id = $1 AND client_request_id = $2`,
    [member.device.id, input.clientRequestId],
  );
  const found = rows[0];
  if (!found) return { ok: true, state: "not_received", submissionId: null, undoSeconds: null };
  if (found.status === "accepted") {
    const settings = await settingsOf(pool, member.session.businessId);
    return { ok: true, state: "placed", submissionId: found.id, undoSeconds: settings.undo_seconds };
  }
  if (found.status === "held") return { ok: true, state: "waiting", submissionId: found.id, undoSeconds: null };
  return { ok: true, state: "withdrawn", submissionId: found.id, undoSeconds: null };
}

// ---------------------------------------------------------------------------
// Undo (the customer, plan 8.2)
// ---------------------------------------------------------------------------

export type UndoRoundResult =
  | { ok: true; undone: "cancelled" | "withdrawn"; returnedRows: number }
  | { ok: false; reason: "not_a_member" | "not_found" | "not_allowed" | "not_undoable" | "undo_over" | "too_late" | "nothing_to_undo" | "order_conflict" };

// The sender, or the captain, takes back a whole send. A large order still waiting for the owner is
// withdrawn (no time limit); a placed one within the undo window, while no line has been started.
export async function undoRound(input: { cookieToken: string | undefined; submissionId: string }): Promise<UndoRoundResult> {
  return withTransaction(async (db): Promise<UndoRoundResult> => {
    const member = await resolveMember(db, input.cookieToken);
    if (!member) return { ok: false, reason: "not_a_member" };
    const { businessId } = member.session;
    const found = await db.query<{ id: string; status: string; actor_device_id: string; undo_over: boolean }>(
      `SELECT s.id, s.status, s.actor_device_id,
              (s.decided_at IS NULL
                 OR s.decided_at + make_interval(secs => coalesce(bs.undo_seconds, 10)) <= now()) AS undo_over
         FROM public.order_submissions s
         LEFT JOIN public.business_settings bs ON bs.business_id = s.business_id
        WHERE s.id = $1 AND s.session_id = $2 AND s.source = 'customer' FOR UPDATE OF s`,
      [input.submissionId, member.session.id],
    );
    const submission = found.rows[0];
    if (!submission) return { ok: false, reason: "not_found" };
    if (submission.actor_device_id !== member.device.id && member.device.role !== "captain") return { ok: false, reason: "not_allowed" };

    if (submission.status === "held") {
      // Only a large order is withdrawn here. The first order waits for the owner under its own rules
      // (a decline, or it runs out and the table is a draft again); taking it out from under the owner
      // would leave the session waiting for nothing.
      const kind = await db.query<{ kind: string }>(`SELECT kind FROM public.table_access_requests WHERE submission_id = $1`, [submission.id]);
      if (kind.rows[0]?.kind !== "large_order") return { ok: false, reason: "not_undoable" };
      const withdrawn = await db.query(
        `UPDATE public.table_access_requests SET status = 'cancelled', decided_at = now()
          WHERE submission_id = $1 AND status = 'pending'`,
        [submission.id],
      );
      if (!withdrawn.rowCount) return { ok: false, reason: "nothing_to_undo" }; // answered or run out meanwhile
      await db.query(`UPDATE public.order_submissions SET status = 'cancelled', decided_at = now() WHERE id = $1`, [submission.id]);
      const returned = await returnRowsToList(db, member.session.id, submission.id);
      await audit(db, { businessId, sessionId: member.session.id, deviceId: member.device.id, kind: "large_order_withdrawn" });
      return { ok: true, undone: "withdrawn", returnedRows: returned };
    }

    if (submission.status !== "accepted") return { ok: false, reason: "nothing_to_undo" };
    if (submission.undo_over) return { ok: false, reason: "undo_over" };

    const cancelled = await cancelSubmissionLines(db, {
      businessId,
      submissionId: submission.id,
      reason: "Taken back by the customer",
    });
    if (!cancelled.ok) {
      if ("code" in cancelled && cancelled.code === "too_late") return { ok: false, reason: "too_late" };
      if ("code" in cancelled && cancelled.code === "not_found") return { ok: false, reason: "not_found" };
      return { ok: false, reason: "order_conflict" };
    }
    await db.query(`UPDATE public.order_submissions SET status = 'cancelled' WHERE id = $1`, [submission.id]);
    const returned = await returnRowsToList(db, member.session.id, submission.id);
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [member.session.id]);
    await audit(db, { businessId, sessionId: member.session.id, deviceId: member.device.id, kind: "round_undone" });
    return { ok: true, undone: "cancelled", returnedRows: returned };
  });
}

// ---------------------------------------------------------------------------
// Cancelling one sent line (the customer, plan 8.2)
// ---------------------------------------------------------------------------

export type CancelLineResult =
  | { ok: true }
  | { ok: false; reason: "not_a_member" | "not_found" | "not_allowed" | "too_late" | "order_conflict" };

// While a line is still Sent (not started), the device that added it, or the captain, cancels just that
// line. Its list row does not come back (only the undo of a whole send returns rows), and the bill adjusts.
// Allowed while ordering is paused: taking something back is never new work for the kitchen.
export async function cancelMyLine(input: { cookieToken: string | undefined; lineId: string }): Promise<CancelLineResult> {
  return withTransaction(async (db): Promise<CancelLineResult> => {
    const member = await resolveMember(db, input.cookieToken);
    if (!member) return { ok: false, reason: "not_a_member" };
    const result = await cancelCustomerLine(db, {
      businessId: member.session.businessId,
      sessionId: member.session.id,
      lineId: input.lineId,
      deviceId: member.device.id,
      isCaptain: member.device.role === "captain",
      reason: "Cancelled by the customer",
    });
    if (!result.ok) {
      if ("code" in result && (result.code === "not_found" || result.code === "not_allowed" || result.code === "too_late")) {
        return { ok: false, reason: result.code };
      }
      return { ok: false, reason: "order_conflict" };
    }
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [member.session.id]);
    await audit(db, { businessId: member.session.businessId, sessionId: member.session.id, deviceId: member.device.id, kind: "line_cancelled" });
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------
// The owner's card and answer for a large order
// ---------------------------------------------------------------------------

export type LargeOrderCard = {
  request_id: string;
  kind: "large_order";
  table_id: string;
  table_number: string;
  asked_at: string;
  expires_at: string;
  lines: Array<{ item_name: string; size_name: string; quantity: number; unit_price: number; to_go?: true }>;
  total: number;
};

// Dishes, quantities, the total and how long ago. No names (plan 7.5).
export async function listLargeOrderCards(businessId: string): Promise<LargeOrderCard[]> {
  const requests = await pool.query<{
    request_id: string; table_id: string; table_number: string; asked_at: string; expires_at: string;
    submission_id: string; gst_rate: number; service_charge_rate: number;
  }>(
    // the rates of the group's own bill: that is what the lines are billed at (groupBill, ratesFor). One card per request,
    // never one per unpaid bill at the table. A group from before bills were linked uses the table's one unpaid bill.
    `SELECT r.id AS request_id, r.table_id, coalesce(t.table_number, '?') AS table_number,
            r.created_at AS asked_at, r.expires_at, r.submission_id,
            coalesce(o.gst_rate, bi.gst_rate) AS gst_rate,
            coalesce(o.service_charge_rate, bi.service_charge_rate) AS service_charge_rate
       FROM public.table_access_requests r
       JOIN public.table_sessions s ON s.id = r.session_id AND s.status = 'open'
       JOIN public.business_information bi ON bi.id = r.business_id
       LEFT JOIN LATERAL (
         SELECT b.gst_rate, b.service_charge_rate FROM public.orders b
          WHERE b.business_id = r.business_id AND b.table_id = s.table_id AND b.payment_status = 'pending'
            AND (b.id = s.order_id
                 OR (s.order_id IS NULL
                     AND (SELECT count(*) FROM public.orders c
                           WHERE c.business_id = r.business_id AND c.table_id = s.table_id AND c.payment_status = 'pending') = 1))
       ) o ON true
       LEFT JOIN public.restaurant_tables t ON t.id = r.table_id
      WHERE r.business_id = $1 AND r.kind = 'large_order' AND r.status = 'pending' AND r.expires_at > now()
        AND NOT public.table_session_expired(s)
      ORDER BY r.created_at`,
    [businessId],
  );
  const cards: LargeOrderCard[] = [];
  for (const r of requests.rows) {
    const lines = await pool.query<{ item_name: string; size_name: string; quantity: number; unit_price: number; to_go: boolean }>(
      `SELECT coalesce(mi.name, '?') AS item_name, coalesce(sz.size_name, '?') AS size_name, b.quantity,
              coalesce(sz.price, 0)::float8 AS unit_price, b.to_go
         FROM public.basket_items b
         LEFT JOIN public.menu_items mi ON mi.id = b.menu_item_id
         LEFT JOIN public.menu_item_sizes sz ON sz.id = b.size_id
        WHERE b.consumed_by_submission_id = $1 ORDER BY b.created_at, b.id`,
      [r.submission_id],
    );
    cards.push({
      request_id: r.request_id,
      kind: "large_order",
      table_id: r.table_id,
      table_number: r.table_number,
      asked_at: r.asked_at,
      expires_at: r.expires_at,
      lines: lines.rows.map(({ to_go, ...l }) => ({ ...l, ...(to_go ? { to_go: true as const } : {}) })),
      total: totalWithCharges(subtotalOf(lines.rows), Number(r.gst_rate), Number(r.service_charge_rate)),
    });
  }
  return cards;
}

export type DecideLargeOrderResult =
  | { ok: true; decision: "accept" | "decline"; orderId?: string }
  | {
      ok: false;
      reason:
        | "not_found"
        | "already_answered"
        | "expired"
        | "session_closed"
        | "dishes_unavailable"
        | "price_changed"
        | "order_conflict"
        | "busy";
      newTotal?: number;
      unavailable?: string[];
    };

// First answer wins. Accept is bound to the total on the card in front of the owner; a dish that has
// sold out since, or a price that changed, is named and nothing happens. Decline gives the rows back to
// the list so the table can split the order.
export async function decideLargeOrder(input: {
  requestId: string;
  businessId: string;
  userId: string;
  decision: "accept" | "decline";
  expectedTotal?: number;
  entitlement?: Entitlement;
  /** Who is answering, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<DecideLargeOrderResult> {
  return withTransaction(async (db): Promise<DecideLargeOrderResult> => {
    await assertEntitled(db, input.entitlement);
    const owning = await db.query<{ session_id: string | null }>(
      `SELECT session_id FROM public.table_access_requests WHERE id = $1 AND business_id = $2 AND kind = 'large_order'`,
      [input.requestId, input.businessId],
    );
    const sessionId = owning.rows[0]?.session_id;
    if (!sessionId) return { ok: false, reason: "not_found" };
    // order, then session, for the table the session is at now (never from an id read before the locks)
    const locked = await lockSessionOrderFirst(db, sessionId);
    if (locked === "busy") return { ok: false, reason: "busy" };

    const found = await db.query<{ id: string; table_id: string; submission_id: string | null; status: string; expired: boolean }>(
      `SELECT id, table_id, submission_id, status, (expires_at <= now()) AS expired
         FROM public.table_access_requests WHERE id = $1 AND business_id = $2 FOR UPDATE`,
      [input.requestId, input.businessId],
    );
    const request = found.rows[0];
    if (!request || !request.submission_id) return { ok: false, reason: "not_found" };
    if (request.status === "cancelled") return { ok: false, reason: "session_closed" };
    if (request.status === "expired") return { ok: false, reason: "expired" };
    if (request.status !== "pending") return { ok: false, reason: "already_answered" };
    if (request.expired) return { ok: false, reason: "expired" };
    if (locked === "gone" || locked.status !== "open") return { ok: false, reason: "session_closed" };
    // An unclosed row is not always a live session: one whose time has run out is closed here, like
    // everywhere else it is read, and a stale card never brings it back.
    const alive = await db.query<{ expired: boolean }>(
      `SELECT public.table_session_expired(s) AS expired FROM public.table_sessions s WHERE s.id = $1`,
      [sessionId],
    );
    if (alive.rows[0]?.expired) {
      await closeExpiredSession(db, sessionId);
      return { ok: false, reason: "session_closed" };
    }
    const submissionId = request.submission_id;

    if (input.decision === "decline") {
      const declined = await db.query(
        `UPDATE public.table_access_requests SET status = 'declined', decided_at = now(), decided_by = $2
          WHERE id = $1 AND status = 'pending' AND expires_at > now()`,
        [request.id, input.userId],
      );
      if (!declined.rowCount) return { ok: false, reason: "already_answered" };
      await db.query(
        `UPDATE public.order_submissions SET status = 'rejected', decided_at = now(), decided_by = $2 WHERE id = $1`,
        [submissionId, input.userId],
      );
      await returnRowsToList(db, sessionId, submissionId);
      await audit(db, { businessId: input.businessId, sessionId, userId: input.userId, kind: "large_order_declined" });
      await recordTableEvent(db, input.audit, "session.large-order.decide", { sessionId }, { decision: "declined" });
      return { ok: true, decision: "decline" };
    }

    const held = await db.query<HeldRow>(
      `SELECT id, device_id, menu_item_id, size_id, quantity, note, to_go FROM public.basket_items
        WHERE session_id = $1 AND consumed_by_submission_id = $2 ORDER BY created_at, id`,
      [sessionId, submissionId],
    );
    const { lines, bad } = await linesFor(db, input.businessId, held.rows);
    if (bad.length > 0) return { ok: false, reason: "dishes_unavailable", unavailable: [...new Set(bad.map((b) => b.name))] };
    // The group's own bill (plan next-party 6.1), at the table the group is at now (the request's may be stale after a
    // move): its rates, and where the lines go.
    const own = await db.query<{ order_id: string | null }>(`SELECT order_id FROM public.table_sessions WHERE id = $1`, [sessionId]);
    const tableNow = locked.table_id;
    const bill = await groupBill(db, { id: sessionId, businessId: input.businessId, tableId: tableNow, status: "open", orderId: own.rows[0]?.order_id ?? null });
    if (bill === "unknown") return { ok: false, reason: "order_conflict" };
    const rates = await ratesFor(db, input.businessId, bill);
    const newTotal = totalWithCharges(subtotalOf(lines), rates.gst, rates.service);
    if (input.expectedTotal === undefined || Math.abs(newTotal - input.expectedTotal) > 0.005) {
      return { ok: false, reason: "price_changed", newTotal };
    }

    const placed = await placeAcceptedCustomerLines(db, {
      businessId: input.businessId,
      tableId: tableNow,
      submissionId,
      decidedBy: input.userId,
      lines,
      billId: bill,
    });
    if (!placed.ok) return { ok: false, reason: "order_conflict" };
    await linkGroupBill(db, sessionId, placed.order.id);
    await db.query(
      `UPDATE public.table_access_requests SET status = 'approved', decided_at = now(), decided_by = $2 WHERE id = $1`,
      [request.id, input.userId],
    );
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [sessionId]);
    await audit(db, { businessId: input.businessId, sessionId, userId: input.userId, kind: "large_order_accepted" });
    await recordTableEvent(db, input.audit, "session.large-order.decide", { sessionId }, { decision: "accepted" });
    return { ok: true, decision: "accept", orderId: placed.order.id };
  });
}
