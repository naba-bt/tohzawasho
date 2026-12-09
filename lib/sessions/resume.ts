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
// What a session may resume is decided by the SESSION, not by whatever is at the table today:
//   - its own tab: table_sessions.order_id (set when its first order was accepted, carried into a resumed
//     session). A tab that was paid, written off or moved away, and another party's order that now sits at
//     the table, are not it, however the phone's old record looks.
//   - only the table's newest session counts: once a later session that actually ordered exists (a resume of
//     the same tab, or a new party whose first order was sent), earlier ones cannot resume, so a phone that
//     was not restored cannot ride on the next resume. A draft that never sent a first order does not count:
//     a passer-by who starts one and walks away does not end the old party's right (while it is live the
//     table is in use, and the old phone asks again once it has ended).
//   - an owner reset, a replaced or archived QR take it back from every earlier idle-closed session of the
//     table and cancel the pending requests (migration 021).
//
// Locks, in the canonical order (service.ts): the table row (like a first Add), then the table's open
// order, then the sessions.

import { createHash } from "node:crypto";
import { pool, withTransaction } from "@/lib/db";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordTableEvent } from "@/lib/sessions/staff-audit";
import {
  audit,
  checkOrderingAvailable,
  cleanName,
  closeIfExpired,
  deviceByToken,
  liveSession,
  lockBill,
  lockTableOrders,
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

type OldSession = {
  id: string;
  business_id: string;
  table_id: string;
  order_id: string;
  start_mode: string;
  is_test: boolean;
  first_sent_at: string | null;
};

type Resumable =
  | { ok: true; session: OldSession }
  | { ok: false; why: "not_eligible" | "revoked" | "superseded" | "too_late" | "no_tab" };

// The closed session this browser was in, if it may still be resumed: closed as idle, not taken back by a
// reset or a replaced QR, the newest session its table has had, within 6 hours of its last activity, and
// linked to the tab it sat over.
async function resumableSession(db: Db, sessionId: string): Promise<Resumable> {
  const { rows } = await db.query<
    OldSession & { status: string; close_reason: string | null; in_window: boolean; revoked: boolean; superseded: boolean; order_id: string | null }
  >(
    `SELECT s.id, s.business_id, s.table_id, s.order_id, s.start_mode, s.is_test, s.first_sent_at, s.status, s.close_reason,
            (s.last_activity_at > now() - make_interval(hours => $2)) AS in_window,
            (s.resume_revoked_at IS NOT NULL) AS revoked,
            EXISTS (SELECT 1 FROM public.table_sessions n
                     WHERE n.table_id = s.table_id AND n.id <> s.id AND n.first_sent_at IS NOT NULL
                       AND (n.created_at, n.id) > (s.created_at, s.id)) AS superseded
       FROM public.table_sessions s WHERE s.id = $1`,
    [sessionId, RESUME_WINDOW_HOURS],
  );
  const row = rows[0];
  if (!row || row.status !== "closed" || row.close_reason !== "idle") return { ok: false, why: "not_eligible" };
  if (row.revoked) return { ok: false, why: "revoked" };
  if (row.superseded) return { ok: false, why: "superseded" };
  if (!row.in_window) return { ok: false, why: "too_late" };
  if (!row.order_id) return { ok: false, why: "no_tab" };
  return { ok: true, session: { ...row, order_id: row.order_id } };
}

// ---------------------------------------------------------------------------
// What the phone shows: "continue this table", or "waiting for the owner"
// ---------------------------------------------------------------------------

export type ResumeOffer =
  | { state: "none" }
  // tableId: the table the old session sat at. The cookie is browser-wide, so a phone that scans another
  // table's QR gets this offer too; the screen only uses it on its own table's menu.
  | { state: "can_resume"; tableId: string }
  | { state: "waiting"; requestId: string; expiresAt: string; tableId: string };

export async function readResumeOffer(cookieToken: string | undefined): Promise<ResumeOffer> {
  const device = await deviceByToken(pool, cookieToken);
  if (!device || !device.session_id || device.blocked || (device.role !== "captain" && device.role !== "member")) {
    return { state: "none" };
  }
  const resumable = await resumableSession(pool, device.session_id);
  if (!resumable.ok || resumable.session.table_id !== device.table_id) return { state: "none" };
  const old = resumable.session;
  const pending = await pool.query<{ id: string; expires_at: string }>(
    `SELECT id, expires_at FROM public.table_access_requests
      WHERE device_id = $1 AND kind = 'resume' AND status = 'pending' AND expires_at > now()`,
    [device.id],
  );
  if (pending.rows[0]) {
    return { state: "waiting", requestId: pending.rows[0].id, expiresAt: pending.rows[0].expires_at, tableId: old.table_id };
  }
  const open = await pool.query(
    `SELECT 1 FROM public.table_sessions s
      WHERE s.table_id = $1 AND s.status IN ('draft','awaiting_staff','open') AND NOT public.table_session_expired(s)`,
    [device.table_id],
  );
  if (open.rows.length > 0) return { state: "none" }; // the table is in use: this phone asks to join instead
  // the session's own tab, still open, still at this table and with something on it
  const tab = await pool.query(
    `SELECT 1 FROM public.orders o
      WHERE o.id = $1 AND o.business_id = $2 AND o.table_id = $3 AND o.payment_status = 'pending' AND ${HAS_LIVE_LINE("o")}`,
    [old.order_id, old.business_id, old.table_id],
  );
  return tab.rows.length > 0 ? { state: "can_resume", tableId: old.table_id } : { state: "none" };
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
        | "wrong_table"
        | "not_available"
        | "table_unknown"
        | "session_exists"
        | "superseded"
        | "too_late"
        | "no_tab"
        | "too_many_requests";
    };

// tableId: the table whose menu the guest is on. The cookie says which table was closed; when the guest is
// looking at another one, asking to reopen the old table is a mistake the phone must not make for them.
export async function requestResume(input: {
  cookieToken: string | undefined;
  nickname: string;
  /** Which words the name screen showed (lib/sessions/name-notice.ts); null for an older page. */
  nameNotice?: number | null;
  tableId?: string;
}): Promise<RequestResumeResult> {
  const nickname = cleanName(input.nickname);
  if (!nickname) return { ok: false, reason: "bad_name" };
  return withTransaction(async (db): Promise<RequestResumeResult> => {
    const device = await deviceByToken(db, input.cookieToken);
    if (!device || !device.session_id || device.blocked || (device.role !== "captain" && device.role !== "member")) {
      return { ok: false, reason: "not_eligible" };
    }
    if (input.tableId !== undefined && input.tableId !== device.table_id) return { ok: false, reason: "wrong_table" };
    const closed = await db.query<{ business_id: string; close_reason: string | null }>(
      `SELECT business_id, close_reason FROM public.table_sessions WHERE id = $1 AND status = 'closed'`,
      [device.session_id],
    );
    if (!closed.rows[0]) return { ok: false, reason: "not_eligible" }; // still in a live session, or none
    const businessId = closed.rows[0].business_id;
    const available = await checkOrderingAvailable(db, businessId, device.table_id);
    if (!available.ok) return available;

    // like a first Add: serialise with anyone starting a draft here, then order before session
    // FOR NO KEY UPDATE: see startDraft. It excludes other starts and resumes, not an order insert's foreign key.
    await db.query(`SELECT 1 FROM public.restaurant_tables WHERE id = $1 FOR NO KEY UPDATE`, [device.table_id]);
    const live = await closeIfExpired(db, await liveSession(db, device.table_id, true));
    if (live) return { ok: false, reason: "session_exists" };

    // no resume after any close but the idle lock, nor after a reset or a replaced QR, nor once a later
    // session exists, nor late, nor without the tab this session sat over
    const resumable = await resumableSession(db, device.session_id);
    if (!resumable.ok) return { ok: false, reason: resumable.why === "revoked" ? "not_eligible" : resumable.why };
    const old = resumable.session;
    if (old.table_id !== device.table_id) return { ok: false, reason: "not_eligible" };

    // THE session's tab (not whichever order is at the table now), brought up to date with anything the
    // previous app version wrote (locked by liveSession above)
    // only that bill is brought up to date: another group's bill at the table is none of this phone's business
    const { reconciled } = old.order_id ? await lockBill(db, old.order_id, { reconcile: true }) : { reconciled: true };
    const tab = await db.query<{ id: string }>(
      `SELECT o.id FROM public.orders o
        WHERE o.id = $1 AND o.business_id = $2 AND o.table_id = $3 AND o.payment_status = 'pending' AND ${HAS_LIVE_LINE("o")}`,
      [old.order_id, businessId, old.table_id],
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
         (business_id, table_id, session_id, device_id, kind, payload_hash, nickname, name_notice, status, expires_at)
       VALUES ($1, $2, $3, $4, 'resume', $5, $6, $7, 'pending',
               now() + make_interval(mins => coalesce(
                 (SELECT request_expiry_minutes FROM public.business_settings WHERE business_id = $1), 5)))
       RETURNING id, expires_at`,
      [businessId, device.table_id, old.id, device.id, tabHash(device.table_id, tab.rows[0].id), nickname, input.nameNotice ?? null],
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
  lines: Array<{ item_name: string; size_name: string; quantity: number; unit_price: number; to_go?: true }>;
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
                                   AND s.resume_revoked_at IS NULL
       JOIN public.orders o ON o.id = s.order_id AND o.business_id = r.business_id AND o.table_id = r.table_id
                           AND o.payment_status = 'pending'
       LEFT JOIN public.restaurant_tables t ON t.id = r.table_id
      WHERE r.business_id = $1 AND r.kind = 'resume' AND r.status = 'pending' AND r.expires_at > now()
        AND ${HAS_LIVE_LINE("o")}
        AND NOT EXISTS (SELECT 1 FROM public.table_sessions n
                         WHERE n.table_id = s.table_id AND n.id <> s.id AND n.first_sent_at IS NOT NULL
                           AND (n.created_at, n.id) > (s.created_at, s.id))
      ORDER BY r.created_at`,
    [businessId],
  );
  const cards: ResumeCard[] = [];
  for (const r of requests.rows) {
    const lines = await pool.query<{ item_name: string; size_name: string; quantity: number; unit_price: number; to_go: boolean }>(
      `SELECT item_name, size_name, quantity, unit_price::float8 AS unit_price, to_go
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
      lines: lines.rows.map(({ to_go, ...l }) => ({ ...l, ...(to_go ? { to_go: true as const } : {}) })),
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
        | "revoked"
        | "superseded"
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
  entitlement?: Entitlement;
  /** Who is answering, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<DecideResumeResult> {
  return withTransaction(async (db): Promise<DecideResumeResult> => {
    await assertEntitled(db, input.entitlement);
    const owning = await db.query<{ table_id: string }>(
      `SELECT table_id FROM public.table_access_requests WHERE id = $1 AND business_id = $2 AND kind = 'resume'`,
      [input.requestId, input.businessId],
    );
    const tableId = owning.rows[0]?.table_id;
    if (!tableId) return { ok: false, reason: "not_found" };

    // the table row, then the tab, then the sessions (the order a first Add and every payment use)
    // (FOR NO KEY UPDATE: see startDraft. An Accept that writes off a tab and opens a fresh order holds the old
    // order and needs a KEY SHARE on this row; FOR UPDATE here made the two wait for each other.)
    await db.query(`SELECT 1 FROM public.restaurant_tables WHERE id = $1 AND business_id = $2 FOR NO KEY UPDATE`, [tableId, input.businessId]);
    await lockTableOrders(db, tableId);
    const found = await db.query<{
      id: string; session_id: string | null; device_id: string; status: string; expired: boolean; payload_hash: string;
      nickname: string | null; name_notice: number | null;
    }>(
      `SELECT id, session_id, device_id, status, (expires_at <= now()) AS expired, payload_hash, nickname, name_notice
         FROM public.table_access_requests WHERE id = $1 AND business_id = $2 FOR UPDATE`,
      [input.requestId, input.businessId],
    );
    const request = found.rows[0];
    if (!request || !request.session_id) return { ok: false, reason: "not_found" };
    if (request.status === "expired") return { ok: false, reason: "expired" };
    if (request.status === "cancelled") return { ok: false, reason: "superseded" }; // a new party, a reset or a replaced QR ended it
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
      await recordTableEvent(db, input.audit, "session.resume.decide", request.session_id ? { sessionId: request.session_id } : { tableId }, { decision: "declined" });
      return { ok: true, decision: "decline" };
    }

    // a phone's request is valid for 6 hours from the session's last activity, at the answer as well
    const resumable = await resumableSession(db, request.session_id);
    if (!resumable.ok) return { ok: false, reason: resumable.why === "not_eligible" ? "too_late" : resumable.why };
    const old = resumable.session;
    // the old session's own bill (locked above with the table's bills), brought up to date with anything the
    // previous app version wrote; another group's bill at the table is not looked at
    if (old.order_id && !(await lockBill(db, old.order_id, { reconcile: true })).reconciled) return { ok: false, reason: "order_conflict" };
    // A session that ordered would make this one "superseded" above. A draft that has not sent anything yet does
    // not, but it holds the table while it lives: an expired one is closed first, a live one blocks the answer.
    // The table row is locked, so a draft cannot start between this check and the insert below.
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
        WHERE o.id = $3 AND o.business_id = $1 AND o.table_id = $2 AND o.payment_status = 'pending' AND ${HAS_LIVE_LINE("o")}`,
      [input.businessId, tableId, old.order_id],
    );
    if (!tab.rows[0]) return { ok: false, reason: "no_tab" };
    if (tabHash(tableId, tab.rows[0].id) !== request.payload_hash) return { ok: false, reason: "tab_changed" };
    const total = Number(tab.rows[0].total);
    if (input.expectedTotal === undefined || Math.abs(total - input.expectedTotal) > 0.005) {
      return { ok: false, reason: "price_changed", newTotal: total };
    }

    // The phone's own session is new; the tab it sits over is the old one. Opened by the owner's answer.
    const session = await db.query<{ id: string }>(
      `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, is_test, first_sent_at, captain_device_id, order_id, resumed_from)
       VALUES ($1, $2, 'open', $3, $4, $5, $6, $7, $8) RETURNING id`,
      [input.businessId, tableId, old.start_mode, old.is_test, old.first_sent_at, request.device_id, old.order_id, old.id],
    );
    const sessionId = session.rows[0].id;
    // Only this phone comes back, as the captain, under the name it just gave: the old session's names are
    // gone for good. The name moves to the device now and the request loses it when it is approved below.
    await db.query(
      `UPDATE public.table_session_devices
          SET session_id = $2, role = 'captain', verified_by = 'owner', admitted_by_device = NULL,
              nickname = $3, name_notice = $4, guest_number = 1, blocked_until = NULL, last_seen_at = now(),
              admitted_at = now()
        WHERE id = $1`,
      [request.device_id, sessionId, request.nickname, request.name_notice],
    );
    await db.query(
      `UPDATE public.table_access_requests SET status = 'approved', decided_at = now(), decided_by = $2 WHERE id = $1`,
      [request.id, input.userId],
    );
    // accepting one request never authorizes another phone: the others for this table are over, and the
    // earlier session is no longer the newest, so none of them could be accepted anyway
    await db.query(`SELECT public.cancel_table_resume_requests($1)`, [tableId]);
    await audit(db, {
      businessId: input.businessId,
      sessionId,
      deviceId: request.device_id,
      userId: input.userId,
      kind: "resumed",
      detail: { from_session: old.id },
    });
    await recordTableEvent(db, input.audit, "session.resume.decide", { sessionId }, { decision: "accepted" });
    return { ok: true, decision: "accept", sessionId };
  });
}
