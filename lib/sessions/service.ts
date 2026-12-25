// Table sessions (plan 7): a draft or open table, who is in it, and the requests that ask the
// captain or the owner. Part 1 of phase 5a: starting a draft, asking to join, the captain's and the
// owner's answers, removing a member, expiry and closing. Sending the first order, Accept and the
// shared list come in the next parts.
//
// Rules this file holds (they are in the plan, and each is tested against a real database):
//   - A name lives only in table_session_devices.nickname and is cleared when the session closes
//     (a database trigger does it, so no close path can forget). Staff-facing reads never select it.
//   - Expiry is checked where it is read: an expired session is treated as closed, and starting a
//     draft closes an expired one first, so a late scheduler tick changes nothing a person can see.
//   - The first answer wins: a request is decided with one UPDATE ... WHERE status = 'pending'.
//   - The service never returns anything about the people at a table to a browser that is not
//     admitted (it learns only that the table has an order).

import type { PoolClient } from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordTableEvent } from "@/lib/sessions/staff-audit";
import { canSend, type WhoCanSend } from "@/lib/sessions/send-rules";
import { pool, withTransaction } from "@/lib/db";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import { readGuestAccess } from "@/lib/plans/subscription";
import { cancelBillLines, reconcileOrderForChange } from "@/lib/orders/service";
import { hashTableToken, newTableToken } from "@/lib/sessions/token";
import type { TabLines } from "@/lib/utils/write-off";
import { OWNER_SEES_NAMES_FROM } from "@/lib/sessions/name-notice";
import { dishesNotServed, groupAllServed, settleGroup, type DishNotServed } from "@/lib/sessions/next-group";

export type CloseReason =
  | "paid"
  | "owner_closed"
  | "owner_reset"
  | "idle"
  | "empty_timeout"
  | "table_replaced"
  | "unpaid_walkout"
  | "nobody_there"
  | "draft_ended"
  | "declined";

export const MAX_NAME_LENGTH = 20;
// How long after the first order is accepted the owner may still say "nobody is here" (plan 7.5).
export const NOBODY_THERE_MINUTES = 2;
const JOIN_OWNER_AFTER_SECONDS = 60;
// A draft (nothing sent yet) that nobody at the table has added to, changed or answered for this long is probably left
// behind: the phone that scans the table is then asked "are you with them, or new here?" and "new here" reaches the owner
// at once, who may give the table to it. An ask to join does not count as activity (requestJoin), so a left-behind draft
// can still run out by itself.
export const STALE_DRAFT_MINUTES = 5;
const MAX_DRAFTS_PER_TABLE = 5;
// asks to join a table that were not let in, per TABLE_WINDOW_MINUTES (requestJoin); a resume counts every request
export const MAX_REQUESTS_PER_TABLE = 5;
export const MAX_OPEN_REQUESTS_PER_TABLE = 3;
export const TABLE_WINDOW_MINUTES = 10;

export type Db = Pick<PoolClient, "query">;

// STATUSES (plan next-party 6.1). draft, awaiting_staff and open are a group that is ORDERING; "settling" (migration
// 044, PR 5) is a group that has finished ordering and is paying, with its phones and its bill still there. This build
// never creates it, but must handle it (a rollback from PR 5 leaves such rows): every read and lock that means "still
// there" includes it (status <> 'closed'); the questions "is a group ordering here?" (liveSession, the table's start
// screen, resume) leave it out; and nothing a settling group's phone asks to change is done (resolveMember).
export type SessionRow = {
  id: string;
  business_id: string;
  table_id: string;
  status: "draft" | "awaiting_staff" | "open" | "settling" | "closed";
  captain_device_id: string | null;
  order_id: string | null;
  expired: boolean;
};

export type DeviceRow = {
  id: string;
  table_id: string;
  session_id: string | null;
  role: "captain" | "member" | "visitor" | "removed";
  blocked: boolean;
  guest_number: number | null;
  nickname: string | null;
  verified_by: string | null;
  admitted_by_device: string | null;
};

export const cleanName = (raw: string): string | null => {
  const name = raw.trim().replace(/\s+/g, " ");
  return name.length >= 1 && name.length <= MAX_NAME_LENGTH ? name : null;
};

export async function audit(
  db: Db,
  event: { businessId: string; sessionId: string | null; deviceId?: string | null; userId?: string | null; kind: string; detail?: object },
): Promise<void> {
  await db.query(
    `INSERT INTO public.table_session_events (business_id, session_id, device_id, actor_user_id, kind, detail)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [event.businessId, event.sessionId, event.deviceId ?? null, event.userId ?? null, event.kind, JSON.stringify(event.detail ?? {})],
  );
}

// The one function every close goes through. The trigger on table_sessions clears the names, cancels
// the pending requests and deletes the unsent list; this adds the reason and the audit row.
export async function closeSession(
  db: Db,
  sessionId: string,
  reason: CloseReason,
  actor: { userId?: string | null } = {},
): Promise<boolean> {
  const { rows } = await db.query<{ business_id: string }>(
    `UPDATE public.table_sessions
        SET status = 'closed', closed_at = now(), close_reason = $2
      WHERE id = $1 AND status <> 'closed'
      RETURNING business_id`,
    [sessionId, reason],
  );
  if (!rows[0]) return false;
  await audit(db, { businessId: rows[0].business_id, sessionId, userId: actor.userId, kind: "closed", detail: { reason } });
  return true;
}

// What happens to a session that is waiting for the owner when the owner is slow or has said No
// (plan 7.2). Both are decided where the session is read, like expiry, so nothing depends on a timer:
//   - the request was not answered within its expiry (or the sweep already marked it expired): the first order is withdrawn, the list is
//     unlocked with every row back as it was (version bumped, so a stale send is refused) and the
//     session is a draft again, so the group can send it again;
//   - a session the PREVIOUS build declined (it stayed awaiting_staff with a declined request until the
//     owner's undo window passed) still closes as 'declined'. A decline by this build returns the
//     session to a draft at once (first-order.ts), so it never waits here. Remove after one release.
export async function settleSession(db: Db, sessionId: string): Promise<void> {
  const { rows } = await db.query<{
    req_id: string | null;
    req_status: string | null;
    submission_id: string | null;
    req_expired: boolean | null;
    undo_over: boolean | null;
  }>(
    `SELECT r.id AS req_id, r.status AS req_status, r.submission_id,
            (r.expires_at <= now()) AS req_expired,
            (r.decided_at IS NOT NULL
               AND r.decided_at + make_interval(secs => coalesce(bs.undo_seconds, 10)) <= now()) AS undo_over
       FROM public.table_sessions s
       LEFT JOIN LATERAL (
         SELECT * FROM public.table_access_requests
          WHERE session_id = s.id AND kind = 'first_order' ORDER BY created_at DESC LIMIT 1) r ON true
       LEFT JOIN public.business_settings bs ON bs.business_id = s.business_id
      WHERE s.id = $1 AND s.status = 'awaiting_staff'
      FOR UPDATE OF s`,
    [sessionId],
  );
  const row = rows[0];
  if (!row) return;
  if (row.req_status === "declined" && row.undo_over) {
    await closeSession(db, sessionId, "declined");
    return;
  }
  // `expired` already: the housekeeping sweep marks every request past its time, and it can get there before any read
  // does. The request is then finished but the group is still waiting for an owner who has nothing to answer
  // (guests see "the owner is confirming your table", the owner sees no request), so it goes back to a draft too.
  if ((row.req_status === "pending" && row.req_expired) || row.req_status === "expired") {
    if (row.req_status === "pending") {
      await db.query(`UPDATE public.table_access_requests SET status = 'expired' WHERE id = $1`, [row.req_id]);
    }
    await returnFirstOrderToDraft(db, sessionId, row.submission_id);
  }
}

// A submission that did not go ahead gives its rows back to the shared list. The version is bumped, so
// nobody's pending send can mistake them for the rows it reviewed (plan 8.2).
export async function returnRowsToList(db: Db, sessionId: string, submissionId: string): Promise<number> {
  const result = await db.query(
    `UPDATE public.basket_items
        SET consumed_by_submission_id = NULL, consumed_at = NULL, version = version + 1, updated_at = now()
      WHERE session_id = $1 AND consumed_by_submission_id = $2`,
    [sessionId, submissionId],
  );
  return result.rowCount ?? 0;
}

// A large order nobody answered in time (kind 'large_order', plan 7.5): the request expires, the send is
// cancelled and its rows go back to the list ("please ask at the counter"). Like every expiry it is decided
// where the session is read, so nothing depends on a timer. The order and the session are locked first
// (LOCK ORDER above), but only when something is actually due.
export async function settleLargeOrders(db: Db, sessionId: string): Promise<void> {
  const due = await db.query(
    `SELECT 1 FROM public.table_access_requests
      WHERE session_id = $1 AND kind = 'large_order' AND status = 'pending' AND expires_at <= now() LIMIT 1`,
    [sessionId],
  );
  if (!due.rows[0]) return;
  const locked = await lockSessionOrderFirst(db, sessionId);
  if (locked === "gone" || locked === "busy") return;
  const expired = await db.query<{ submission_id: string | null }>(
    `UPDATE public.table_access_requests SET status = 'expired', decided_at = now()
      WHERE session_id = $1 AND kind = 'large_order' AND status = 'pending' AND expires_at <= now()
      RETURNING submission_id`,
    [sessionId],
  );
  for (const { submission_id } of expired.rows) {
    if (!submission_id) continue;
    await returnRowsToList(db, sessionId, submission_id);
    await db.query(
      `UPDATE public.order_submissions SET status = 'cancelled', decided_at = now() WHERE id = $1 AND status = 'held'`,
      [submission_id],
    );
  }
}

// The first order did not go ahead (expired, or taken back): its rows return to the list and the
// session is a draft again. Also used when a Decline is undone into a withdrawn order.
export async function returnFirstOrderToDraft(db: Db, sessionId: string, submissionId: string | null): Promise<void> {
  if (submissionId) {
    await returnRowsToList(db, sessionId, submissionId);
    await db.query(
      `UPDATE public.order_submissions SET status = 'cancelled', decided_at = now() WHERE id = $1 AND status = 'held'`,
      [submissionId],
    );
  }
  await db.query(
    `UPDATE public.table_sessions SET status = 'draft', last_activity_at = now() WHERE id = $1 AND status = 'awaiting_staff'`,
    [sessionId],
  );
}

// The groups ORDERING at a table (draft, awaiting_staff or open; never a settling one, see STATUSES), with whether their
// time has run out. Since migration 044 a table can have two: one STARTING (draft or awaiting_staff) and one ORDERING
// (open), the starting one first. With `lock`, every unpaid bill at the table is locked first: the callers decide for the
// whole table (a new group, a join, a resume, the owner's Reset), so they hold every bill a group there could touch;
// then the sessions, starting group first (the order decideFirstOrder takes them in).
export async function liveSessions(db: Db, tableId: string, lock = false): Promise<SessionRow[]> {
  if (lock) await lockTableOrders(db, tableId); // order before session
  const select = () =>
    db.query<SessionRow>(
      `SELECT s.id, s.business_id, s.table_id, s.status, s.captain_device_id, s.order_id,
              public.table_session_expired(s) AS expired
         FROM public.table_sessions s
        WHERE s.table_id = $1 AND s.status IN ('draft','awaiting_staff','open')
        ORDER BY (s.status = 'open'), s.id
        ${lock ? "FOR UPDATE" : ""}`,
      [tableId],
    );
  const rows = (await select()).rows;
  if (rows[0]?.status === "awaiting_staff") {
    await settleSession(db, rows[0].id);
    return (await select()).rows;
  }
  return rows;
}

// The group a NEWCOMER meets at a table: the one starting if there is one, else the one ordering. (A phone that asks to
// join joins this group; a resume and the owner's table-wide actions are refused or aimed by it.)
export async function liveSession(db: Db, tableId: string, lock = false): Promise<SessionRow | null> {
  return (await liveSessions(db, tableId, lock))[0] ?? null;
}

// LOCK ORDER. Everything that needs both a table's open order and its session takes the ORDER first,
// then the session. Payment (an UPDATE of the order, whose trigger then updates the session) and the
// table-move trigger already work in that order, so any code that locked the session first could
// deadlock with a payment at the same moment. The helpers below are how session code takes the order.
// The business day adds one more lock, always LAST: a payment takes the restaurant's settings row (shared) after its order lock
// (lockOpenDayShared, lib/day/service.ts), and a day's close takes only that row (exclusive). Never take an order lock while holding it.

// Lock the table's open order, if it has one.
export async function lockTableOrders(db: Db, tableId: string): Promise<Array<{ id: string; business_id: string }>> {
  const { rows } = await db.query<{ id: string; business_id: string }>(
    `SELECT id, business_id FROM public.orders WHERE table_id = $1 AND payment_status = 'pending' ORDER BY id FOR UPDATE`,
    [tableId],
  );
  return rows;
}

// Lock the table's open order and bring it up to date with anything the previous app version wrote
// (plan 14.9), so a decision about what is on it is made on the real lines. A tab that cannot be
// reconciled is reported, and nothing may be cleared on it.
export async function lockAndReconcileTableOrders(db: Db, tableId: string): Promise<{ reconciled: boolean }> {
  let reconciled = true;
  for (const order of await lockTableOrders(db, tableId)) {
    if (await reconcileOrderForChange(db, order.business_id, order.id)) reconciled = false;
  }
  return { reconciled };
}

// Lock ONE bill (while it is unpaid), and optionally bring it up to date like the above. A bill that is not unpaid any
// more locks nothing and counts as reconciled: there is nothing on it to decide about.
export async function lockBill(db: Db, orderId: string, options: { reconcile?: boolean } = {}): Promise<{ locked: boolean; reconciled: boolean }> {
  const { rows } = await db.query<{ id: string; business_id: string }>(
    `SELECT id, business_id FROM public.orders WHERE id = $1 AND payment_status = 'pending' FOR UPDATE`,
    [orderId],
  );
  if (!rows[0]) return { locked: false, reconciled: true };
  if (!options.reconcile) return { locked: true, reconciled: true };
  return { locked: true, reconciled: !(await reconcileOrderForChange(db, rows[0].business_id, rows[0].id)) };
}

// The bills a group's work may touch, locked in id order (plan next-party 6.1): a group whose bill is linked
// (table_sessions.order_id) touches THAT bill only. A group with no link yet (a draft, a first order waiting for the
// owner, or an open group from before migration 021) may touch any unpaid bill at its table: its first order may go
// on one, or name one (6.3), and an unlinked open group's bill is the table's one bill (groupBill). So it locks them all.
async function lockGroupBills(db: Db, at: { table_id: string; order_id: string | null }, reconcile: boolean): Promise<void> {
  if (at.order_id) await lockBill(db, at.order_id, { reconcile });
  else if (reconcile) await lockAndReconcileTableOrders(db, at.table_id);
  else await lockTableOrders(db, at.table_id);
}

// Lock a session the canonical way when only its id is known: its bills first (lockGroupBills), then the
// session. The table and the link are read before the locks, and a table move (the order and its session move
// together, see 018) or a new link (linkGroupBill) can change them while we wait, so they are read again under the
// session lock. When either differs, everything this attempt locked is released (a savepoint rollback) BEFORE the
// next attempt waits for the bills: keeping the session lock while waiting for an order would reverse
// the lock order and could deadlock with a payment. A caller that already holds the order and the
// session (the callers that take them through this helper first) cannot see a mismatch, because a
// move needs the order they hold. Callers must therefore come here BEFORE any session lock, and not
// lock orders from a table id they read earlier. "gone" is a session that is closed or missing, "busy" a
// session that kept moving between tables.
export type LockedSession = { business_id: string; table_id: string; status: string; order_id: string | null };

export async function lockSessionOrderFirst(
  db: Db,
  sessionId: string,
  options: { reconcile?: boolean } = {},
): Promise<LockedSession | "gone" | "busy"> {
  for (let attempt = 0; attempt < 3; attempt++) {
    await db.query(`SAVEPOINT lock_session_order`);
    const before = await db.query<{ table_id: string; order_id: string | null }>(
      `SELECT table_id, order_id FROM public.table_sessions WHERE id = $1 AND status <> 'closed'`,
      [sessionId],
    );
    let result: LockedSession | "gone" | null = null;
    if (!before.rows[0]) {
      result = "gone";
    } else {
      const was = before.rows[0];
      await lockGroupBills(db, was, options.reconcile === true);
      const locked = await db.query<LockedSession>(
        `SELECT business_id, table_id, status, order_id FROM public.table_sessions WHERE id = $1 AND status <> 'closed' FOR UPDATE`,
        [sessionId],
      );
      if (!locked.rows[0]) result = "gone";
      else if (locked.rows[0].table_id === was.table_id && locked.rows[0].order_id === was.order_id) result = locked.rows[0];
    }
    if (result) {
      await db.query(`RELEASE SAVEPOINT lock_session_order`);
      return result;
    }
    await db.query(`ROLLBACK TO SAVEPOINT lock_session_order`);
    await db.query(`RELEASE SAVEPOINT lock_session_order`);
  }
  return "busy";
}

// An empty tab (everything on it was cancelled or undone) is closed at Nu. 0 as written off with the
// reason 'empty', so it never blocks the next party and never shows in revenue (plan 7.4). It is only
// called an empty tab after the order has been locked and reconciled: an order the previous app
// version created, or changed after its rows were made, still has dishes in its JSON that no line row
// shows yet, and clearing it would lose the bill.
// ONE bill only (plan next-party 6.1): the bill of the group being closed, or the one the owner named, never "the
// table's" bills, which at a table with two groups would include the other group's.
// Returns how many bills it cleared: 0 when there was none (no bill, or not empty), or the bill could not be brought
// up to date just now.
export async function writeOffEmptyBill(db: Db, businessId: string, orderId: string | null, userId?: string | null): Promise<number> {
  if (!orderId) return 0;
  const { reconciled } = await lockBill(db, orderId, { reconcile: true });
  if (!reconciled) return 0;
  const cleared = await db.query(
    `UPDATE public.orders o
        SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'empty', written_off_amount = 0,
            written_off_by = coalesce($3::uuid, o.written_off_by),
            items = '[]'::jsonb, subtotal = 0, total = 0, updated_at = now()
      WHERE o.id = $2 AND o.business_id = $1 AND o.payment_status = 'pending'
        AND NOT EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = o.id AND i.status <> 'cancelled')
        AND public.order_lines_fingerprint_json(o.items) = public.order_lines_fingerprint_rows(o.id)`,
    [businessId, orderId, userId ?? null],
  );
  return cleared.rowCount ?? 0;
}

// The dishes on ONE bill by where they are, in portions, as the JSON a write-off keeps (orders.write_off_dishes,
// migration 039). `o` is the bill's row in the statement this is put into. Held lines (a large order still waiting
// for the owner) are not on the bill, so they are not counted.
export const BILL_DISHES_SQL = `(SELECT jsonb_build_object(
      'waiting', coalesce(sum(i.quantity) FILTER (WHERE i.status = 'pending'), 0),
      'preparing', coalesce(sum(i.quantity) FILTER (WHERE i.status = 'preparing'), 0),
      'ready', coalesce(sum(i.quantity) FILTER (WHERE i.status = 'ready'), 0),
      'served', coalesce(sum(i.quantity) FILTER (WHERE i.status = 'served'), 0))
    FROM public.order_items i WHERE i.order_id = o.id AND i.business_id = o.business_id)`;

// What ONE open bill holds right now (plan next-party 6.1, the group's bill): its total, and its dishes by where they
// are (in portions). The owner's write-off dialog shows it, and the write-off records it, because the wipe itself
// leaves the order at Nu. 0 with nothing on it. Held lines (a large order still waiting for approval) are not charged
// and not counted. A bill that is no longer unpaid, or none, reads as nothing.
const BILL_AT_STAKE_SQL = `
  SELECT o.id::text AS order_id, o.total::float8 AS total,
         coalesce(sum(i.quantity) FILTER (WHERE i.status = 'pending'), 0)::int AS waiting,
         coalesce(sum(i.quantity) FILTER (WHERE i.status = 'preparing'), 0)::int AS preparing,
         coalesce(sum(i.quantity) FILTER (WHERE i.status = 'ready'), 0)::int AS ready,
         coalesce(sum(i.quantity) FILTER (WHERE i.status = 'served'), 0)::int AS served
    FROM public.orders o
    LEFT JOIN public.order_items i ON i.order_id = o.id AND i.business_id = o.business_id
   WHERE o.id = $2 AND o.business_id = $1 AND o.payment_status = 'pending'
   GROUP BY o.id, o.total`;

// `orderId` is the open bill itself (null when the group has none yet): a write-off is confirmed for THAT bill, so a
// later party's bill with the same total can never be written off by an old confirmation.
export type TabAtStake = { total: number; orderId: string | null } & TabLines;

const NO_BILL: TabAtStake = { total: 0, orderId: null, waiting: 0, preparing: 0, ready: 0, served: 0 };

export async function readBillAtStake(db: Db, businessId: string, orderId: string | null): Promise<TabAtStake> {
  if (!orderId) return NO_BILL;
  const { rows } = await db.query<TabLines & { total: number; order_id: string }>(BILL_AT_STAKE_SQL, [businessId, orderId]);
  const r = rows[0];
  if (!r) return NO_BILL;
  return { total: Number(r.total), orderId: r.order_id, waiting: r.waiting, preparing: r.preparing, ready: r.ready, served: r.served };
}

// Close a session whose time has run out, for the reason the database gives (draft_ended, idle or
// empty_timeout). Whatever the reason, an open session that ran out leaves a tab with nothing live on
// it written off at Nu. 0, so a late sweep that finds both the idle and the empty deadline passed
// clears it just like an early one. Returns whether it closed anything.
export async function closeExpiredSession(db: Db, sessionId: string): Promise<boolean> {
  const info = await db.query<{ status: string }>(
    `SELECT status FROM public.table_sessions WHERE id = $1 AND status <> 'closed'`,
    [sessionId],
  );
  if (!info.rows[0]) return false;
  // order first, then the session (see LOCK ORDER above); only a group that ordered (open, or settling once PR 5
  // adds it) has a bill of its own to bring up to date. The table is the one the session has once the locks are held:
  // a move may have changed it while this waited.
  const ordered = (status: string) => status === "open" || status === "settling";
  const session = await lockSessionOrderFirst(db, sessionId, { reconcile: ordered(info.rows[0].status) });
  if (session === "gone" || session === "busy") return false;
  const { rows } = await db.query<{ reason: CloseReason | null }>(
    `SELECT public.table_session_expiry_reason(s) AS reason FROM public.table_sessions s WHERE s.id = $1 AND s.status <> 'closed'`,
    [sessionId],
  );
  const reason = rows[0]?.reason;
  if (!reason) return false;
  // only THIS group's bill, when nothing live is left on it (plan next-party 8.1, "Sweep")
  if (ordered(session.status)) await writeOffEmptyBill(db, session.business_id, await billOfGroup(db, sessionId, session));
  return closeSession(db, sessionId, reason);
}

// The group's bill as an id, for the write-offs and reads that act on it: groupBill, with "unknown" (an unlinked
// group at a table with several bills) read as none, so nothing is touched that may be someone else's.
export async function billOfGroup(db: Db, sessionId: string, s: { business_id: string; table_id: string; status: string; order_id: string | null }): Promise<string | null> {
  const bill = await groupBill(db, { id: sessionId, businessId: s.business_id, tableId: s.table_id, status: s.status, orderId: s.order_id });
  return bill === "unknown" ? null : bill;
}

// An expired live session is closed (names cleared) before anything else looks at the table.
export async function closeIfExpired(db: Db, session: SessionRow | null): Promise<SessionRow | null> {
  if (!session || !session.expired) return session;
  await closeExpiredSession(db, session.id);
  return null;
}

export async function deviceByToken(db: Db, token: string | undefined): Promise<DeviceRow | null> {
  if (!token) return null;
  const { rows } = await db.query<DeviceRow>(
    `SELECT id, table_id, session_id, role, (blocked_until IS NOT NULL AND blocked_until > now()) AS blocked,
            guest_number, nickname, verified_by, admitted_by_device
       FROM public.table_session_devices WHERE token_hash = $1`,
    [hashTableToken(token)],
  );
  return rows[0] ?? null;
}

export type HeldDevice = DeviceRow & { token_hash: string; live: boolean };

// The devices behind several tokens one phone holds, the one that counts most first: in a session that is still
// live; then at the table (captain or member), then waiting to be let in, then any other visitor; then the newest.
export async function devicesByTokens(db: Db, tokens: Array<string | undefined>): Promise<HeldDevice[]> {
  const hashes = tokens.filter((t): t is string => Boolean(t)).map(hashTableToken);
  if (hashes.length === 0) return [];
  const { rows } = await db.query<HeldDevice>(
    `SELECT d.id, d.table_id, d.session_id, d.role, (d.blocked_until IS NOT NULL AND d.blocked_until > now()) AS blocked,
            d.guest_number, d.nickname, d.verified_by, d.admitted_by_device, d.token_hash,
            coalesce(s.status <> 'closed' AND NOT public.table_session_expired(s), false) AS live
       FROM public.table_session_devices d
       LEFT JOIN public.table_sessions s ON s.id = d.session_id
      WHERE d.token_hash = ANY($1::text[])
      ORDER BY live DESC,
               CASE WHEN d.role IN ('captain','member') THEN 3
                    WHEN d.role = 'visitor' AND EXISTS (SELECT 1 FROM public.table_access_requests r
                                                         WHERE r.device_id = d.id AND r.status = 'pending' AND r.expires_at > now()) THEN 2
                    WHEN d.role = 'visitor' THEN 1
                    ELSE 0 END DESC,
               d.joined_at DESC`,
    [hashes],
  );
  return rows;
}

// The token a new device gets: the oldest one the phone was issued before it asked (see prepareIdentity in http.ts)
// that no device has yet. `held` must cover every issued token and have been read under the table's lock.
const newDeviceToken = (issued: string[], held: HeldDevice[]): string => {
  const used = new Set(held.map((d) => d.token_hash));
  return issued.find((t) => !used.has(hashTableToken(t))) ?? newTableToken();
};

type TableCheck = { ok: true } | { ok: false; reason: "not_available" | "table_unknown" };

// Customer ordering must be on and not paused, in the restaurant's plan (docs/plans/subscription-plans.md, 9.5), and the
// table must be this restaurant's active table.
export async function checkOrderingAvailable(db: Db, businessId: string, tableId: string): Promise<TableCheck> {
  const { rows } = await db.query<{ ok: boolean }>(
    `SELECT true AS ok FROM public.restaurant_tables t WHERE t.id = $1 AND t.business_id = $2 AND t.is_active`,
    [tableId, businessId],
  );
  if (!rows[0]) return { ok: false, reason: "table_unknown" };
  const settings = await db.query<{ on: boolean }>(
    `SELECT (customer_ordering_enabled AND NOT ordering_paused AND table_start_mode = 'staff_accept') AS "on"
       FROM public.business_settings WHERE business_id = $1`,
    [businessId],
  );
  const on = settings.rows[0]?.on === true && (await readGuestAccess(businessId, db)).ordering;
  return on ? { ok: true } : { ok: false, reason: "not_available" };
}

// The kill switches for what customers SEND (plan 7.11): the feature must be on for the restaurant, in its plan, and not
// paused. Open sessions keep running under the mode they started with, so unlike a new table this does not
// look at the start mode. The owner still answers requests and orders for the table while it is paused, and a
// customer can still take back what was already sent (undo, cancel a line): pausing stops new work.
export async function customerOrderingOn(db: Db, businessId: string): Promise<boolean> {
  const { rows } = await db.query<{ on: boolean }>(
    `SELECT (customer_ordering_enabled AND NOT ordering_paused) AS "on" FROM public.business_settings WHERE business_id = $1`,
    [businessId],
  );
  return rows[0]?.on === true && (await readGuestAccess(businessId, db)).ordering;
}

// A browser the captain or owner said No to, or removed, stays out of THAT session only (plan 7.3):
// once the session closes it may ask again. The day-long browser block (blocked_until) is for the
// first order's Decline (7.2), which comes with part 2.
async function removedFromSession(db: Db, device: DeviceRow | null, sessionId: string): Promise<boolean> {
  return device?.role === "removed" && device.session_id === sessionId;
}

// A phone whose ask to join was answered No (or ran out) may ask again at this table.
// Retire the old visitor when the replacement request is created.
async function endedVisitor(db: Db, device: DeviceRow): Promise<DeviceRow | null> {
  if (device.role !== "visitor") return null;
  const { rowCount } = await db.query(
    `SELECT 1 FROM public.table_access_requests WHERE device_id = $1 AND status = 'pending' AND expires_at > now()`,
    [device.id],
  );
  return rowCount ? null : device;
}

// The phone's earlier record is retired, but keeps its name until the table closes (017's trigger deletes every name
// then): the dishes it sent are still shown as that person's, "Sonam (left the table)", never as an anonymous
// "Guest 3" anyone could say they did not order (plan next-party 3.9). This is intended for every retired record, a
// removed member's and also a visitor's whose earlier ask ended without getting in: a deliberate trade-off, since the
// name stays until the table closes instead of going at once. It is only ever shown to the people at the table and
// (when given under the words that say so, name_notice) to the owner.
async function retireVisitor(db: Db, device: DeviceRow | null): Promise<void> {
  if (device) await db.query(`UPDATE public.table_session_devices SET role = 'removed' WHERE id = $1`, [device.id]);
}

export type Member = {
  device: { id: string; role: "captain" | "member"; guestNumber: number };
  session: {
    id: string;
    businessId: string;
    tableId: string;
    /** "settling" only for a caller that asked to read (resolveMember). */
    status: "draft" | "awaiting_staff" | "open" | "settling";
    /** The group's own bill (table_sessions.order_id), set when its first order is accepted; null before that. */
    orderId: string | null;
  };
};

// THE GROUP'S BILL (plan next-party 6.1, PR 3). A group's dishes go on its own bill, table_sessions.order_id, never on
// "the table's unpaid bill": once a table can hold two groups' bills (PR 5), that would be someone else's.
//   - Its own bill, while it is unpaid at this table (a table move takes the bill and its group together).
//   - An ordering group from before migration 021 has no link: then the table's one unpaid bill, but only when there is
//     exactly one. With several, which one is its bill cannot be known, and nothing is placed ("unknown").
//   - A group whose first order is not accepted yet has no bill (null): it is not "the table's" bill either. Which bill
//     its first order goes on is the owner's answer (6.3), so until then it is quoted at the restaurant's rates.
//   - Its bill was paid or written off (that closes the group, so this is rare): null, a new bill.
// Callers that place dishes hold the table's bills locked already (lockSessionOrderFirst), so this reads what they hold.
export type GroupBill = string | null | "unknown";

export async function groupBill(
  db: Db,
  session: { id: string; businessId: string; tableId: string; status: string; orderId: string | null },
): Promise<GroupBill> {
  if (session.orderId) {
    const own = await db.query(
      `SELECT 1 FROM public.orders WHERE id = $1 AND business_id = $2 AND table_id = $3 AND payment_status = 'pending'`,
      [session.orderId, session.businessId, session.tableId],
    );
    return own.rowCount ? session.orderId : null;
  }
  if (session.status !== "open") return null;
  const atTable = await db.query<{ id: string }>(
    `SELECT id FROM public.orders WHERE business_id = $1 AND table_id = $2 AND payment_status = 'pending' ORDER BY id LIMIT 2`,
    [session.businessId, session.tableId],
  );
  if (atTable.rows.length > 1) return "unknown";
  return atTable.rows[0]?.id ?? null;
}

// After dishes were placed on a NEW bill for a group that is already ordering (its earlier bill was gone), the group's
// link follows the bill it is on now, so its next round, its rates and a later resume all find it.
export async function linkGroupBill(db: Db, sessionId: string, orderId: string): Promise<void> {
  await db.query(`UPDATE public.table_sessions SET order_id = $2 WHERE id = $1 AND order_id IS DISTINCT FROM $2`, [sessionId, orderId]);
}

// What every customer endpoint does first (plan 7.8): the cookie must belong to an admitted member of a
// live session that has not run out. An expired session is closed here, names and all.
// A group that is settling (paying, PR 5) is not a member that may change anything: its phones may only read (the
// list, the status of a send), so it is resolved only for a caller that says `{ settling: "read" }` (STATUSES).
export async function resolveMember(db: Db, cookieToken: string | undefined, options: { settling?: "read" } = {}): Promise<Member | null> {
  const device = await deviceByToken(db, cookieToken);
  if (!device || !device.session_id || device.blocked) return null;
  if (device.role !== "captain" && device.role !== "member") return null;
  // The order, then the session, for the table the session is at NOW (the device row's table may be
  // stale: a move can commit after it was read).
  const locked = await lockSessionOrderFirst(db, device.session_id);
  if (locked === "gone" || locked === "busy") return null;
  await settleSession(db, device.session_id);
  await settleLargeOrders(db, device.session_id);
  const { rows } = await db.query<SessionRow>(
    `SELECT s.id, s.business_id, s.table_id, s.status, s.captain_device_id, s.order_id, public.table_session_expired(s) AS expired
       FROM public.table_sessions s WHERE s.id = $1 FOR UPDATE`,
    [device.session_id],
  );
  const session = rows[0];
  if (!session || session.status === "closed") return null;
  if (session.status === "settling" && options.settling !== "read") return null;
  if (session.expired) {
    await closeExpiredSession(db, session.id);
    return null;
  }
  // The role read above may be out of date: this call waited for the session's lock, and in that time the phone may have
  // been taken off the table (removed, or the table given to someone else). Read it again now that nothing can change it,
  // so a phone that was just taken off cannot put one more dish on a list that is no longer its table's.
  const current = await deviceByToken(db, cookieToken);
  if (!current || current.session_id !== device.session_id || current.blocked || (current.role !== "captain" && current.role !== "member")) return null;
  return {
    device: { id: current.id, role: current.role, guestNumber: current.guest_number ?? 0 },
    session: {
      id: session.id,
      businessId: session.business_id,
      tableId: session.table_id,
      status: session.status as Member["session"]["status"],
      orderId: session.order_id,
    },
  };
}

// ---------------------------------------------------------------------------
// Starting a draft (the first Add at a table with no live session)
// ---------------------------------------------------------------------------

// The name the captain gave, or null (no captain yet, or a name that was cleared when the session closed).
async function captainNameOf(db: Db, captainDeviceId: string | null): Promise<string | null> {
  if (!captainDeviceId) return null;
  const { rows } = await db.query<{ nickname: string | null }>(`SELECT nickname FROM public.table_session_devices WHERE id = $1`, [captainDeviceId]);
  return rows[0]?.nickname ?? null;
}

// How many whole minutes this DRAFT has been left alone, when that is at least STALE_DRAFT_MINUTES; null for a fresh
// draft and for any group that is not a draft (a group that has sent its order is not "left behind": it is eating).
async function staleDraftMinutes(db: Db, sessionId: string): Promise<number | null> {
  const { rows } = await db.query<{ idle: number | null }>(
    `SELECT floor(extract(epoch FROM (now() - last_activity_at)) / 60)::int AS idle
       FROM public.table_sessions WHERE id = $1 AND status = 'draft'`,
    [sessionId],
  );
  const idle = rows[0]?.idle;
  return idle !== undefined && idle !== null && idle >= STALE_DRAFT_MINUTES ? idle : null;
}

export type StartDraftResult =
  | { ok: true; token: string; sessionId: string; deviceId: string; guestNumber: 1 }
  | {
      ok: false;
      reason:
        | "not_available"
        | "table_unknown"
        | "bad_name"
        | "blocked"
        | "session_exists"
        | "already_member"
        | "too_many_drafts";
      // with "session_exists": the name the person who started that order gave, so the phone can say
      // "ask to join Pema" (a name is for the people at the table, and a phone that wants to join is about to be one)
      captainName?: string | null;
      // with "session_exists" over a group that is ORDERING (not one starting): has it finished eating (plan next-party
      // 3.2)? The phone then asks "New at Table 1?" and, on Yes, starts again with `newGroup: true`. Nothing else about
      // the group is told (no dishes, no amount).
      allServed?: boolean;
      // with "session_exists" over a DRAFT nobody has touched for STALE_DRAFT_MINUTES or more: for how many minutes. The
      // phone then asks "are you with them, or new here?". Absent for a fresh draft and for any other group.
      staleMinutes?: number;
    };

export async function startDraft(input: {
  businessId: string;
  tableId: string;
  nickname: string;
  /**
   * The phone answered Yes to "New at Table 1?" (the group before it has finished eating): start a group of its own
   * beside it. Honoured only if the server finds the group before it all served at this moment (groupAllServed); else
   * the answer is "session_exists" as for any phone.
   */
  newGroup?: boolean;
  /** Which words the name screen showed (lib/sessions/name-notice.ts); null for an older page. */
  nameNotice?: number | null;
  cookieToken?: string;
  issuedTokens?: string[];
}): Promise<StartDraftResult> {
  const nickname = cleanName(input.nickname);
  if (!nickname) return { ok: false, reason: "bad_name" };

  return withTransaction(async (db) => {
    const available = await checkOrderingAvailable(db, input.businessId, input.tableId);
    if (!available.ok) return available;

    const known = await deviceByToken(db, input.cookieToken);
    if (known?.blocked) return { ok: false, reason: "blocked" } as const;

    // Serialise first Adds on one table: the row lock on the table row makes the second wait, then
    // see the first one's draft.
    // FOR NO KEY UPDATE, not FOR UPDATE: this must exclude another start or resume at this table (and a QR
    // change), but must NOT block an order being created for the table, whose foreign key takes a KEY SHARE
    // on this row. Accept with "write off" holds the old order and then inserts a fresh one; with FOR UPDATE
    // here the two would wait for each other (order lock vs table lock).
    await db.query(`SELECT 1 FROM public.restaurant_tables WHERE id = $1 FOR NO KEY UPDATE`, [input.tableId]);

    // The groups here: one starting (draft or waiting for the owner) and one ordering at most (migration 044). An
    // expired one is closed first.
    const groups: SessionRow[] = [];
    for (const group of await liveSessions(db, input.tableId, true)) {
      const still = await closeIfExpired(db, group);
      if (still) groups.push(still);
    }
    const starting = groups.find((g) => g.status !== "open") ?? null;
    const ordering = groups.find((g) => g.status === "open") ?? null;
    // Read after the lock: an earlier try of this same request, or another tab's, may have been running until now.
    const issued = input.issuedTokens ?? [];
    const held = await devicesByTokens(db, issued);
    if (held.some((d) => d.blocked)) return { ok: false, reason: "blocked" } as const;
    if (starting || ordering) {
      // The phone asking may be the one already at this table (it did not get the answer that said so).
      const seated = [...held, known].some(
        (d) => d && (d.session_id === starting?.id || d.session_id === ordering?.id) && (d.role === "captain" || d.role === "member"),
      );
      if (seated) return { ok: false, reason: "already_member" } as const;
      // A group is starting: a newcomer joins it. Only when nobody is starting and the group ordering has finished
      // eating, and the phone said Yes, does it start a group of its own beside it (plan 3.2, D24).
      if (starting) {
        const staleMinutes = starting.status === "draft" ? await staleDraftMinutes(db, starting.id) : null;
        return {
          ok: false,
          reason: "session_exists",
          captainName: await captainNameOf(db, starting.captain_device_id),
          ...(staleMinutes !== null ? { staleMinutes } : {}),
        } as const;
      }
      const allServed = await groupAllServed(db, ordering!);
      if (!(input.newGroup && allServed)) {
        return { ok: false, reason: "session_exists", captainName: await captainNameOf(db, ordering!.captain_device_id), allServed } as const;
      }
    }

    const recent = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.table_sessions
        WHERE table_id = $1 AND created_at > now() - make_interval(mins => $2)`,
      [input.tableId, TABLE_WINDOW_MINUTES],
    );
    if (recent.rows[0].n >= MAX_DRAFTS_PER_TABLE) return { ok: false, reason: "too_many_drafts" } as const;

    const session = await db.query<{ id: string }>(
      `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode)
       VALUES ($1, $2, 'draft', 'staff_accept') RETURNING id`,
      [input.businessId, input.tableId],
    );
    const sessionId = session.rows[0].id;
    const token = newDeviceToken(issued, held);
    // the captain is let in at once (admitted_at), and keeps the words it gave its name under (name_notice)
    const device = await db.query<{ id: string }>(
      `INSERT INTO public.table_session_devices
         (business_id, table_id, session_id, token_hash, role, nickname, guest_number, verified_by, admitted_at, name_notice)
       VALUES ($1, $2, $3, $4, 'captain', $5, 1, 'draft_start', now(), $6) RETURNING id`,
      [input.businessId, input.tableId, sessionId, hashTableToken(token), nickname, input.nameNotice ?? null],
    );
    await db.query(`UPDATE public.table_sessions SET captain_device_id = $2 WHERE id = $1`, [sessionId, device.rows[0].id]);
    // a new party at the table: a request to resume the old one is over (its name is cleared with it)
    await db.query(`SELECT public.cancel_table_resume_requests($1)`, [input.tableId]);
    await audit(db, { businessId: input.businessId, sessionId, deviceId: device.rows[0].id, kind: "draft_started" });
    return { ok: true, token, sessionId, deviceId: device.rows[0].id, guestNumber: 1 } as const;
  });
}

// What the screen before "Add" may learn about a table: only whether it already has an order. No
// names, no status, nothing about the people (plan 7.3, T24).
export async function tableHasLiveSession(tableId: string): Promise<boolean> {
  const { rows } = await pool.query<{ live: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM public.table_sessions s
        WHERE s.table_id = $1 AND s.status IN ('draft','awaiting_staff','open')
          AND NOT public.table_session_expired(s)) AS live`,
    [tableId],
  );
  return rows[0].live;
}

// ---------------------------------------------------------------------------
// Asking to join, and the answers
// ---------------------------------------------------------------------------

export type RequestJoinResult =
  | { ok: true; token: string; requestId: string; deviceId: string; guestNumber: number; expiresAt: string }
  | {
      ok: false;
      reason:
        | "not_available"
        | "table_unknown"
        | "bad_name"
        | "blocked"
        | "no_session"
        | "already_waiting"
        | "already_member"
        | "too_many_requests";
    };

export async function requestJoin(input: {
  businessId: string;
  tableId: string;
  nickname: string;
  /** Which words the name screen showed (lib/sessions/name-notice.ts); null for an older page. */
  nameNotice?: number | null;
  /**
   * The phone said "I'm new here" (it is not with the person who started the order). Honoured only for a draft that
   * has been left alone for STALE_DRAFT_MINUTES or more, decided here and not by the phone; for any other table it is
   * an ordinary ask. It reaches the owner at once instead of after JOIN_OWNER_AFTER_SECONDS.
   */
  newHere?: boolean;
  cookieToken?: string;
  issuedTokens?: string[];
}): Promise<RequestJoinResult> {
  const nickname = cleanName(input.nickname);
  if (!nickname) return { ok: false, reason: "bad_name" };

  return withTransaction(async (db) => {
    const available = await checkOrderingAvailable(db, input.businessId, input.tableId);
    if (!available.ok) return available;

    const known = await deviceByToken(db, input.cookieToken);
    if (known?.blocked) return { ok: false, reason: "blocked" } as const;

    const session = await closeIfExpired(db, await liveSession(db, input.tableId, true));
    if (!session) return { ok: false, reason: "no_session" } as const;
    // Read after the lock: an earlier try of this same request, or another tab's, may have been running until now.
    // If this phone has a device in this session by now, that is who is asking (the one that counts most).
    const issued = input.issuedTokens ?? [];
    const held = await devicesByTokens(db, [input.cookieToken, ...issued]);
    if (held.some((d) => d.blocked)) return { ok: false, reason: "blocked" } as const;
    const mine = held.find((d) => d.session_id === session.id) ?? known;
    if (await removedFromSession(db, mine, session.id)) return { ok: false, reason: "blocked" } as const;

    // A stale tab may ask to join after another tab has already started or joined this session.
    // Never replace an admitted device's cookie with a visitor token for the same session.
    if (mine?.session_id === session.id && (mine.role === "captain" || mine.role === "member")) {
      return { ok: false, reason: "already_member" } as const;
    }

    // Keep the one-pending-ask limit within this table; membership at other tables is independent.
    const visitor = mine?.session_id === session.id && mine.role === "visitor" ? mine : null;
    const ended = visitor ? await endedVisitor(db, visitor) : null;
    if (visitor && !ended) return { ok: false, reason: "already_waiting" } as const;

    // The spam limit counts only asks to join that were NOT let in (waiting, told No, run out, cancelled): friends the
    // table said yes to, and the first order, never use it up, so a group of any size gets in (plan next-party 3.9,
    // owner 2026-12-02). Someone outside asking again and again is still stopped. At most 3 asks wait at once.
    const counts = await db.query<{ recent: number; pending: number }>(
      `SELECT count(*) FILTER (WHERE status <> 'approved' AND created_at > now() - make_interval(mins => $2))::int AS recent,
              count(*) FILTER (WHERE status = 'pending' AND expires_at > now())::int AS pending
         FROM public.table_access_requests WHERE table_id = $1 AND kind = 'join'`,
      [input.tableId, TABLE_WINDOW_MINUTES],
    );
    if (counts.rows[0].recent >= MAX_REQUESTS_PER_TABLE || counts.rows[0].pending >= MAX_OPEN_REQUESTS_PER_TABLE) {
      return { ok: false, reason: "too_many_requests" } as const;
    }

    // The earlier ask is over: the new one takes its place under a new guest number.
    await retireVisitor(db, ended);

    const number = await db.query<{ n: number }>(
      `SELECT coalesce(max(guest_number), 0) + 1 AS n FROM public.table_session_devices WHERE session_id = $1`,
      [session.id],
    );
    const token = newDeviceToken(issued, held);
    // a visitor is not let in yet (no admitted_at); its name keeps the words it was given under (name_notice)
    const device = await db.query<{ id: string }>(
      `INSERT INTO public.table_session_devices
         (business_id, table_id, session_id, token_hash, role, nickname, guest_number, name_notice)
       VALUES ($1, $2, $3, $4, 'visitor', $5, $6, $7) RETURNING id`,
      [input.businessId, input.tableId, session.id, hashTableToken(token), nickname, number.rows[0].n, input.nameNotice ?? null],
    );
    // The same phone asking again (it was removed, or told No): what it added is still its own, under its new record.
    //   - Its rows on the shared list. Without this they stay with the retired record and nobody can change them. None
    //     of them is held by a waiting send any more: a removal withdraws the phone's waiting first or large order and
    //     returns those rows to the list (removeMember), and a visitor that was told No never had any.
    //   - The dishes it already sent (order_items.added_by_device_id), so they show under this person, not as a second
    //     "Sonam (left the table)", and this phone can still take back one that is not started (cancelCustomerLine
    //     goes by this id). It is the same phone, so this follows the phone and never a name: another guest with the
    //     same name is never mixed up with it (review of #169). Only that column changes; the order's JSON, totals and
    //     stations do not use it. The table's open order is locked above (liveSession), before the session.
    if (ended) {
      await db.query(
        `UPDATE public.basket_items SET device_id = $3, updated_at = now() WHERE session_id = $1 AND device_id = $2`,
        [session.id, ended.id, device.rows[0].id],
      );
      await db.query(
        `UPDATE public.order_items SET added_by_device_id = $3 WHERE business_id = $1 AND added_by_device_id = $2`,
        [input.businessId, ended.id, device.rows[0].id],
      );
      // Which earlier record this one replaces: the owner's card follows it (readOwnerPeople) to say "removed 8:50 pm
      // (was Guest 2)" on the guest who is back, and not to list them under "Left the table" too. By phone, not name.
      await audit(db, {
        businessId: input.businessId,
        sessionId: session.id,
        deviceId: device.rows[0].id,
        kind: "asked_again",
        detail: { previous_device_id: ended.id },
      });
    }
    const newHere = input.newHere === true && session.status === "draft" && (await staleDraftMinutes(db, session.id)) !== null;
    const request = await db.query<{ id: string; expires_at: string }>(
      `INSERT INTO public.table_access_requests
         (business_id, table_id, session_id, device_id, kind, payload_hash, status, expires_at, new_here)
       VALUES ($1, $2, $3::uuid, $4::uuid, 'join', md5($3::text || ':' || $4::text), 'pending',
               now() + make_interval(mins => coalesce(
                 (SELECT request_expiry_minutes FROM public.business_settings WHERE business_id = $1), 5)),
               $5)
       RETURNING id, expires_at`,
      [input.businessId, input.tableId, session.id, device.rows[0].id, newHere],
    );
    // An ask is not the table's own activity: it must not keep a left-behind DRAFT alive (each one used to restart its
    // idle time, so a draft nobody had touched for an hour could outlive its owner). A group that is ordering keeps
    // counting it: someone has just arrived at a table that is in use.
    if (session.status !== "draft") await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [session.id]);
    await audit(db, { businessId: input.businessId, sessionId: session.id, deviceId: device.rows[0].id, kind: "join_requested" });
    return {
      ok: true,
      token,
      requestId: request.rows[0].id,
      deviceId: device.rows[0].id,
      guestNumber: number.rows[0].n,
      expiresAt: request.rows[0].expires_at,
    } as const;
  });
}

// Who is answering: a phone at the table (the captain or any member, plan next-party 3.9), or the owner.
export type Answerer =
  | { kind: "guest"; cookieToken: string }
  // `entitlement`: what the owner screen was let through on; checked again inside the transaction (lib/auth/grants.ts).
  // `audit`: who is answering, for the audit record written in the same transaction (a guest's answer is never recorded).
  | { kind: "owner"; userId: string; businessId: string; entitlement?: Entitlement; audit: AuditContext };

export type DecideResult =
  | { ok: true; decision: "allow" | "decline" | "give_table" | "seat_new"; /** with "seat_new": the new group the phone is captain of */ sessionId?: string }
  | { ok: false; reason: "not_found" | "not_allowed" | "already_answered" | "expired" | "session_closed" | "busy" };

// "Allow", "Decline", and for the owner "Give the table to this phone" and "Seat as a new group" (plan next-party 3.3,
// D27: the group at the table has left to pay while the app still counts it as eating, so the phone that asked starts a
// group of its own, and the earlier group stops ordering and pays its own bill). Anyone already at the table may Allow or
// Decline (plan next-party 3.9, D19): the table, not one person, lets people in, so nobody waits for a captain who
// has left. Giving the table stays the owner's. The first answer wins; an answer to an expired or already answered
// request changes nothing and says so.
export async function decideJoinRequest(input: {
  requestId: string;
  decision: "allow" | "decline" | "give_table" | "seat_new";
  by: Answerer;
}): Promise<DecideResult> {
  return withTransaction(async (db) => {
    if (input.by.kind === "owner") await assertEntitled(db, input.by.entitlement);
    const found = await db.query<{
      id: string;
      business_id: string;
      session_id: string | null;
      table_id: string;
      device_id: string;
      kind: string;
      status: string;
      expired: boolean;
    }>(
      `SELECT id, business_id, session_id, table_id, device_id, kind, status, (expires_at <= now()) AS expired
         FROM public.table_access_requests WHERE id = $1`,
      [input.requestId],
    );
    const request = found.rows[0];
    if (!request || request.kind !== "join" || !request.session_id) return { ok: false, reason: "not_found" } as const;

    // Who is answering, and may they.
    let answeringDevice: DeviceRow | null = null;
    let userId: string | null = null;
    if (input.by.kind === "owner") {
      if (input.by.businessId !== request.business_id) return { ok: false, reason: "not_found" } as const;
      userId = input.by.userId;
    } else {
      if (input.decision === "give_table" || input.decision === "seat_new") return { ok: false, reason: "not_allowed" } as const;
      answeringDevice = await deviceByToken(db, input.by.cookieToken);
      const atTheTable =
        (answeringDevice?.role === "captain" || answeringDevice?.role === "member") &&
        answeringDevice.session_id === request.session_id &&
        !answeringDevice.blocked;
      if (!atTheTable) return { ok: false, reason: "not_allowed" } as const;
    }

    if (request.status === "cancelled") return { ok: false, reason: "session_closed" } as const;
    if (request.status === "expired") return { ok: false, reason: "expired" } as const;
    if (request.status !== "pending") return { ok: false, reason: "already_answered" } as const;

    // order, then session, for the table the session is at now (the request's table may be stale)
    const locked = await lockSessionOrderFirst(db, request.session_id);
    if (locked === "busy") return { ok: false, reason: "busy" } as const;
    if (locked === "gone") return { ok: false, reason: "session_closed" } as const;
    const session = await db.query<SessionRow>(
      `SELECT s.id, s.business_id, s.table_id, s.status, s.captain_device_id, s.order_id, public.table_session_expired(s) AS expired
         FROM public.table_sessions s WHERE s.id = $1 FOR UPDATE`,
      [request.session_id],
    );
    const live = session.rows[0];
    if (!live || live.status === "closed" || live.expired) {
      if (live && live.status !== "closed") await closeIfExpired(db, live);
      return { ok: false, reason: "session_closed" } as const;
    }
    // a group that is paying (settling, PR 5) has finished ordering: nobody new is let in (STATUSES)
    if (live.status === "settling") return { ok: false, reason: "session_closed" } as const;
    // "Seat as a new group" is for a group that is ORDERING (it is the one that is asked to stop), and only when nobody is
    // starting at the table already (one group starting per table): else there is nothing to seat the phone into.
    if (input.decision === "seat_new") {
      if (live.status !== "open") return { ok: false, reason: "not_allowed" } as const;
      const starting = await db.query(
        `SELECT 1 FROM public.table_sessions WHERE table_id = $1 AND status IN ('draft','awaiting_staff') LIMIT 1`,
        [live.table_id],
      );
      if (starting.rowCount) return { ok: false, reason: "not_allowed" } as const;
    }
    // "Give the table" is for a DRAFT only: nothing has been sent, so handing it over costs nobody an order. A group that
    // has sent its order (waiting for the owner, ordering or paying) has people and dishes at stake: Seat as a new
    // group is the owner's answer for that.
    if (input.decision === "give_table" && live.status !== "draft") return { ok: false, reason: "not_allowed" } as const;

    // First answer wins.
    const status = input.decision === "decline" ? "declined" : "approved";
    let seatedIn: string | undefined;
    const decided = await db.query(
      `UPDATE public.table_access_requests
          SET status = $2, decided_at = now(), decided_by = $3, decided_by_device = $4
        WHERE id = $1 AND status = 'pending' AND expires_at > now()`,
      [request.id, status, userId, answeringDevice?.id ?? null],
    );
    if (!decided.rowCount) {
      return { ok: false, reason: request.expired ? "expired" : "already_answered" } as const;
    }

    // A No changes nothing on the phone: it may be a mistake, so it stays a visitor (its name stays, only its
    // own phone reads it back), is told, and may ask again. Only removing someone who was let in keeps them out.
    if (input.decision === "allow") {
      // let in now (the owner's "joined 3:31 pm"); the name and the words it was given under do not change.
      // verified_by 'captain' means "let in by someone at the table" (whoever it was is admitted_by_device).
      await db.query(
        `UPDATE public.table_session_devices
            SET role = 'member', verified_by = $2, admitted_by_device = $3, admitted_at = now()
          WHERE id = $1`,
        [request.device_id, input.by.kind === "owner" ? "owner" : "captain", answeringDevice?.id ?? null],
      );
    } else if (input.decision === "seat_new") {
      // The earlier group stops ordering and pays its own bill (its waiting requests are let go), and the phone that
      // asked becomes the captain of a new group at the same table, in the same transaction. The new group starts as any
      // does: a draft, and its first order goes through the owner's Accept.
      await settleGroup(db, live.id, { userId });
      const created = await db.query<{ id: string }>(
        `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, captain_device_id)
         VALUES ($1, $2, 'draft', 'staff_accept', $3) RETURNING id`,
        [live.business_id, live.table_id, request.device_id],
      );
      seatedIn = created.rows[0].id;
      await db.query(
        `UPDATE public.table_session_devices
            SET session_id = $2, role = 'captain', verified_by = 'owner', admitted_at = now(), guest_number = 1
          WHERE id = $1`,
        [request.device_id, seatedIn],
      );
      // a new party at the table: a request to resume the old one is over
      await db.query(`SELECT public.cancel_table_resume_requests($1)`, [live.table_id]);
      await audit(db, { businessId: request.business_id, sessionId: seatedIn, deviceId: request.device_id, userId, kind: "draft_started", detail: { seated_new_group: true, after: live.id } });
    } else if (input.decision === "give_table") {
      // The owner gives the table to this phone, for a draft whose people have left. It starts again for the phone:
      //   - it becomes the captain;
      //   - everyone who was at the table (the captain and any friends they let in) is out. They are visitors again, not
      //     shut out: nothing was sent, so a mistake costs nothing, and the new captain (or the owner) answers if they come
      //     back and ask. Each is told "the table was given to someone else" (readMemberView, by the detail below);
      //   - the list nobody sent is cleared, so the new captain does not send dishes they never chose and cannot
      //     tell from whom they came. Nothing was sent, so no order, bill or kitchen queue changes.
      // Other phones still waiting to be let in stay waiting: the new captain answers them like anyone's.
      const out = await db.query<{ id: string }>(
        `UPDATE public.table_session_devices
            SET role = 'visitor', admitted_at = NULL
          WHERE session_id = $1 AND role IN ('captain','member') AND id <> $2
          RETURNING id`,
        [live.id, request.device_id],
      );
      for (const { id } of out.rows) {
        await audit(db, { businessId: request.business_id, sessionId: live.id, deviceId: id, userId, kind: "removed", detail: { table_given: true } });
      }
      const cleared = await db.query<{ n: number }>(
        `WITH gone AS (
           DELETE FROM public.basket_items WHERE session_id = $1 AND consumed_by_submission_id IS NULL RETURNING quantity)
         SELECT coalesce(sum(quantity), 0)::int AS n FROM gone`,
        [live.id],
      );
      await db.query(
        `UPDATE public.table_session_devices SET role = 'captain', verified_by = 'owner', admitted_at = now() WHERE id = $1`,
        [request.device_id],
      );
      await db.query(`UPDATE public.table_sessions SET captain_device_id = $2 WHERE id = $1`, [live.id, request.device_id]);
      await audit(db, {
        businessId: request.business_id,
        sessionId: live.id,
        userId,
        kind: "captain_changed",
        detail: { people_out: out.rows.length, dishes_cleared: cleared.rows[0]?.n ?? 0 },
      });
    }
    // Someone at the table answering is the table's own activity, and so is the owner letting someone in or handing the
    // table over. The owner's No on a draft is not: it must not keep a left-behind draft alive.
    if (input.decision !== "seat_new" && !(live.status === "draft" && input.decision === "decline" && input.by.kind === "owner")) {
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [live.id]);
    }
    await audit(db, {
      businessId: request.business_id,
      sessionId: live.id,
      deviceId: request.device_id,
      userId,
      kind: input.decision === "decline" ? "declined" : input.decision === "allow" ? "joined" : input.decision === "seat_new" ? "seated_as_new_group" : "table_given",
    });
    if (input.by.kind === "owner") {
      const words = { allow: "allowed", decline: "declined", give_table: "gave the table in reply to", seat_new: "seated as a new group, in reply to" } as const;
      await recordTableEvent(db, input.by.audit, "session.join.decide", { sessionId: live.id }, { decision: words[input.decision] });
    }
    return { ok: true, decision: input.decision, ...(seatedIn ? { sessionId: seatedIn } : {}) } as const;
  });
}

// ---------------------------------------------------------------------------
// Removing a member (plan 7.3)
// ---------------------------------------------------------------------------

// Who joined first: the earlier join time, then the lower guest number. A phone let in before join times were kept
// (migration 040) has none and counts as the earliest: it was there before anyone let in since.
type JoinPlace = { admitted_at: string | null; guest_number: number };
const joinKey = (p: JoinPlace) => (p.admitted_at ? new Date(p.admitted_at).getTime() : Number.NEGATIVE_INFINITY);
export function joinedBefore(a: JoinPlace | undefined, b: JoinPlace): boolean {
  if (!a) return false;
  const ka = joinKey(a);
  const kb = joinKey(b);
  return ka < kb || (ka === kb && a.guest_number < b.guest_number);
}

export type RemoveResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "not_allowed" | "busy" };

// Who may remove whom (plan next-party 3.9, D21): someone at the table may remove anyone who JOINED AFTER them, so
// the people who were there first can never be pushed out by a newcomer; the owner may remove anyone. A phone still
// waiting to be let in may be removed by anyone at the table (it is a No). The captain is never removed this way
// (the owner gives the table instead). The removed phone is told, and may ask to join this session again.
export async function removeMember(input: {
  sessionId: string;
  guestNumber: number;
  by: Answerer;
}): Promise<RemoveResult> {
  return withTransaction(async (db) => {
    if (input.by.kind === "owner") await assertEntitled(db, input.by.entitlement);
    // Order, then session, then the device: the close trigger that payment fires locks the session
    // and then its devices, so a removal that took the device first could deadlock with a payment.
    const live = await lockSessionOrderFirst(db, input.sessionId);
    if (live === "busy") return { ok: false, reason: "busy" } as const;
    if (live === "gone") return { ok: false, reason: "not_found" } as const;
    // a group that is paying (settling, PR 5) is listed without Remove: it changes nothing any more (STATUSES)
    if (live.status === "settling") return { ok: false, reason: "not_allowed" } as const;
    const target = await db.query<{
      id: string;
      business_id: string;
      role: string;
      admitted_at: string | null;
      guest_number: number;
    }>(
      `SELECT d.id, d.business_id, d.role, d.admitted_at, d.guest_number
         FROM public.table_session_devices d
         JOIN public.table_sessions s ON s.id = d.session_id AND s.status <> 'closed'
        WHERE d.session_id = $1 AND d.guest_number = $2
          AND (d.role = 'member'
               OR (d.role = 'visitor' AND EXISTS (SELECT 1 FROM public.table_access_requests r
                                                   WHERE r.device_id = d.id AND r.status = 'pending' AND r.expires_at > now())))
        FOR UPDATE OF d`,
      [input.sessionId, input.guestNumber],
    );
    const member = target.rows[0];
    if (!member) return { ok: false, reason: "not_found" } as const;

    let userId: string | null = null;
    if (input.by.kind === "owner") {
      if (input.by.businessId !== member.business_id) return { ok: false, reason: "not_found" } as const;
      userId = input.by.userId;
    } else {
      const remover = await deviceByToken(db, input.by.cookieToken);
      const atTheTable =
        (remover?.role === "captain" || remover?.role === "member") && remover.session_id === input.sessionId && !remover.blocked;
      if (!remover || !atTheTable) return { ok: false, reason: "not_allowed" } as const;
      if (member.role === "member") {
        const order = await db.query<{ admitted_at: string | null; guest_number: number }>(
          `SELECT admitted_at, guest_number FROM public.table_session_devices WHERE id = $1`,
          [remover.id],
        );
        if (!joinedBefore(order.rows[0], member)) return { ok: false, reason: "not_allowed" } as const;
      }
    }

    // Out of the table, but not shut out of the session: a removal can be a mistake too, so the phone becomes a
    // visitor again, is told it was removed, and may ask to join again (the captain or owner answers as for anyone).
    // no longer let in: the join time goes too (asked and allowed again, it gets a new one)
    await db.query(`UPDATE public.table_session_devices SET role = 'visitor', admitted_at = NULL WHERE id = $1`, [member.id]);
    // What this phone was still waiting for is over, and a send of its that the owner has not answered yet is
    // withdrawn, so nothing is left held with no card to answer (the owner's cards need a pending request):
    //   - a large order, like one nobody answered in time (settleLargeOrders): the send is cancelled and its dishes go
    //     back to the shared list, where the others can keep or remove them (and they are this phone's again if it rejoins);
    //   - the table's FIRST order, which anyone at the table may send since D20: like one nobody answered in time, the
    //     dishes go back to the list and the table is a draft again (returnFirstOrderToDraft), so the others can send it.
    //     Without this the table stayed "waiting for staff" for good: nobody could send or change the list.
    // The order and the session are locked above (lockSessionOrderFirst), as returning rows needs.
    const withdrawn = await db.query<{ kind: string; submission_id: string | null }>(
      `UPDATE public.table_access_requests SET status = 'cancelled', decided_at = now()
        WHERE device_id = $1 AND status = 'pending'
        RETURNING kind, submission_id`,
      [member.id],
    );
    for (const request of withdrawn.rows) {
      if (!request.submission_id) continue;
      if (request.kind === "first_order") {
        await returnFirstOrderToDraft(db, input.sessionId, request.submission_id);
        continue;
      }
      if (request.kind !== "large_order") continue;
      await returnRowsToList(db, input.sessionId, request.submission_id);
      await db.query(
        `UPDATE public.order_submissions SET status = 'cancelled', decided_at = now() WHERE id = $1 AND status = 'held'`,
        [request.submission_id],
      );
    }
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE id = $1`, [input.sessionId]);
    // A phone that was at the table was "removed"; one that was only waiting to be let in was "turned_away": it never
    // joined, so the owner's "Left the table" (readOwnerPeople) does not list it.
    await audit(db, {
      businessId: member.business_id,
      sessionId: input.sessionId,
      deviceId: member.id,
      userId,
      kind: member.role === "member" ? "removed" : "turned_away",
    });
    // Which table, never which guest: a guest's number and name stay out of the log.
    if (input.by.kind === "owner") await recordTableEvent(db, input.by.audit, "session.guest.remove", { sessionId: input.sessionId });
    return { ok: true } as const;
  });
}

// ---------------------------------------------------------------------------
// What a browser may see
// ---------------------------------------------------------------------------

export type MemberView =
  | { state: "none" }
  | {
      state: "visitor";
      guestNumber: number;
      waiting: boolean;
      // How the last ask ended, so the phone can say so and offer to ask again (its own name, to fill the box).
      // "table_given": the owner gave the table to someone else (its draft was left behind): the list was cleared and
      // this phone may ask again.
      answer: "pending" | "captain_declined" | "owner_declined" | "removed" | "table_given" | "expired";
      // this phone's open ask said "I'm new here" (a draft left alone for a while): the waiting screen says the owner was told
      newHere: boolean;
      nickname: string | null;
      // the person who started the order this phone asked to join, so the screens can name them (the person it
      // would ask next: after the owner gives the table to someone else this is the new captain)
      captainName: string | null;
      // who actually said No to the last ask, by the name they gave (null when it was not a captain's No, or the
      // name is gone): the old No is never put on whoever is captain now
      declinedBy: string | null;
    }
  | {
      state: "member";
      status: "draft" | "awaiting_staff" | "open";
      // The group has stopped ordering and is paying (settling, plan next-party 3.3): the phone reads the bill and the
      // dishes, and a tap on + says to ask the staff. `status` stays "open" for it.
      paying: boolean;
      // this visit (the session's id): the tab records it, and asks later whether it ended (lib/sessions/visit.ts, 3.8)
      visitId: string;
      tableId: string;
      tableNumber: string;
      // canSend: whether this phone may press Send now (see lib/sessions/send-rules.ts); the screen shows the button from it
      you: { guestNumber: number; nickname: string | null; isCaptain: boolean; canSend: boolean };
      // canRemove: this phone may remove that guest (it joined after this phone, and is not the captain)
      members: Array<{ guestNumber: number; nickname: string | null; isCaptain: boolean; canRemove: boolean }>;
      // join requests every phone at the table sees and may answer (plan next-party 3.9; names are for the people at the table)
      // `newHere`: the phone said it is not with the group (a draft left alone for a while), so the table can say so
      joinRequests: Array<{ requestId: string; guestNumber: number; nickname: string | null; askedAt: string; newHere: boolean }>;
      // While the table is a draft again: why its last first order did not go ahead (the owner declined it, or
      // nobody answered in time), so every phone can say so until the next Send. Null otherwise.
      lastFirstOrder: "declined" | "expired" | null;
    }
  // Staff moved this phone's party to another table while it was looking at this one: where it is now, and that
  // table's own QR token so the page can open it. Only ever said to a phone that really is part of the party.
  | { state: "moved"; tableNumber: string; tableToken: string };

// Where a phone's party has gone when staff moved its order, seen from the table whose page the phone has open.
// The cookie is named for the table the phone joined, and a move changes the table of the party's phones in the
// database, so the phone's cookie no longer matches the table it holds. This answers only for a phone that is an
// admitted-or-waiting part of a live session, at another table of the SAME restaurant; a closed or expired
// table, a removed or blocked phone, or anyone else gets nothing.
export async function readMovedTable(
  cookieToken: string | undefined,
  scopeTableId: string,
): Promise<{ tableId: string; tableNumber: string; tableToken: string } | null> {
  const device = await deviceByToken(pool, cookieToken);
  if (!device || !device.session_id || device.blocked || device.role === "removed" || device.table_id === scopeTableId) return null;
  const { rows } = await pool.query<{ status: SessionRow["status"]; table_id: string; table_number: string; public_token: string; expired: boolean }>(
    `SELECT s.status, s.table_id, t.table_number, t.public_token, public.table_session_expired(s) AS expired
       FROM public.table_sessions s
       JOIN public.restaurant_tables t ON t.id = s.table_id AND t.is_active AND t.archived_at IS NULL
       JOIN public.restaurant_tables here ON here.id = $2 AND here.business_id = t.business_id
      WHERE s.id = $1`,
    [device.session_id, scopeTableId],
  );
  const row = rows[0];
  if (!row || row.status === "closed" || row.expired || row.table_id === scopeTableId) return null;
  return { tableId: row.table_id, tableNumber: row.table_number, tableToken: row.public_token };
}

// The reading side of the customer endpoints (plan 7.8): look the cookie up, treat a removed or
// blocked browser, a closed session and an expired one as nothing.
export async function readMemberView(cookieToken: string | undefined): Promise<MemberView> {
  const device = await deviceByToken(pool, cookieToken);
  if (!device || !device.session_id || device.blocked || device.role === "removed") return { state: "none" };
  const sessionIdOfDevice = device.session_id;
  await withTransaction(async (db) => {
    await settleLargeOrders(db, sessionIdOfDevice); // takes the order, then the session, only when one is due
    await settleSession(db, sessionIdOfDevice);
  });

  const { rows } = await pool.query<{
    status: SessionRow["status"];
    table_id: string;
    table_number: string;
    captain_device_id: string | null;
    expired: boolean;
  }>(
    `SELECT s.status, s.table_id, s.captain_device_id, coalesce(t.table_number, '?') AS table_number, public.table_session_expired(s) AS expired
       FROM public.table_sessions s LEFT JOIN public.restaurant_tables t ON t.id = s.table_id
      WHERE s.id = $1`,
    [device.session_id],
  );
  const session = rows[0];
  if (!session || session.status === "closed" || session.expired) return { state: "none" };

  if (device.role === "visitor") {
    const last = await pool.query<{ status: string; decided_by_device: string | null; open: boolean; decider_name: string | null; new_here: boolean }>(
      `SELECT r.status, r.decided_by_device, (r.status = 'pending' AND r.expires_at > now()) AS open, r.new_here,
              (SELECT d.nickname FROM public.table_session_devices d WHERE d.id = r.decided_by_device) AS decider_name
         FROM public.table_access_requests r
        WHERE r.device_id = $1 AND r.kind = 'join' ORDER BY r.created_at DESC LIMIT 1`,
      [device.id],
    );
    const ask = last.rows[0];
    // Taken out when the owner gave the table to someone else (the audit row says so): told so, and nothing else.
    const given = !ask?.open
      ? await pool.query(
          `SELECT 1 FROM public.table_session_events
            WHERE device_id = $1 AND kind = 'removed' AND (detail->>'table_given') = 'true' LIMIT 1`,
          [device.id],
        )
      : null;
    // A visitor whose last ask was approved (or cancelled, for one waiting when it was removed) was taken out of the table.
    const answer = ask?.open
      ? "pending"
      : given?.rowCount
        ? "table_given"
        : ask?.status === "declined"
          ? ask.decided_by_device
            ? "captain_declined"
            : "owner_declined"
          : ask?.status === "approved" || ask?.status === "cancelled"
            ? "removed"
            : "expired";
    return {
      state: "visitor",
      guestNumber: device.guest_number ?? 0,
      waiting: answer === "pending",
      answer,
      newHere: ask?.open === true && ask.new_here,
      nickname: device.nickname,
      captainName: await captainNameOf(pool, session.captain_device_id),
      declinedBy: answer === "captain_declined" ? (ask?.decider_name ?? null) : null,
    };
  }

  const members = await pool.query<{ guest_number: number; nickname: string | null; role: string; admitted_at: string | null }>(
    `SELECT guest_number, nickname, role, admitted_at FROM public.table_session_devices
      WHERE session_id = $1 AND role IN ('captain','member') ORDER BY guest_number`,
    [device.session_id],
  );
  const isCaptain = device.role === "captain";
  const me = members.rows.find((m) => m.guest_number === device.guest_number);
  const chosen = await pool.query<{ who_can_send: WhoCanSend }>(
    `SELECT bs.who_can_send FROM public.table_sessions s
       JOIN public.business_settings bs ON bs.business_id = s.business_id WHERE s.id = $1`,
    [device.session_id],
  );
  const sendsNow = canSend({ status: session.status, isCaptain, whoCanSend: chosen.rows[0]?.who_can_send ?? "anyone" });
  const joinRequests = device.role === "captain" || device.role === "member"
    ? await pool.query<{ id: string; guest_number: number; nickname: string | null; created_at: string; new_here: boolean }>(
        `SELECT r.id, d.guest_number, d.nickname, r.created_at, r.new_here
           FROM public.table_access_requests r
           JOIN public.table_session_devices d ON d.id = r.device_id
          WHERE r.session_id = $1 AND r.kind = 'join' AND r.status = 'pending' AND r.expires_at > now()
          ORDER BY r.created_at`,
        [device.session_id],
      )
    : { rows: [] };
  // The newest first order of a draft: a draft whose last one was declined or ran out says so (plan next-party 3.5).
  const lastFirst =
    session.status === "draft"
      ? await pool.query<{ status: string }>(
          `SELECT status FROM public.table_access_requests
            WHERE session_id = $1 AND kind = 'first_order' ORDER BY created_at DESC LIMIT 1`,
          [device.session_id],
        )
      : { rows: [] as Array<{ status: string }> };
  const lastStatus = lastFirst.rows[0]?.status;
  return {
    state: "member",
    // A settling group (paying) shows as open with no Send (canSend is false for it), and `paying` tells the screen to say
    // so; the server refuses anything it asks to change (resolveMember).
    status: session.status === "settling" ? "open" : session.status,
    paying: session.status === "settling",
    visitId: device.session_id,
    tableId: session.table_id,
    tableNumber: session.table_number,
    you: { guestNumber: device.guest_number ?? 0, nickname: device.nickname, isCaptain, canSend: sendsNow },
    members: members.rows.map((m) => ({
      guestNumber: m.guest_number,
      nickname: m.nickname,
      isCaptain: m.role === "captain",
      canRemove: m.role === "member" && m.guest_number !== device.guest_number && joinedBefore(me, m),
    })),
    joinRequests: joinRequests.rows.map((r) => ({
      requestId: r.id,
      guestNumber: r.guest_number,
      nickname: r.nickname,
      askedAt: r.created_at,
      newHere: r.new_here,
    })),
    lastFirstOrder: lastStatus === "declined" || lastStatus === "expired" ? lastStatus : null,
  };
}

// ---------------------------------------------------------------------------
// What staff may see: tables and guest numbers, never a name
// ---------------------------------------------------------------------------

export type OwnerRequestCard = {
  request_id: string;
  kind: "join";
  /** The group the phone asked to join: the card's "Seat as a new group" settles it (plan next-party 3.3, D27). */
  session_id: string;
  table_id: string;
  table_number: string;
  guest_number: number;
  asked_at: string;
  expires_at: string;
  /** The group asked of is a draft (nothing sent): only then may the owner give the table (decideJoinRequest). */
  session_draft: boolean;
  /** The phone said "I'm new here" about a draft left alone for a while: the card says so and came at once. */
  new_here: boolean;
  /** A draft's unsent list, in portions, and how many whole minutes it was left alone (null for a group that is not a draft). */
  draft_dishes: number | null;
  draft_idle_minutes: number | null;
};

// The owner's open questions. A join request reaches the owner only once the captain has been silent
// for 60 seconds, except one that says "I'm new here" about a left-behind draft: the table is empty, so nobody is
// there to answer first. Explicit columns: nothing here can carry a name (T24).
export async function listOwnerRequests(businessId: string): Promise<OwnerRequestCard[]> {
  const { rows } = await pool.query<OwnerRequestCard>(
    `SELECT r.id AS request_id, r.kind, r.session_id, r.table_id, coalesce(t.table_number, '?') AS table_number,
            d.guest_number, r.created_at AS asked_at, r.expires_at,
            (s.status = 'draft') AS session_draft, r.new_here,
            CASE WHEN s.status = 'draft' THEN
              (SELECT coalesce(sum(b.quantity), 0)::int FROM public.basket_items b
                WHERE b.session_id = s.id AND b.consumed_by_submission_id IS NULL) END AS draft_dishes,
            CASE WHEN s.status = 'draft' THEN floor(extract(epoch FROM (now() - s.last_activity_at)) / 60)::int END AS draft_idle_minutes
       FROM public.table_access_requests r
       JOIN public.table_session_devices d ON d.id = r.device_id
       JOIN public.table_sessions s ON s.id = r.session_id AND s.status <> 'closed'
       LEFT JOIN public.restaurant_tables t ON t.id = r.table_id
      WHERE r.business_id = $1 AND r.kind = 'join' AND r.status = 'pending' AND r.expires_at > now()
        AND NOT public.table_session_expired(s)
        AND (r.created_at <= now() - make_interval(secs => $2) OR r.new_here)
      ORDER BY r.created_at`,
    [businessId, JOIN_OWNER_AFTER_SECONDS],
  );
  return rows;
}

export type StaffSession = {
  session_id: string;
  table_id: string;
  table_number: string;
  // "settling" (paying, PR 5) is listed too: its bill is still there to be paid or written off
  status: "draft" | "awaiting_staff" | "open" | "settling";
  guest_numbers: number[];
  // the guest who holds the table; it is not removed like the others
  captain_guest_number: number | null;
  // "Nobody at this table?" is offered for two minutes after the first order was accepted
  can_check_nobody: boolean;
  // when the owner accepted the group's first order (plan next-party D14), as an ISO time; null before that
  since: string | null;
  // What is on THIS GROUP's open bill (not the table's): the owner's write-off dialog shows it, so nothing is thrown
  // away unseen, and Reset is bound to it (plan next-party 6.3 rule 5)
  tab: TabAtStake;
  // The dishes of this group's bill that are not served yet (waiting, being made, ready), for the "Seat the next group"
  // confirmation (plan next-party 3.3, D13): they stay on the bill and in the kitchen when the group stops ordering.
  not_served: DishNotServed[];
};

// Live sessions for the owner's tables screen: every group that is ordering or paying (settling, PR 5), each with
// ITS OWN bill (plan next-party 6.1), so a table with two groups is two entries with two bills. A draft is not shown
// to staff (nothing in it is theirs to see yet), and only guest numbers are.
export async function readStaffSessions(businessId: string): Promise<StaffSession[]> {
  const { rows } = await pool.query<Omit<StaffSession, "tab" | "not_served"> & { order_id: string | null }>(
    `SELECT s.id AS session_id, s.table_id, coalesce(t.table_number, '?') AS table_number, s.status, s.order_id,
            s.first_sent_at AS since,
            coalesce((SELECT array_agg(d.guest_number ORDER BY d.guest_number)
                        FROM public.table_session_devices d
                       WHERE d.session_id = s.id AND d.role IN ('captain','member')), '{}') AS guest_numbers,
            (SELECT d.guest_number FROM public.table_session_devices d WHERE d.id = s.captain_device_id) AS captain_guest_number,
            (s.status = 'open' AND s.first_sent_at IS NOT NULL
              AND s.first_sent_at > now() - make_interval(mins => $2)) AS can_check_nobody
       FROM public.table_sessions s LEFT JOIN public.restaurant_tables t ON t.id = s.table_id
      WHERE s.business_id = $1 AND s.status IN ('awaiting_staff','open','settling') AND NOT public.table_session_expired(s)
      ORDER BY t.table_number, s.first_sent_at NULLS LAST, s.id`,
    [businessId, NOBODY_THERE_MINUTES],
  );
  // one small read per live group, of its own bill
  return Promise.all(
    rows.map(async ({ order_id, ...row }) => {
      const bill = await billOfGroup(pool, row.session_id, { business_id: businessId, table_id: row.table_id, status: row.status, order_id });
      return { ...row, tab: await readBillAtStake(pool, businessId, bill), not_served: await dishesNotServed(pool, businessId, bill) };
    }),
  );
}

// ---------------------------------------------------------------------------
// Who is at each table: for the OWNER's Requests board only (plan next-party 3.7, D12, D16)
// ---------------------------------------------------------------------------
//
// The only staff read that carries a guest's name. Every other staff read (the cards above, the sessions, the alert
// bell, the stations, the waiters' screens, pushes) keeps its explicit, name-free columns. A name is given only when the
// guest typed it on the screen that says the restaurant sees it (name_notice, migration 040): a name given under the
// older words ("your friends see it") is never shown, whatever happened to the phone after. Names are still deleted when
// the session closes (017's trigger), so a closed table has none to give.

export type TableGuest = {
  guest_number: number;
  /** The name the guest gave, or null when it may not be shown (given under the older words, or none). */
  name: string | null;
  /** This guest holds the table. */
  is_captain: boolean;
  /** When the phone was let in; null for a phone let in before migration 040. */
  joined_at: string | null;
  /** The captain who started the order (one given the table, or back from an idle table, did not). */
  started_order: boolean;
  /** Back at the table after being removed (the same phone, let in again): when, and the guest number it had then. */
  removed_at?: string | null;
  was_guest?: number | null;
};

export type WaitingGuest = { guest_number: number; name: string | null; asked_at: string };

/** Someone who was at the table and was removed (and has not asked again): their dishes stay on the bill. */
export type LeftGuest = { guest_number: number; name: string | null; left_at: string };

export type TablePeople = { guests: TableGuest[]; waiting: WaitingGuest[]; left: LeftGuest[] };

export type RequestPeople = {
  /** Who is asking (the phone that sent it). */
  name: string | null;
  /** Who holds the table now. */
  captain_name: string | null;
  /** How many phones are at the table (captain and members). */
  group_size: number;
};

export type OwnerPeople = {
  /** By session id: the table's guests, who is waiting to join, and who was removed. */
  sessions: Record<string, TablePeople>;
  /** By request id (first orders, large orders, joins). */
  requests: Record<string, RequestPeople>;
};

export async function readOwnerPeople(businessId: string): Promise<OwnerPeople> {
  const live = `s.business_id = $1 AND s.status IN ('awaiting_staff','open','settling') AND NOT public.table_session_expired(s)`;
  const shown = (alias: string) => `CASE WHEN ${alias}.name_notice >= $2 THEN ${alias}.nickname END`;
  const [guests, waiting, left, requests] = await Promise.all([
    // A guest back at the table after being removed says so: the same phone's earlier records are linked by
    // "asked_again" (requestJoin), and the latest removal among them is shown with the number it had then.
    pool.query<TableGuest & { session_id: string }>(
      `SELECT d.session_id, d.guest_number, ${shown("d")} AS name, (d.id = s.captain_device_id) AS is_captain,
              d.admitted_at AS joined_at, (d.verified_by = 'draft_start') AS started_order,
              back.removed_at, back.was_guest
         FROM public.table_session_devices d
         JOIN public.table_sessions s ON s.id = d.session_id
         LEFT JOIN LATERAL (
           WITH RECURSIVE earlier(dev, depth) AS (
             SELECT (ev.detail->>'previous_device_id')::uuid, 1
               FROM public.table_session_events ev
              WHERE ev.device_id = d.id AND ev.session_id = d.session_id AND ev.kind = 'asked_again'
             UNION ALL
             SELECT (ev.detail->>'previous_device_id')::uuid, earlier.depth + 1
               FROM earlier JOIN public.table_session_events ev
                 ON ev.device_id = earlier.dev AND ev.session_id = d.session_id AND ev.kind = 'asked_again'
              WHERE earlier.depth < 20
           )
           SELECT rm.created_at AS removed_at, p.guest_number AS was_guest
             FROM earlier
             JOIN public.table_session_events rm ON rm.device_id = earlier.dev AND rm.session_id = d.session_id AND rm.kind = 'removed'
             JOIN public.table_session_devices p ON p.id = earlier.dev
            ORDER BY rm.created_at DESC
            LIMIT 1
         ) back ON true
        WHERE ${live} AND d.role IN ('captain','member')
        ORDER BY d.session_id, d.guest_number`,
      [businessId, OWNER_SEES_NAMES_FROM],
    ),
    pool.query<WaitingGuest & { session_id: string }>(
      `SELECT d.session_id, d.guest_number, ${shown("d")} AS name, r.created_at AS asked_at
         FROM public.table_access_requests r
         JOIN public.table_session_devices d ON d.id = r.device_id AND d.role = 'visitor'
         JOIN public.table_sessions s ON s.id = r.session_id
        WHERE ${live} AND r.kind = 'join' AND r.status = 'pending' AND r.expires_at > now()
        ORDER BY r.created_at`,
      [businessId, OWNER_SEES_NAMES_FROM],
    ),
    // Removed from the table (the audit row "removed" says when), whatever happened to that record after: a phone that
    // asks again gets a new record and the removed one is retired ('removed'), and its new ask may be told No. It is
    // listed here unless the same phone is back: at the table (its row then says it was removed) or waiting to join
    // (then it is listed there). A phone removed more than once is listed once, by its latest removal. The same phone is followed through the "asked_again" links (requestJoin), never a
    // name, so another guest with the same name never hides it.
    pool.query<LeftGuest & { session_id: string }>(
      `SELECT d.session_id, d.guest_number, ${shown("d")} AS name, e.left_at
         FROM public.table_session_devices d
         JOIN public.table_sessions s ON s.id = d.session_id
         JOIN LATERAL (SELECT max(ev.created_at) AS left_at FROM public.table_session_events ev
                        WHERE ev.device_id = d.id AND ev.session_id = d.session_id AND ev.kind = 'removed') e ON e.left_at IS NOT NULL
        WHERE ${live} AND d.role IN ('visitor','removed')
          AND NOT EXISTS (
            WITH RECURSIVE later(dev, depth) AS (
              SELECT d.id, 0
              UNION ALL
              SELECT ev.device_id, later.depth + 1
                FROM later JOIN public.table_session_events ev
                  ON ev.session_id = d.session_id AND ev.kind = 'asked_again' AND ev.detail->>'previous_device_id' = later.dev::text
               WHERE later.depth < 20
            )
            SELECT 1 FROM later JOIN public.table_session_devices o ON o.id = later.dev
             WHERE o.role IN ('captain','member')
                OR EXISTS (SELECT 1 FROM public.table_access_requests r
                            WHERE r.device_id = o.id AND r.status = 'pending' AND r.expires_at > now())
                -- removed again later: that later removal is the one listed, so one phone is one row (Dechen, #169)
                OR (later.depth > 0 AND EXISTS (SELECT 1 FROM public.table_session_events rm
                                                 WHERE rm.device_id = o.id AND rm.session_id = d.session_id AND rm.kind = 'removed')))
        ORDER BY e.left_at`,
      [businessId, OWNER_SEES_NAMES_FROM],
    ),
    pool.query<RequestPeople & { request_id: string }>(
      `SELECT r.id AS request_id, ${shown("d")} AS name, ${shown("c")} AS captain_name,
              (SELECT count(*)::int FROM public.table_session_devices m
                WHERE m.session_id = r.session_id AND m.role IN ('captain','member')) AS group_size
         FROM public.table_access_requests r
         JOIN public.table_session_devices d ON d.id = r.device_id
         JOIN public.table_sessions s ON s.id = r.session_id
         LEFT JOIN public.table_session_devices c ON c.id = s.captain_device_id
        WHERE ${live} AND r.kind IN ('join','first_order','large_order') AND r.status = 'pending' AND r.expires_at > now()`,
      [businessId, OWNER_SEES_NAMES_FROM],
    ),
  ]);
  const sessions: Record<string, TablePeople> = {};
  const at = (id: string) => (sessions[id] ??= { guests: [], waiting: [], left: [] });
  for (const { session_id, ...g } of guests.rows) at(session_id).guests.push(g);
  for (const { session_id, ...w } of waiting.rows) at(session_id).waiting.push(w);
  for (const { session_id, ...l } of left.rows) at(session_id).left.push(l);
  const byRequest: Record<string, RequestPeople> = {};
  for (const { request_id, ...r } of requests.rows) byRequest[request_id] = r;
  return { sessions, requests: byRequest };
}

export type BlockedTable = {
  table_id: string;
  table_number: string;
  // when the last block on this table ends, as an ISO time in UTC
  blocked_until: string;
};

// Tables with a phone blocked for the day (a declined first order, "Nobody at this table?"). Those closed
// their table, so no live-session card is left to Reset from: the owner's screen lists them to lift the block.
export async function readBlockedTables(businessId: string): Promise<BlockedTable[]> {
  const { rows } = await pool.query<BlockedTable>(
    `SELECT d.table_id, coalesce(t.table_number, '?') AS table_number,
            to_char(max(d.blocked_until) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS blocked_until
       FROM public.table_session_devices d LEFT JOIN public.restaurant_tables t ON t.id = d.table_id
      WHERE d.business_id = $1 AND d.blocked_until > now()
      GROUP BY d.table_id, t.table_number
      ORDER BY t.table_number`,
    [businessId],
  );
  return rows;
}

// Lifts the day-long block on every phone at a table, and nothing else: unlike Reset it leaves a live session
// and anyone's right to continue an old tab alone, so it is safe while other guests are ordering.
export async function unblockTablePhones(input: { businessId: string; tableId: string; userId: string; entitlement?: Entitlement; audit: AuditContext }): Promise<{ unblocked: number }> {
  return withTransaction(async (db) => {
    await assertEntitled(db, input.entitlement);
    const { rowCount } = await db.query(
      `UPDATE public.table_session_devices SET blocked_until = NULL
        WHERE table_id = $1 AND business_id = $2 AND blocked_until IS NOT NULL`,
      [input.tableId, input.businessId],
    );
    const unblocked = rowCount ?? 0;
    if (unblocked > 0) {
      await audit(db, { businessId: input.businessId, sessionId: null, userId: input.userId, kind: "phone_unblocked", detail: { tableId: input.tableId, phones: unblocked } });
      await recordTableEvent(db, input.audit, "session.phones.unblock", { tableId: input.tableId });
    }
    return { unblocked };
  });
}

// ---------------------------------------------------------------------------
// Owner actions and the follow-up sweep
// ---------------------------------------------------------------------------

// Owner reset or close of a table's live session. A reset also clears the table's blocked browsers
// ("the owner can undo this with Reset", plan 7.5) and wipes THE GROUP's bill (plan next-party 6.1; another group's
// bill at the same table is never touched): every line on it is cancelled, so the kitchen's and bar's queues and the
// Tables tab empty at once, and the bill is written off.
// A plain close leaves the blocked browsers and the bill as they are. `busy` is a reset that changed
// nothing because the tab could not be brought up to date just now.
//
// A reset throws a bill away, so it records what was thrown away and why: `note` is the owner's reason. The bill is
// written off as 'owner' with the amount, the note and the dishes it held before they were cancelled (migration 039;
// its lines end cancelled, so its own total is Nu. 0), and the audit row "table_reset" keeps the same.
// What the owner confirmed is bound to the exact bill they were shown: `expectedOrderId` and `expectedSessionId`
// are that bill and that table session (null for "none yet"), `expectedTotal` its amount. If any differs by now
// (a new round came in, or a different party's bill took its place) nothing is changed and `changed` says what
// the bill is (and whether it is another bill: `replaced`), so the owner looks again.
export async function closeTableSession(input: {
  businessId: string;
  tableId: string;
  userId: string;
  reason: "owner_closed" | "owner_reset";
  note?: string;
  expectedTotal?: number;
  expectedOrderId?: string | null;
  expectedSessionId?: string | null;
  entitlement?: Entitlement;
  /**
   * The group the owner means (plan next-party 3.3): a table can hold a group starting and a group ordering at once, so
   * the card names its group. Without it, the table must have one group; with two, nothing is changed and `changed`
   * says so (the owner's screen then reads the table again).
   */
  sessionId?: string;
  /** Who is closing it, for the audit record written in this transaction. */
  audit: AuditContext;
}): Promise<{ closed: boolean; busy?: boolean; changed?: { total: number; replaced: boolean } }> {
  return withTransaction(async (db) => {
    await assertEntitled(db, input.entitlement);
    let session: SessionRow | null;
    if (input.sessionId) {
      await lockTableOrders(db, input.tableId); // order before session
      session =
        (
          await db.query<SessionRow>(
            `SELECT s.id, s.business_id, s.table_id, s.status, s.captain_device_id, s.order_id, public.table_session_expired(s) AS expired
               FROM public.table_sessions s
              WHERE s.id = $1 AND s.table_id = $2 AND s.status IN ('draft','awaiting_staff','open') FOR UPDATE`,
            [input.sessionId, input.tableId],
          )
        ).rows[0] ?? null;
    } else {
      const groups = await liveSessions(db, input.tableId, true);
      if (groups.length > 1) return { closed: false, changed: { total: 0, replaced: true } };
      session = groups[0] ?? null;
    }
    const mine = session && session.business_id === input.businessId ? session : null;
    // THE GROUP's bill (plan next-party 6.1 and 6.3 rule 5), never "the table's" bills: at a table with two groups the
    // other one's bill is not this group's to wipe. A group with no bill yet (its first order is waiting) has none.
    const bill = mine ? await billOfGroup(db, mine.id, mine) : null;
    if (bill) await assertEntitled(db, input.entitlement, [bill]); // now that the bill is known
    const reset = input.reason === "owner_reset";
    let closed = false;
    if (reset) {
      // the table's orders are already locked by liveSession (order before session)
      const tab = await readBillAtStake(db, input.businessId, bill);
      const sessionNow = mine?.id ?? null;
      // The owner confirmed THIS bill and THIS table session. Checked here, under the locks: a confirmation that
      // arrives late (a second tab, a repeated tap) must not write off the next party's bill, even at the same total.
      const replaced =
        (input.expectedOrderId !== undefined && tab.orderId !== input.expectedOrderId) ||
        (input.expectedSessionId !== undefined && sessionNow !== input.expectedSessionId);
      if (replaced || (input.expectedTotal !== undefined && Math.abs(tab.total - input.expectedTotal) > 0.005)) {
        return { closed: false, changed: { total: tab.total, replaced } };
      }
      if (bill) {
        const wiped = await cancelBillLines(db, {
          businessId: input.businessId,
          orderId: bill,
          reason: "table_reset",
          cancelledBy: input.userId,
        });
        if (!wiped.ok) return { closed: false, busy: true };
      }
      // The group is closed BEFORE its bill is written off: writing a bill off also ends the group whose bill it is
      // (migration 044), with the reason "unpaid_walkout", and a reset ends it as "owner_reset".
      if (mine) closed = await closeSession(db, mine.id, input.reason, { userId: input.userId });
      // The bill is written off as the owner's loss with what it held before the dishes were cancelled: the amount,
      // the reason and the dishes (plan next-party 3.6). A bill with nothing on it is cleared at Nu. 0 below instead.
      if (tab.orderId && tab.total > 0) {
        await db.query(
          `UPDATE public.orders
              SET payment_status = 'written_off', written_off_at = now(), written_off_by = $3, write_off_reason = 'owner',
                  written_off_amount = $4, write_off_note = $5, write_off_dishes = $6::jsonb, updated_at = now()
            WHERE id = $1 AND business_id = $2 AND payment_status = 'pending'`,
          [
            tab.orderId,
            input.businessId,
            input.userId,
            tab.total,
            input.note ?? null,
            JSON.stringify({ waiting: tab.waiting, preparing: tab.preparing, ready: tab.ready, served: tab.served }),
          ],
        );
      }
      await audit(db, {
        businessId: input.businessId,
        sessionId: sessionNow,
        userId: input.userId,
        kind: "table_reset",
        detail: { tableId: input.tableId, orderId: tab.orderId, note: input.note ?? null, amount: tab.total, dishes: { waiting: tab.waiting, preparing: tab.preparing, ready: tab.ready, served: tab.served } },
      });
      // A reset is "cancel and write off the unpaid bill" (the owner's reason is required): it is the write-off that is recorded.
      await recordTableEvent(db, input.audit, "session.write-off", { tableId: input.tableId }, {
        changes: { amount: { to: tab.total } },
        detail: { note: input.note ?? null },
      });
    }
    if (mine && !reset) {
      closed = await closeSession(db, mine.id, input.reason, { userId: input.userId });
      // a group that was ordering and has nothing live on its bill does not leave that bill behind
      if (closed && mine.status === "open") await writeOffEmptyBill(db, input.businessId, bill);
      if (closed) await recordTableEvent(db, input.audit, "session.close", { tableId: input.tableId });
    }
    if (reset) {
      // the wipe left the group's bill empty, so it is written off (a bill with something on it was written off above)
      await writeOffEmptyBill(db, input.businessId, bill, input.userId);
      // "Intended to revoke access: no recovery" (7.4): also for the idle-closed sessions that came before
      // this one, and for any request to resume them, whether or not there was a live session just now
      await db.query(
        `SELECT public.revoke_table_resume(t.id) FROM public.restaurant_tables t WHERE t.id = $1 AND t.business_id = $2`,
        [input.tableId, input.businessId],
      );
      await db.query(
        `UPDATE public.table_session_devices SET blocked_until = NULL
          WHERE table_id = $1 AND business_id = $2 AND blocked_until IS NOT NULL`,
        [input.tableId, input.businessId],
      );
    }
    return { closed };
  });
}

// The scheduler's follow-up: close every session whose time has run out and mark requests that were
// not answered in time. Nothing a person can see depends on this running promptly (reads check
// expiry themselves).
export async function sweepExpiredSessions(inside?: Db): Promise<{ closed: number; expiredRequests: number }> {
  // The tick runs it inside its own transaction, under the advisory lock that keeps two ticks apart.
  if (inside) return sweep(inside);
  return withTransaction(sweep);
}

// One session that cannot be closed (a lock it could not get, a row it could not change) must not stop the
// rest from being tidied, and in the tick the whole sweep is one transaction. So each session is its own
// savepoint: a failure rolls back just that session, is logged, and the next tick tries it again.
async function sweepOne(db: Db, what: string, id: string, work: () => Promise<boolean | void>): Promise<boolean> {
  await db.query("SAVEPOINT sweep_one");
  try {
    const done = await work();
    await db.query("RELEASE SAVEPOINT sweep_one");
    return done === true;
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT sweep_one");
    await db.query("RELEASE SAVEPOINT sweep_one");
    console.error(`[sweep] ${what} ${id} failed; the next tick tries again:`, error);
    return false;
  }
}

// Every live group whose time ran out, a settling one too (review P2 of the next-party plan): the sweep is teardown,
// so a paying group whose phones never ask again is still closed, its names cleared, and its bill left unpaid.
async function sweep(db: Db): Promise<{ closed: number; expiredRequests: number }> {
  const due = await db.query<{ id: string }>(
    `SELECT s.id FROM public.table_sessions s
      WHERE s.status <> 'closed' AND public.table_session_expired(s)
      ORDER BY s.id`,
  );
  const largeDue = await db.query<{ session_id: string }>(
    `SELECT DISTINCT session_id FROM public.table_access_requests
      WHERE kind = 'large_order' AND status = 'pending' AND expires_at <= now() AND session_id IS NOT NULL
      ORDER BY session_id`,
  );
  for (const { session_id } of largeDue.rows) {
    await sweepOne(db, "large orders of session", session_id, () => settleLargeOrders(db, session_id));
  }
  let closed = 0;
  for (const s of due.rows) {
    if (await sweepOne(db, "session", s.id, () => closeExpiredSession(db, s.id))) closed++;
  }
  const expired = await db.query(
    `UPDATE public.table_access_requests SET status = 'expired'
      WHERE status = 'pending' AND expires_at <= now()`,
  );
  return { closed, expiredRequests: expired.rowCount ?? 0 };
}
