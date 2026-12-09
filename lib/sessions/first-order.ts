// The first order of a table (plan 7.2, staff accept): the captain sends the shared list once, the
// owner is asked, and one Accept opens the table and sends the order to the stations. While it waits,
// the content is frozen (the list is locked), so what the owner decides on cannot change under them.
//
//   send    draft -> awaiting_staff   list rows consumed by a held submission, a first_order request
//   accept  awaiting_staff -> open    the lines become the table's order; the request is approved
//   decline awaiting_staff -> draft   request declined; the list comes back unlocked and the group can send
//                                     it again (no phone is blocked, plan next-party 3.5, D6)
//   expiry  awaiting_staff -> draft   no answer in time: the list unlocks the same way
//   undo_decline                      kept for one release for owner screens of the previous build: it
//                                     always answers "already_answered" (a decline is no longer undone)

import { createHash } from "node:crypto";
import { pool, withTransaction } from "@/lib/db";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordTableEvent } from "@/lib/sessions/staff-audit";
import { placeAcceptedCustomerLines, type NewLine } from "@/lib/orders/service";
import { dishIsOrderable, totalWithCharges, MAX_ROWS_IN_LIST } from "@/lib/sessions/basket";
import { quoteChange, type PriceChange, type ReviewedRow } from "@/lib/sessions/quote";
import type { Rates } from "@/lib/sessions/rates";
import { audit, BILL_DISHES_SQL, customerOrderingOn, groupBill, lockSessionOrderFirst, lockTableOrders, resolveMember, returnFirstOrderToDraft, settleSession } from "@/lib/sessions/service";
import { settleGroup } from "@/lib/sessions/next-group";

export type BadLine = { rowId: string; reason: "unavailable" };

export type SendResult =
  | { ok: true; requestId: string; submissionId: string; expiresAt: string; replayed: boolean }
  | {
      ok: false;
      reason:
        | "not_a_member"
        | "not_available"
        | "not_captain"
        | "already_waiting"
        | "table_open"
        | "nothing_to_send"
        | "too_many_rows"
        | "already_sent"
        | "list_changed"
        | "price_changed"
        | "bad_lines"
        | "key_reused"
        | "request_withdrawn"
        | "bad_request_id";
      badLines?: BadLine[];
      /** "price_changed": each dish whose price is not the one shown, and whether the tax or service rates are not. */
      changes?: PriceChange[];
      ratesChanged?: boolean;
    };

// A row to go adds a marker to its entry, so the hash of a list with nothing to go is what it always was.
export const payloadHash = (
  tableId: string,
  rows: Array<{ menu_item_id: string; size_id: string; quantity: number; note: string | null; to_go?: boolean }>,
) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        tableId,
        rows: rows.map((r) => (r.to_go ? [r.menu_item_id, r.size_id, r.quantity, r.note ?? "", "go"] : [r.menu_item_id, r.size_id, r.quantity, r.note ?? ""])).sort(),
      }),
    )
    .digest("hex");

// The table's one first Send (anyone at the table, D20). Names the exact rows and versions the captain reviewed; takes
// them in one statement and refuses all of it if any row changed or was already taken.
// `rows[].unitPrice` and `rates`: what the guest was shown (audit F06); a send whose prices or rates are different now is
// refused with "price_changed". Left out by a page from before this, they are not checked.
export async function sendFirstOrder(input: {
  cookieToken: string | undefined;
  rows: Array<{ id: string; version: number; unitPrice?: number | null }>;
  clientRequestId: string;
  rates?: Rates | null;
}): Promise<SendResult> {
  if (input.clientRequestId.length < 8 || input.clientRequestId.length > 64) return { ok: false, reason: "bad_request_id" };
  if (input.rows.length === 0) return { ok: false, reason: "nothing_to_send" };
  if (input.rows.length > MAX_ROWS_IN_LIST) return { ok: false, reason: "too_many_rows" };

  return withTransaction(async (db): Promise<SendResult> => {
    const member = await resolveMember(db, input.cookieToken);
    if (!member) return { ok: false, reason: "not_a_member" };

    // A retry after a lost answer returns the first result; the same key with other content is refused.
    const previous = await db.query<{ id: string; status: string; payload_hash: string; request_id: string; expires_at: string }>(
      `SELECT s.id, s.status, s.payload_hash, r.id AS request_id, r.expires_at
         FROM public.order_submissions s
         JOIN public.table_access_requests r ON r.submission_id = s.id
        WHERE s.actor_device_id = $1 AND s.client_request_id = $2`,
      [member.device.id, input.clientRequestId],
    );

    // the kill switches (7.11); a retry of a send that already happened still gets its first answer
    if (!previous.rows[0] && !(await customerOrderingOn(db, member.session.businessId))) return { ok: false, reason: "not_available" };
    // anyone at the table may send the first order (plan next-party 3.9, D20); resolveMember returns only those
    if (member.session.status === "awaiting_staff" && !previous.rows[0]) return { ok: false, reason: "already_waiting" };
    if (member.session.status === "open" && !previous.rows[0]) return { ok: false, reason: "table_open" };

    const named = await db.query<{ id: string; version: number; menu_item_id: string; size_id: string; quantity: number; note: string | null; to_go: boolean; consumed: boolean }>(
      `SELECT id, version, menu_item_id, size_id, quantity, note, to_go, (consumed_by_submission_id IS NOT NULL) AS consumed
         FROM public.basket_items WHERE session_id = $1 AND id = ANY($2::uuid[]) FOR UPDATE`,
      [member.session.id, input.rows.map((r) => r.id)],
    );

    const byId = new Map(named.rows.map((r) => [r.id, r]));

    if (previous.rows[0]) {
      // Same key: it must name the same content, and then the answer is the first one.
      const sameContent =
        input.rows.every((r) => byId.has(r.id)) &&
        payloadHash(member.session.tableId, input.rows.map((r) => byId.get(r.id)!)) === previous.rows[0].payload_hash;
      if (!sameContent) return { ok: false, reason: "key_reused" };
      // Only a live answer is replayed. A withdrawn (expired or declined) order must be sent again with
      // a new key; saying "sent" for it would tell the phone something that is not true.
      if (previous.rows[0].status !== "held" && previous.rows[0].status !== "accepted") {
        return { ok: false, reason: "request_withdrawn" };
      }
      return { ok: true, requestId: previous.rows[0].request_id, submissionId: previous.rows[0].id, expiresAt: previous.rows[0].expires_at, replayed: true };
    }

    if (input.rows.some((r) => !byId.has(r.id))) return { ok: false, reason: "list_changed" };
    if (input.rows.some((r) => byId.get(r.id)!.consumed)) return { ok: false, reason: "already_sent" };
    if (input.rows.some((r) => byId.get(r.id)!.version !== r.version)) return { ok: false, reason: "list_changed" };

    // All lines or none: a dish that has sold out or left the menu is named and nothing is saved.
    const bad: BadLine[] = [];
    for (const r of input.rows) {
      const row = byId.get(r.id)!;
      if (!(await dishIsOrderable(db, member.session.businessId, row.menu_item_id, row.size_id))) {
        bad.push({ rowId: r.id, reason: "unavailable" });
      }
    }
    if (bad.length > 0) return { ok: false, reason: "bad_lines", badLines: bad };

    // Quoted at the rates of the group's own bill (groupBill): a group whose first order is not accepted has none yet, so
    // the restaurant's. Never "the table's unpaid bill", which may be another group's (plan next-party 6.1).
    const bill = await groupBill(db, member.session);
    const moved = await quoteChange(db, {
      businessId: member.session.businessId,
      orderId: bill === "unknown" ? null : bill,
      rows: input.rows.map((r) => byId.get(r.id)!),
      reviewed: input.rows as ReviewedRow[],
      reviewedRates: input.rates,
    });
    if (moved) return { ok: false, reason: "price_changed", ...moved };

    const hash = payloadHash(member.session.tableId, input.rows.map((r) => byId.get(r.id)!));
    const submission = await db.query<{ id: string }>(
      `INSERT INTO public.order_submissions
         (business_id, session_id, actor_device_id, source, status, client_request_id, payload_hash)
       VALUES ($1, $2, $3, 'customer', 'held', $4, $5) RETURNING id`,
      [member.session.businessId, member.session.id, member.device.id, input.clientRequestId, hash],
    );
    const submissionId = submission.rows[0].id;
    await db.query(
      `UPDATE public.basket_items SET consumed_by_submission_id = $2, consumed_at = now()
        WHERE session_id = $1 AND id = ANY($3::uuid[])`,
      [member.session.id, submissionId, input.rows.map((r) => r.id)],
    );
    const request = await db.query<{ id: string; expires_at: string }>(
      `INSERT INTO public.table_access_requests
         (business_id, table_id, session_id, device_id, kind, submission_id, payload_hash, status, expires_at)
       VALUES ($1, $2, $3, $4, 'first_order', $5, $6, 'pending',
               now() + make_interval(mins => coalesce(
                 (SELECT request_expiry_minutes FROM public.business_settings WHERE business_id = $1), 5)))
       RETURNING id, expires_at`,
      [member.session.businessId, member.session.tableId, member.session.id, member.device.id, submissionId, hash],
    );
    await db.query(
      `UPDATE public.table_sessions SET status = 'awaiting_staff', last_activity_at = now() WHERE id = $1`,
      [member.session.id],
    );
    await audit(db, { businessId: member.session.businessId, sessionId: member.session.id, deviceId: member.device.id, kind: "held" });
    return { ok: true, requestId: request.rows[0].id, submissionId, expiresAt: request.rows[0].expires_at, replayed: false };
  });
}

// ---------------------------------------------------------------------------
// The owner's card for a first order: dishes, quantities, the total, how long ago. No names.
// ---------------------------------------------------------------------------

export type FirstOrderCard = {
  request_id: string;
  kind: "first_order";
  table_id: string;
  table_number: string;
  asked_at: string;
  expires_at: string;
  lines: Array<{ item_name: string; size_name: string; quantity: number; unit_price: number; to_go?: true }>;
  total: number;
  /**
   * The unpaid bills already at this table, oldest first (plan next-party 6.1, 6.3). Accept over one needs the owner's
   * choice, and the answer names the bill it is about (`orderId`), so it can never land on another one. A table can hold
   * several since migration 044 (PR 5).
   */
  unpaid_bills: UnpaidBill[];
  /** The oldest unpaid bill's total, or null. Kept for an owner screen of the previous build; read `unpaid_bills`. */
  unpaid_tab_total: number | null;
  /** What Accept costs if added to the oldest bill, or null. Kept like `unpaid_tab_total`. */
  total_if_continued: number | null;
};

export type UnpaidBill = {
  order_id: string;
  /** When its first dish was placed. */
  since: string | null;
  total: number;
  // What Accept costs if the owner adds this order to that bill: the dishes are billed at the BILL's own rates, which
  // can differ from the card's `total` (the restaurant's current rates, what a new bill or a write-off would use).
  total_if_continued: number;
  /**
   * The group that holds this bill by phone, if any (plan next-party 3.3): an ordering group (D25: Accept starts a new
   * bill and that group stops ordering and pays its own) or one already paying. Null for a bill a waiter took (D26: the
   * owner is asked whether it is the same group). The group's captain's name, when it may be shown, is in
   * readOwnerPeople under this session id.
   */
  group: { session_id: string; status: "open" | "settling" } | null;
};

export async function listFirstOrderCards(businessId: string): Promise<FirstOrderCard[]> {
  const requests = await pool.query<{
    request_id: string; table_id: string; table_number: string; asked_at: string; expires_at: string;
    submission_id: string; gst_rate: number; service_charge_rate: number;
    bills: Array<{
      order_id: string; since: string | null; total: number; gst_rate: number; service_charge_rate: number;
      group_session_id: string | null; group_status: "open" | "settling" | null;
    }>;
  }>(
    // Every unpaid bill at the table the group is at now, as one list. Scalar subqueries "the table's bill" would make
    // Postgres fail, and the whole board with it, the moment a table holds two (plan next-party 6.1).
    `SELECT r.id AS request_id, r.table_id, coalesce(t.table_number, '?') AS table_number,
            r.created_at AS asked_at, r.expires_at, r.submission_id,
            (SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'order_id', o.id, 'since', f.since, 'total', o.total,
                      'gst_rate', o.gst_rate, 'service_charge_rate', o.service_charge_rate,
                      'group_session_id', g.id, 'group_status', g.status)
                    ORDER BY f.since NULLS LAST, o.id), '[]'::jsonb)
               FROM public.orders o
               LEFT JOIN LATERAL (SELECT min(i.placed_at) AS since FROM public.order_items i
                                   WHERE i.order_id = o.id AND i.business_id = o.business_id) f ON true
               LEFT JOIN LATERAL (SELECT gs.id, gs.status FROM public.table_sessions gs
                                   WHERE gs.order_id = o.id AND gs.business_id = o.business_id AND gs.status IN ('open','settling')
                                   ORDER BY gs.id LIMIT 1) g ON true
              WHERE o.business_id = r.business_id AND o.table_id = s.table_id AND o.payment_status = 'pending') AS bills,
            bi.gst_rate, bi.service_charge_rate
       FROM public.table_access_requests r
       JOIN public.table_sessions s ON s.id = r.session_id AND s.status = 'awaiting_staff'
       JOIN public.business_information bi ON bi.id = r.business_id
       LEFT JOIN public.restaurant_tables t ON t.id = r.table_id
      WHERE r.business_id = $1 AND r.kind = 'first_order' AND r.status = 'pending' AND r.expires_at > now()
        AND NOT public.table_session_expired(s)
      ORDER BY r.created_at`,
    [businessId],
  );
  const cards: FirstOrderCard[] = [];
  for (const r of requests.rows) {
    const lines = await pool.query<{ item_name: string; size_name: string; quantity: number; unit_price: number; to_go: boolean }>(
      `SELECT coalesce(mi.name, '?') AS item_name, coalesce(sz.size_name, '?') AS size_name, b.quantity,
              coalesce(sz.price, 0) AS unit_price, b.to_go
         FROM public.basket_items b
         LEFT JOIN public.menu_items mi ON mi.id = b.menu_item_id
         LEFT JOIN public.menu_item_sizes sz ON sz.id = b.size_id
        WHERE b.consumed_by_submission_id = $1 ORDER BY b.created_at, b.id`,
      [r.submission_id],
    );
    const subtotal = lines.rows.reduce((sum, l) => sum + Number(l.unit_price) * l.quantity, 0);
    const bills: UnpaidBill[] = (r.bills ?? []).map((b) => ({
      order_id: b.order_id,
      since: b.since,
      total: Number(b.total),
      total_if_continued: totalWithCharges(subtotal, Number(b.gst_rate ?? r.gst_rate), Number(b.service_charge_rate ?? r.service_charge_rate)),
      group: b.group_session_id && b.group_status ? { session_id: b.group_session_id, status: b.group_status } : null,
    }));
    cards.push({
      request_id: r.request_id,
      kind: "first_order",
      table_id: r.table_id,
      table_number: r.table_number,
      asked_at: r.asked_at,
      expires_at: r.expires_at,
      lines: lines.rows.map(({ to_go, ...l }) => ({ ...l, unit_price: Number(l.unit_price), ...(to_go ? { to_go: true as const } : {}) })),
      total: totalWithCharges(subtotal, r.gst_rate, r.service_charge_rate),
      unpaid_bills: bills,
      unpaid_tab_total: bills[0]?.total ?? null,
      total_if_continued: bills[0]?.total_if_continued ?? null,
    });
  }
  return cards;
}

// ---------------------------------------------------------------------------
// The owner's answer
// ---------------------------------------------------------------------------

export type FirstOrderDecision = "accept" | "decline" | "undo_decline";

export type DecideFirstOrderResult =
  | { ok: true; decision: FirstOrderDecision; orderId?: string }
  | {
      ok: false;
      reason: "not_found" | "already_answered" | "expired" | "session_closed" | "withdrawn" | "unpaid_tab" | "table_changed" | "dishes_unavailable" | "order_conflict" | "price_changed" | "busy";
      tabTotal?: number;
      newTotal?: number;
      unavailable?: string[];
    };

export async function decideFirstOrder(
  input: {
    requestId: string;
    businessId: string;
    userId: string;
    entitlement?: Entitlement;
    /** Who is answering, for the audit record written in this transaction. */
    audit: AuditContext;
  } & (
    | {
        decision: "accept";
        // The total the owner saw on the card. Required: Accept refuses if the menu prices have moved
        // since, so the owner never accepts a different total than the one in front of them.
        expectedTotal: number;
        // Accept over an unpaid bill, and the answer NAMES it (plan next-party 6.3):
        //   new                 (PR 5) a new bill for this group; the bills already at the table stay as they are, and
        //                       a group still ordering at the table stops ordering and pays its own (D25, D26);
        //   continue            add this order to that bill (a bill no group holds: D26 "same group");
        //   write_off_then_new  write off that one bill ("new_party") and start this group on a new bill. Kept for an
        //                       owner screen of the previous build; this build's card does not offer it.
        // A kind this build does not know is refused with nothing changed.
        bill?: { kind: string; orderId?: string };
        // The answer of an owner screen from before bills were named: accepted only when the table has exactly one
        // unpaid bill, and then bound to it (6.3 rule 3). Otherwise refused with nothing changed.
        unpaidTab?: "continue" | "write_off";
      }
    | { decision: "decline" | "undo_decline" }
  ),
): Promise<DecideFirstOrderResult> {
  return withTransaction(async (db): Promise<DecideFirstOrderResult> => {
    await assertEntitled(db, input.entitlement);
    // Lock the session before the request, the same order settleSession and closeSession use, so an
    // answer at the exact second of expiry cannot deadlock with the expiry.
    const owning = await db.query<{ session_id: string | null; table_id: string }>(
      `SELECT session_id, table_id FROM public.table_access_requests WHERE id = $1 AND business_id = $2 AND kind = 'first_order'`,
      [input.requestId, input.businessId],
    );
    if (!owning.rows[0]?.session_id) return { ok: false, reason: "not_found" };
    // the table's open order before the session (payment locks them in that order too), for the table
    // the session is at now: the request's own table may be stale after a move
    const locked = await lockSessionOrderFirst(db, owning.rows[0].session_id);
    if (locked === "busy") return { ok: false, reason: "busy" };
    // a session that is already closed still lets the request be read, answered "session_closed" and so on
    if (locked === "gone") await lockTableOrders(db, owning.rows[0].table_id);

    const found = await db.query<{
      id: string; session_id: string | null; device_id: string; table_id: string; submission_id: string | null;
      status: string; expired: boolean;
    }>(
      `SELECT r.id, r.session_id, r.device_id, r.table_id, r.submission_id, r.status, (r.expires_at <= now()) AS expired
         FROM public.table_access_requests r
        WHERE r.id = $1 AND r.business_id = $2 AND r.kind = 'first_order' FOR UPDATE OF r`,
      [input.requestId, input.businessId],
    );
    const request = found.rows[0];
    if (!request || !request.session_id || !request.submission_id) return { ok: false, reason: "not_found" };
    const sessionId = request.session_id;
    const submissionId = request.submission_id;

    // A decline now gives the group its list back at once (below), so there is nothing to take back. An owner
    // screen of the previous build may still send this; it is told the request was already answered.
    if (input.decision === "undo_decline") return { ok: false, reason: "already_answered" };

    // Cancelled while the table is still there: the group withdrew it (its sender was removed, removeMember) in the
    // same moment the owner answered. A closed table's requests are cancelled too, and that is still "session_closed".
    // "withdrawn" covers EVERY first order cancelled on a live table. Today removeMember is the only path that does
    // that; whoever adds another should check these words still fit (Dechen, #169).
    if (request.status === "cancelled") return { ok: false, reason: locked === "gone" ? "session_closed" : "withdrawn" };
    if (request.status === "expired") return { ok: false, reason: "expired" };
    if (request.status !== "pending") return { ok: false, reason: "already_answered" };
    if (request.expired) return { ok: false, reason: "expired" };

    await settleSession(db, sessionId);
    const session = await db.query<{ status: string; expired: boolean }>(
      `SELECT s.status, public.table_session_expired(s) AS expired FROM public.table_sessions s WHERE s.id = $1`,
      [sessionId],
    );
    if (!session.rows[0] || session.rows[0].status !== "awaiting_staff" || session.rows[0].expired) {
      return { ok: false, reason: "session_closed" };
    }

    if (input.decision === "decline") {
      const declined = await db.query(
        `UPDATE public.table_access_requests
            SET status = 'declined', decided_at = now(), decided_by = $2
          WHERE id = $1 AND status = 'pending' AND expires_at > now()`,
        [request.id, input.userId],
      );
      if (!declined.rowCount) return { ok: false, reason: "already_answered" };
      // The group gets its list back and may send it again (plan next-party 3.5): the submission is rejected, its rows
      // return to the list unlocked with their version bumped (an old Send is refused), and the session is a draft
      // again with the same captain and members. No phone is blocked.
      await db.query(`UPDATE public.order_submissions SET status = 'rejected', decided_at = now(), decided_by = $2 WHERE id = $1`, [submissionId, input.userId]);
      await returnFirstOrderToDraft(db, sessionId, submissionId);
      await audit(db, { businessId: input.businessId, sessionId, userId: input.userId, kind: "first_order_declined" });
      await recordTableEvent(db, input.audit, "session.first-order.decide", { sessionId }, { decision: "declined" });
      return { ok: true, decision: "decline" };
    }

    // Accept: the dishes must still be on the menu (a sold-out dish is named and nothing happens).
    const held = await db.query<{ id: string; device_id: string; menu_item_id: string; size_id: string; quantity: number; note: string | null; to_go: boolean }>(
      `SELECT id, device_id, menu_item_id, size_id, quantity, note, to_go FROM public.basket_items
        WHERE session_id = $1 AND consumed_by_submission_id = $2 ORDER BY created_at, id`,
      [sessionId, submissionId],
    );
    const lines: Array<NewLine & { addedByDeviceId: string }> = [];
    const unavailable: string[] = [];
    for (const row of held.rows) {
      const snap = await db.query<{ item_name: string; size_name: string; unit_price: number }>(
        `SELECT mi.name AS item_name, sz.size_name, sz.price AS unit_price
           FROM public.menu_items mi
           JOIN public.menu_categories mc ON mc.id = mi.category_id
           JOIN public.menu_item_sizes sz ON sz.item_id = mi.id
          WHERE mi.id = $1 AND sz.id = $2 AND mc.business_id = $3
            AND coalesce(mi.is_available, true) AND NOT coalesce(mi.is_hidden, false) AND coalesce(mc.is_active, true)`,
        [row.menu_item_id, row.size_id, input.businessId],
      );
      if (!snap.rows[0]) {
        const name = await db.query<{ name: string }>(`SELECT name FROM public.menu_items WHERE id = $1`, [row.menu_item_id]);
        unavailable.push(name.rows[0]?.name ?? "A dish");
        continue;
      }
      lines.push({
        menu_item_id: row.menu_item_id,
        size_id: row.size_id,
        item_name: snap.rows[0].item_name,
        size_name: snap.rows[0].size_name,
        unit_price: Number(snap.rows[0].unit_price),
        quantity: row.quantity,
        note: row.note,
        ...(row.to_go ? { to_go: true } : {}),
        addedByDeviceId: row.device_id,
      });
    }
    if (unavailable.length > 0) return { ok: false, reason: "dishes_unavailable", unavailable };
    if (input.decision !== "accept") return { ok: false, reason: "already_answered" };

    // Which bill (plan next-party 6.3). The unpaid bills at the table the group is at now, locked above
    // (lockSessionOrderFirst). The answer must name one of them; it is never "the table's bill".
    const tableNow = locked === "gone" ? request.table_id : locked.table_id;
    type BillRow = { id: string; total: number; gst_rate: number; service_charge_rate: number };
    const bills = (
      await db.query<BillRow>(
        `SELECT id, total, gst_rate, service_charge_rate FROM public.orders
          WHERE business_id = $1 AND table_id = $2 AND payment_status = 'pending' ORDER BY id`,
        [input.businessId, tableNow],
      )
    ).rows;
    let choice: { kind: "new" } | { kind: "continue" | "write_off_then_new"; bill: BillRow };
    if (input.bill?.kind === "new") {
      choice = { kind: "new" };
    } else if (input.bill !== undefined) {
      const named = bills.find((b) => b.id === input.bill?.orderId);
      const known = input.bill.kind === "continue" || input.bill.kind === "write_off_then_new";
      if (!known || !named) return { ok: false, reason: "table_changed" };
      // a bill a group holds by phone is that group's: this group's order is never added to it
      if (input.bill.kind === "continue") {
        const held = await db.query(
          `SELECT 1 FROM public.table_sessions WHERE order_id = $1 AND business_id = $2 AND status IN ('open','settling') LIMIT 1`,
          [named.id, input.businessId],
        );
        if (held.rowCount) return { ok: false, reason: "table_changed" };
      }
      choice = { kind: input.bill.kind as "continue" | "write_off_then_new", bill: named };
    } else if (input.unpaidTab !== undefined) {
      if (bills.length !== 1) return { ok: false, reason: "table_changed" };
      choice = { kind: input.unpaidTab === "continue" ? "continue" : "write_off_then_new", bill: bills[0] };
    } else if (bills.length > 0) {
      // Accept over an unpaid bill without a choice: the owner is asked (the card shows the choices).
      return { ok: false, reason: "unpaid_tab", tabTotal: Number(bills[0].total) };
    } else {
      choice = { kind: "new" };
    }

    // The rates the lines will be billed at: the open tab's own when the owner continues it (the order bills
    // everything on it at its stored rates), the restaurant's current rates for a fresh order or after a
    // write-off. The order is locked here, so this is what refreshOrder will use.
    type Rates = { gst_rate: number; service_charge_rate: number };
    const restaurantRates = (
      await db.query<Rates>(`SELECT gst_rate, service_charge_rate FROM public.business_information WHERE id = $1`, [input.businessId])
    ).rows[0];
    const tabRates: Rates | undefined = choice.kind === "continue" ? choice.bill : undefined;
    const subtotal = lines.reduce((sum, l) => sum + l.unit_price * l.quantity, 0);
    const totalAt = (rates: Rates | undefined) => totalWithCharges(subtotal, Number(rates?.gst_rate ?? 0), Number(rates?.service_charge_rate ?? 0));
    const newTotal = totalAt(tabRates ?? restaurantRates); // what will be billed
    const close = (a: number, b: number) => Math.abs(a - b) <= 0.005;
    // What the owner confirmed must be what is billed. Continuing a tab accepts the total at the tab's rates
    // (total_if_continued on the card) and, for callers that send the card's main total, the total at the
    // restaurant's rates, but only if that is not LESS than what will be billed: the owner is never asked
    // to approve a smaller number than the one the customer is charged.
    const confirmed =
      close(newTotal, input.expectedTotal) ||
      (tabRates !== undefined && close(totalAt(restaurantRates), input.expectedTotal) && newTotal <= totalAt(restaurantRates) + 0.005);
    if (!confirmed) return { ok: false, reason: "price_changed", newTotal };

    if (choice.kind === "write_off_then_new") {
      await db.query(
        // ONLY the bill the answer named (6.3 rule 2), never every bill at the table. What it held is kept on the bill
        // (migration 039): the amount and the dishes. No reason is asked on this card.
        `UPDATE public.orders o
            SET payment_status = 'written_off', written_off_at = now(), written_off_by = $3,
                write_off_reason = 'new_party', written_off_amount = o.total, write_off_dishes = ${BILL_DISHES_SQL},
                updated_at = now()
          WHERE o.id = $4 AND o.business_id = $1 AND o.table_id = $2 AND o.payment_status = 'pending'`,
        [input.businessId, tableNow, input.userId, choice.bill.id],
      );
    }
    const placed = await placeAcceptedCustomerLines(db, {
      businessId: input.businessId,
      tableId: tableNow,
      submissionId,
      decidedBy: input.userId,
      lines,
      billId: choice.kind === "continue" ? choice.bill.id : null,
    });
    if (!placed.ok) {
      if (placed.code === "bill_gone") return { ok: false, reason: "table_changed" };
      return { ok: false, reason: "order_conflict" };
    }

    await db.query(
      `UPDATE public.table_access_requests SET status = 'approved', decided_at = now(), decided_by = $2 WHERE id = $1`,
      [request.id, input.userId],
    );
    // A group still ORDERING at this table stops ordering and pays its own bill, in this same transaction and before this
    // group opens (one group ordering per table, migration 044). Its bill and its dishes are untouched.
    const earlier = await db.query<{ id: string }>(
      `SELECT id FROM public.table_sessions WHERE table_id = $1 AND business_id = $2 AND status = 'open' AND id <> $3 ORDER BY id FOR UPDATE`,
      [tableNow, input.businessId, sessionId],
    );
    for (const { id } of earlier.rows) await settleGroup(db, id, { userId: input.userId });
    await db.query(
      // order_id: the tab this session sits over, which a later resume is bound to (migration 021)
      `UPDATE public.table_sessions SET status = 'open', first_sent_at = now(), last_activity_at = now(), order_id = $2 WHERE id = $1`,
      [sessionId, placed.order.id],
    );
    await audit(db, { businessId: input.businessId, sessionId, userId: input.userId, kind: "accepted", detail: { appended: placed.appended } });
    await recordTableEvent(db, input.audit, "session.first-order.decide", { sessionId }, { decision: "accepted" });
    return { ok: true, decision: "accept", orderId: placed.order.id };
  });
}
