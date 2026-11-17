// Resuming a table after the idle lock (plan 7.4, 7.5, E81, E86, S27, S33, S41).
//
// An open session that sat idle for 2 hours is closed ("idle"): its names are cleared, its list is gone,
// but its tab stays open until payment. A phone that was a member of it may ask to continue, and that is a
// request the owner answers with one tap:
//
//   request  the former member's browser, within 6 hours of the session's last activity, while the table
//            has no live session and its tab still has something on it (kind 'resume'). The phone gives its
//            name again (the old session's names are gone); the name waits on the request, never shown to
//            staff, and the database clears it as soon as the request is no longer pending (migration 020).
//   accept   the table reopens for THAT phone only: a new open session over the same tab, the phone is its
//            captain under the name it gave. Other former members are not restored: they ask to join like
//            anyone else. Nothing reaches a station and nothing is added to the tab by the resume.
//   decline  nothing changes; the phone may ask again within the table's request limits
//
// There is no silent recovery: until the owner accepts, the old cookie opens nothing. The closure table
// in 7.4 says which closes can be resumed: only 'idle'. After payment, an owner close or reset, a
// removal, a replaced QR and "Nobody at this table?" there is no resume at all.
//
// Locks, in the canonical order (service.ts): the table row (like a first Add), then the table's open
// order, then the sessions.

import { createHash } from "node:crypto";
import { pool, withTransaction } from "@/lib/db";
import {
  audit,
  checkOrderingAvailable,
  cleanName,
  closeIfExpired,
  deviceByToken,
  liveSession,
  lockAndReconcileTableOrders,
  MAX_OPEN_REQUESTS_PER_TABLE,
  MAX_REQUESTS_PER_TABLE,
  TABLE_WINDOW_MINUTES,
  type Db,
} from "@/lib/sessions/service";

export const RESUME_WINDOW_HOURS = 6;

// What the request is bound to: the table and the exact tab it was made for (plan 7.5).
const tabHash = (tableId: string, orderId: string) =>
  createHash("sha256").update(JSON.stringify({ kind: "resume", tableId, orderId })).digest("hex");

// A tab worth resuming has something live on it. A total alone is not enough: a line that was cancelled
// leaves the tab at its stored total until the order is refreshed, and an empty tab is written off by the idle
// close anyway. `o` is the alias of the orders row.
const HAS_LIVE_LINE = (o: string) =>
  `EXISTS (SELECT 1 FROM public.order_items li WHERE li.order_id = ${o}.id AND li.status <> 'cancelled')`;

type OldSession = { id: string; business_id: string; start_mode: string; is_test: boolean; first_sent_at: string | null };

// The closed session this browser was in, if it is one that may still be resumed.
async function resumableSession(db: Db, sessionId: string): Promise<OldSession | null> {
  const { rows } = await db.query<OldSession>(
    `SELECT id, business_id, start_mode, is_test, first_sent_at FROM public.table_sessions
      WHERE id = $1 AND status = 'closed' AND close_reason = 'idle'
        AND last_activity_at > now() - make_interval(hours => $2)`,
    [sessionId, RESUME_WINDOW_HOURS],
  );
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// What the phone shows: "continue this table", or "waiting for the owner"
// ---------------------------------------------------------------------------

export type ResumeOffer =
  | { state: "none" }
  | { state: "can_resume" }
  | { state: "waiting"; requestId: string; expiresAt: string };

export async function readResumeOffer(cookieToken: string | undefined): Promise<ResumeOffer> {
  const device = await deviceByToken(pool, cookieToken);
  if (!device || !device.session_id || device.blocked || (device.role !== "captain" && device.role !== "member")) {
    return { state: "none" };
  }
  const old = await resumableSession(pool, device.session_id);
  if (!old) return { state: "none" };
  const pending = await pool.query<{ id: string; expires_at: string }>(
    `SELECT id, expires_at FROM public.table_access_requests
      WHERE device_id = $1 AND kind = 'resume' AND status = 'pending' AND expires_at > now()`,
    [device.id],
  );
  if (pending.rows[0]) return { state: "waiting", requestId: pending.rows[0].id, expiresAt: pending.rows[0].expires_at };
  const open = await pool.query(
    `SELECT 1 FROM public.table_sessions s
      WHERE s.table_id = $1 AND s.status IN ('draft','awaiting_staff','open') AND NOT public.table_session_expired(s)`,
    [device.table_id],
  );
  if (open.rows.length > 0) return { state: "none" }; // the table is in use: this phone asks to join instead
  const tab = await pool.query(
    `SELECT 1 FROM public.orders o WHERE o.business_id = $1 AND o.table_id = $2 AND o.payment_status = 'pending' AND ${HAS_LIVE_LINE("o")}`,
    [old.business_id, device.table_id],
  );
  return tab.rows.length > 0 ? { state: "can_resume" } : { state: "none" };
}

// ---------------------------------------------------------------------------
// The former member asks
// ---------------------------------------------------------------------------

export type RequestResumeResult =
  | { ok: true; requestId: string; expiresAt: string; replayed: boolean }
  | {
      ok: false;
      reason:
        | "bad_name"
        | "not_eligible"
        | "not_available"
        | "table_unknown"
        | "session_exists"
        | "too_late"
        | "no_tab"
        | "too_many_requests";
    };

export async function requestResume(input: { cookieToken: string | undefined; nickname: string }): Promise<RequestResumeResult> {
  const nickname = cleanName(input.nickname);
  if (!nickname) return { ok: false, reason: "bad_name" };
  return withTransaction(async (db): Promise<RequestResumeResult> => {
    const device = await deviceByToken(db, input.cookieToken);
    if (!device || !device.session_id || device.blocked || (device.role !== "captain" && device.role !== "member")) {
      return { ok: false, reason: "not_eligible" };
    }
    const closed = await db.query<{ business_id: string; close_reason: string | null }>(
      `SELECT business_id, close_reason FROM public.table_sessions WHERE id = $1 AND status = 'closed'`,
      [device.session_id],
    );
    if (!closed.rows[0]) return { ok: false, reason: "not_eligible" }; // still in a live session, or none
    const businessId = closed.rows[0].business_id;
    const available = await checkOrderingAvailable(db, businessId, device.table_id);
    if (!available.ok) return available;

    // like a first Add: serialise with anyone starting a draft here, then order before session
    await db.query(`SELECT 1 FROM public.restaurant_tables WHERE id = $1 FOR UPDATE`, [device.table_id]);
    const live = await closeIfExpired(db, await liveSession(db, device.table_id, true));
    if (live) return { ok: false, reason: "session_exists" };

    if (closed.rows[0].close_reason !== "idle") return { ok: false, reason: "not_eligible" }; // no resume after any other close
    const old = await resumableSession(db, device.session_id);
    if (!old) return { ok: false, reason: "too_late" };

    // the tab, brought up to date with anything the previous app version wrote (locked by liveSession above)
    const { reconciled } = await lockAndReconcileTableOrders(db, device.table_id);
    const tab = await db.query<{ id: string }>(
      `SELECT o.id FROM public.orders o
        WHERE o.business_id = $1 AND o.table_id = $2 AND o.payment_status = 'pending' AND ${HAS_LIVE_LINE("o")}`,
      [businessId, device.table_id],
    );
    if (!reconciled || !tab.rows[0]) return { ok: false, reason: "no_tab" };

    // a request that ran out and was never marked: mark it now, so the name it held is cleared (migration 020)
    await db.query(
      `UPDATE public.table_access_requests SET status = 'expired'
        WHERE device_id = $1 AND kind = 'resume' AND status = 'pending' AND expires_at <= now()`,
      [device.id],
    );
    // one open request per device: asking again returns the one that is waiting
    const waiting = await db.query<{ id: string; expires_at: string }>(
      `SELECT id, expires_at FROM public.table_access_requests
        WHERE device_id = $1 AND kind = 'resume' AND status = 'pending' AND expires_at > now()`,
      [device.id],
    );
    if (waiting.rows[0]) return { ok: true, requestId: waiting.rows[0].id, expiresAt: waiting.rows[0].expires_at, replayed: true };

    const counts = await db.query<{ recent: number; pending: number }>(
      `SELECT count(*) FILTER (WHERE created_at > now() - make_interval(mins => $2))::int AS recent,
              count(*) FILTER (WHERE status = 'pending' AND expires_at > now())::int AS pending
         FROM public.table_access_requests WHERE table_id = $1`,
      [device.table_id, TABLE_WINDOW_MINUTES],
    );
    if (counts.rows[0].recent >= MAX_REQUESTS_PER_TABLE || counts.rows[0].pending >= MAX_OPEN_REQUESTS_PER_TABLE) {
      return { ok: false, reason: "too_many_requests" };
    }

    const request = await db.query<{ id: string; expires_at: string }>(
      `INSERT INTO public.table_access_requests
         (business_id, table_id, session_id, device_id, kind, payload_hash, nickname, status, expires_at)
       VALUES ($1, $2, $3, $4, 'resume', $5, $6, 'pending',
               now() + make_interval(mins => coalesce(
                 (SELECT request_expiry_minutes FROM public.business_settings WHERE business_id = $1), 5)))
       RETURNING id, expires_at`,
      [businessId, device.table_id, old.id, device.id, tabHash(device.table_id, tab.rows[0].id), nickname],
    );
    await audit(db, { businessId, sessionId: old.id, deviceId: device.id, kind: "resume_requested" });
    return { ok: true, requestId: request.rows[0].id, expiresAt: request.rows[0].expires_at, replayed: false };
  });
}

// ---------------------------------------------------------------------------
// The owner's card: "Table 5 is back, tab Nu. 480" and what is on the tab. No names.
// ---------------------------------------------------------------------------

export type ResumeCard = {
  request_id: string;
  kind: "resume";
  table_id: string;
  table_number: string;
  asked_at: string;
  expires_at: string;
  idle_since: string;
  lines: Array<{ item_name: string; size_name: string; quantity: number; unit_price: number }>;
  tab_total: number;
};

export async function listResumeCards(businessId: string): Promise<ResumeCard[]> {
  const requests = await pool.query<{
    request_id: string; table_id: string; table_number: string; asked_at: string; expires_at: string;
    idle_since: string; order_id: string; tab_total: number;
  }>(
    `SELECT r.id AS request_id, r.table_id, coalesce(t.table_number, '?') AS table_number,
            r.created_at AS asked_at, r.expires_at, s.last_activity_at AS idle_since,
            o.id AS order_id, o.total::float8 AS tab_total
       FROM public.table_access_requests r
       JOIN public.table_sessions s ON s.id = r.session_id AND s.status = 'closed' AND s.close_reason = 'idle'
       JOIN public.orders o ON o.business_id = r.business_id AND o.table_id = r.table_id AND o.payment_status = 'pending'
       LEFT JOIN public.restaurant_tables t ON t.id = r.table_id
      WHERE r.business_id = $1 AND r.kind = 'resume' AND r.status = 'pending' AND r.expires_at > now()
        AND ${HAS_LIVE_LINE("o")}
      ORDER BY r.created_at`,
    [businessId],
  );
  const cards: ResumeCard[] = [];
  for (const r of requests.rows) {
    const lines = await pool.query<{ item_name: string; size_name: string; quantity: number; unit_price: number }>(
      `SELECT item_name, size_name, quantity, unit_price::float8 AS unit_price
         FROM public.order_items WHERE order_id = $1 AND status <> 'cancelled' ORDER BY seq`,
      [r.order_id],
    );
    cards.push({
      request_id: r.request_id,
      kind: "resume",
      table_id: r.table_id,
      table_number: r.table_number,
      asked_at: r.asked_at,
      expires_at: r.expires_at,
      idle_since: r.idle_since,
      lines: lines.rows,
      tab_total: Number(r.tab_total),
    });
  }
  return cards;
}

// ---------------------------------------------------------------------------
// The owner's answer
// ---------------------------------------------------------------------------

export type DecideResumeResult =
  | { ok: true; decision: "accept" | "decline"; sessionId?: string }
  | {
      ok: false;
      reason:
        | "not_found"
        | "already_answered"
        | "expired"
        | "too_late"
        | "table_in_use"
        | "no_tab"
        | "tab_changed"
        | "price_changed"
        | "device_gone"
        | "order_conflict";
      newTotal?: number;
    };

// First answer wins. Accept is bound to the request, to the exact tab it was made for and to the tab total on
// the card in front of the owner: if the tab changed since (a staff order was added), the owner is told the
// new total and looks again. The resume adds nothing to the tab.
export async function decideResume(input: {
  requestId: string;
  businessId: string;
  userId: string;
  decision: "accept" | "decline";
  expectedTotal?: number;
}): Promise<DecideResumeResult> {
  return withTransaction(async (db): Promise<DecideResumeResult> => {
    const owning = await db.query<{ table_id: string }>(
      `SELECT table_id FROM public.table_access_requests WHERE id = $1 AND business_id = $2 AND kind = 'resume'`,
      [input.requestId, input.businessId],
    );
    const tableId = owning.rows[0]?.table_id;
    if (!tableId) return { ok: false, reason: "not_found" };

    // the table row, then the tab, then the sessions (the order a first Add and every payment use)
    await db.query(`SELECT 1 FROM public.restaurant_tables WHERE id = $1 AND business_id = $2 FOR UPDATE`, [tableId, input.businessId]);
    const { reconciled } = await lockAndReconcileTableOrders(db, tableId);
    const found = await db.query<{
      id: string; session_id: string | null; device_id: string; status: string; expired: boolean; payload_hash: string;
      nickname: string | null;
    }>(
      `SELECT id, session_id, device_id, status, (expires_at <= now()) AS expired, payload_hash, nickname
         FROM public.table_access_requests WHERE id = $1 AND business_id = $2 FOR UPDATE`,
      [input.requestId, input.businessId],
    );
    const request = found.rows[0];
    if (!request || !request.session_id) return { ok: false, reason: "not_found" };
    if (request.status === "expired") return { ok: false, reason: "expired" };
    if (request.status !== "pending") return { ok: false, reason: "already_answered" };
    if (request.expired) {
      // mark it, so the name it holds is cleared now and not whenever the sweep next runs
      await db.query(`UPDATE public.table_access_requests SET status = 'expired' WHERE id = $1`, [request.id]);
      return { ok: false, reason: "expired" };
    }

    if (input.decision === "decline") {
      const declined = await db.query(
        `UPDATE public.table_access_requests SET status = 'declined', decided_at = now(), decided_by = $2
          WHERE id = $1 AND status = 'pending' AND expires_at > now()`,
        [request.id, input.userId],
      );
      if (!declined.rowCount) return { ok: false, reason: "already_answered" };
      await audit(db, { businessId: input.businessId, sessionId: request.session_id, userId: input.userId, kind: "resume_declined" });
      return { ok: true, decision: "decline" };
    }

    if (!reconciled) return { ok: false, reason: "order_conflict" };
    // a phone's request is valid for 6 hours from the session's last activity, at the answer as well
    const old = await resumableSession(db, request.session_id);
    if (!old) return { ok: false, reason: "too_late" };
    // the table must be free: someone may have started a draft since (an expired live session is closed first)
    if (await closeIfExpired(db, await liveSession(db, tableId, true))) return { ok: false, reason: "table_in_use" };

    const device = await db.query<{ id: string }>(
      `SELECT id FROM public.table_session_devices
        WHERE id = $1 AND session_id = $2 AND role IN ('captain','member')
          AND (blocked_until IS NULL OR blocked_until <= now()) FOR UPDATE`,
      [request.device_id, old.id],
    );
    if (!device.rows[0]) return { ok: false, reason: "device_gone" };

    const tab = await db.query<{ id: string; total: number }>(
      `SELECT o.id, o.total::float8 AS total FROM public.orders o
        WHERE o.business_id = $1 AND o.table_id = $2 AND o.payment_status = 'pending' AND ${HAS_LIVE_LINE("o")}`,
      [input.businessId, tableId],
    );
    if (!tab.rows[0]) return { ok: false, reason: "no_tab" };
    if (tabHash(tableId, tab.rows[0].id) !== request.payload_hash) return { ok: false, reason: "tab_changed" };
    const total = Number(tab.rows[0].total);
    if (input.expectedTotal === undefined || Math.abs(total - input.expectedTotal) > 0.005) {
      return { ok: false, reason: "price_changed", newTotal: total };
    }

    // The phone's own session is new; the tab it sits over is the old one. Opened by the owner's answer.
    const session = await db.query<{ id: string }>(
      `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, is_test, first_sent_at, captain_device_id)
       VALUES ($1, $2, 'open', $3, $4, $5, $6) RETURNING id`,
      [input.businessId, tableId, old.start_mode, old.is_test, old.first_sent_at, request.device_id],
    );
    const sessionId = session.rows[0].id;
    // Only this phone comes back, as the captain, under the name it just gave: the old session's names are
    // gone for good. The name moves to the device now and the request loses it when it is approved below.
    await db.query(
      `UPDATE public.table_session_devices
          SET session_id = $2, role = 'captain', verified_by = 'owner', admitted_by_device = NULL,
              nickname = $3, guest_number = 1, blocked_until = NULL, last_seen_at = now()
        WHERE id = $1`,
      [request.device_id, sessionId, request.nickname],
    );
    await db.query(
      `UPDATE public.table_access_requests SET status = 'approved', decided_at = now(), decided_by = $2 WHERE id = $1`,
      [request.id, input.userId],
    );
    await audit(db, {
      businessId: input.businessId,
      sessionId,
      deviceId: request.device_id,
      userId: input.userId,
      kind: "resumed",
      detail: { from_session: old.id },
    });
    return { ok: true, decision: "accept", sessionId };
  });
}
