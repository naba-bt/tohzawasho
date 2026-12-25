// lib/sessions/waiter-call.ts
// "Call a waiter" (docs/plans/staff-notifications-and-waiter-call.md, 5.4; migration 038). The rules live here and in
// SQL; the routes (app/api/t/[token]/call*) and the staff action only pass things through.
//
// A phone is known by its call keys (waiter-call-http.ts), here as their hashes; it may hold several (two tabs that
// asked at once), and any of them recognises it. Every guest request carries a client request id, and its answer is
// written once to waiter_call_requests: a retry of the same request returns that answer and changes nothing, so a lost
// reply can never make a second call, and an old Call or Cancel replayed later can never undo what came after it.
//
// Each request is one short transaction that first locks the table's row (FOR NO KEY UPDATE, so it does not block
// orders being placed on it): two phones pressing Call at the same moment end up on one call, one after the other.

import type { PoolClient } from "pg";
import { pool, withTransaction } from "@/lib/db";
import { readGuestAccess } from "@/lib/plans/subscription";

/**
 * A phone that cancelled may call (or rejoin) again this long after. Only its own Cancel counts: after staff press Done,
 * or a call ends any other way, the guests may call again at once (they may well need something else).
 */
export const CALL_COOLDOWN_SECONDS = 20;
/** At most this many NEW calls per table in CALL_LIMIT_MINUTES (joining or rejoining an open call does not count). */
export const CALL_LIMIT = 10;
export const CALL_LIMIT_MINUTES = 30;
/** A call nobody has answered (Done) is closed after this long, and the phone says nobody answered. */
export const CALL_EXPIRY_MINUTES = 20;
/** An ended call is still shown to its phones for this long ("This call has ended"). */
const ENDED_SHOWN_MINUTES = 5;

export type CallOutcome = "created" | "joined" | "rejoined" | "already_on" | "left" | "call_cancelled" | "not_on_call";
export type CallRefusal = "switched_off" | "cooldown" | "limit" | "not_found";

/** What a guest's phone shows about its call. */
export type GuestCallState = {
  callId: string;
  /** open: waiting for someone; on_the_way: a waiter pressed On my way; ended: see `reason`. */
  status: "open" | "on_the_way" | "ended";
  /** Why it ended: unanswered (nobody in time), done, guests_cancelled, auto_closed, table_reset, table_archived, switched_off. */
  reason: string | null;
};

export type PlaceResult =
  | { ok: true; outcome: CallOutcome; call: GuestCallState | null; replayed: boolean }
  | { ok: false; reason: CallRefusal; replayed: boolean };

const REFUSALS: readonly string[] = ["switched_off", "cooldown", "limit", "not_found"];

type Db = PoolClient;

// ---------------------------------------------------------------------------------------------------------
// Reading a phone's call
// ---------------------------------------------------------------------------------------------------------

async function stateOfCall(db: Db | typeof pool, tableId: string, keys: string[], callId?: string | null): Promise<GuestCallState | null> {
  if (keys.length === 0) return null;
  const { rows } = await db.query<{ id: string; status: string; expired: boolean; close_reason: string | null; left: boolean; recent: boolean }>(
    `SELECT c.id, c.status, (c.status = 'open' AND c.expires_at <= now()) AS expired, c.close_reason,
            bool_and(cc.left_at IS NOT NULL) AS left,
            (c.closed_at IS NULL OR c.closed_at > now() - make_interval(mins => $4)) AS recent
       FROM public.waiter_calls c
       JOIN public.waiter_call_callers cc ON cc.call_id = c.id AND cc.key_hash = ANY($2)
      WHERE c.table_id = $1 AND ($3::uuid IS NULL OR c.id = $3::uuid)
      GROUP BY c.id
      ORDER BY c.created_at DESC
      LIMIT 1`,
    [tableId, keys, callId ?? null, ENDED_SHOWN_MINUTES],
  );
  const row = rows[0];
  if (!row) return null;
  const open = row.status === "open" || row.status === "acknowledged";
  // A phone that left a call that is still open is no longer on it: it sees the Call button again.
  if (open && row.left && !row.expired) return null;
  if (row.expired) return { callId: row.id, status: "ended", reason: "unanswered" };
  if (row.status === "open") return { callId: row.id, status: "open", reason: null };
  if (row.status === "acknowledged") return { callId: row.id, status: "on_the_way", reason: null };
  if (!row.recent && !callId) return null;
  return { callId: row.id, status: "ended", reason: row.close_reason };
}

/** The call this phone is on (or recently was), for GET. */
export async function readGuestCall(input: { tableId: string; keys: string[] }): Promise<GuestCallState | null> {
  return stateOfCall(pool, input.tableId, input.keys);
}

// ---------------------------------------------------------------------------------------------------------
// Calling, joining, rejoining
// ---------------------------------------------------------------------------------------------------------

async function lockTable(db: Db, tableId: string): Promise<{ businessId: string } | null> {
  const { rows } = await db.query<{ business_id: string }>(
    `SELECT business_id FROM public.restaurant_tables WHERE id = $1 AND is_active FOR NO KEY UPDATE`,
    [tableId],
  );
  return rows[0] ? { businessId: rows[0].business_id } : null;
}

async function replayOf(db: Db, tableId: string, keys: string[], clientRequestId: string, action: "call" | "cancel") {
  const { rows } = await db.query<{ outcome: string; call_id: string | null }>(
    `SELECT outcome, call_id FROM public.waiter_call_requests
      WHERE table_id = $1 AND key_hash = ANY($2) AND client_request_id = $3 AND action = $4
      ORDER BY id LIMIT 1`,
    [tableId, keys, clientRequestId, action],
  );
  return rows[0] ?? null;
}

async function record(db: Db, input: { tableId: string; keyHash: string; clientRequestId: string; action: "call" | "cancel"; callId: string | null; outcome: string }) {
  await db.query(
    `INSERT INTO public.waiter_call_requests (table_id, key_hash, client_request_id, action, call_id, outcome)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [input.tableId, input.keyHash, input.clientRequestId, input.action, input.callId, input.outcome],
  );
}

// Whether the phone (any of its keys) cancelled a call of this table a moment ago. A call that staff closed (Done), or
// that ended any other way, does not count: only the phone's own Cancel, so call-cancel-call cannot be repeated quickly.
async function inCooldown(db: Db, tableId: string, keys: string[]): Promise<boolean> {
  const { rows } = await db.query<{ cooling: boolean }>(
    `SELECT coalesce(max(cc.left_at) > now() - make_interval(secs => $3), false) AS cooling
       FROM public.waiter_call_callers cc
       JOIN public.waiter_calls c ON c.id = cc.call_id
      WHERE cc.key_hash = ANY($2) AND c.table_id = $1`,
    [tableId, keys, CALL_COOLDOWN_SECONDS],
  );
  return rows[0]?.cooling === true;
}

/**
 * A phone asks for a waiter. `keys` are the hashes of the phone's call keys, oldest first (at least one: the phone asks
 * for a key before it calls). Joins the table's open call if there is one, rejoins one it left, or makes a new one.
 */
export async function placeCall(input: { tableId: string; keys: string[]; clientRequestId: string }): Promise<PlaceResult> {
  const keys = input.keys;
  return withTransaction(async (db) => {
    const table = await lockTable(db, input.tableId);
    if (!table) return { ok: false, reason: "not_found", replayed: false };

    // The same request again (its answer was lost, or the page reloaded): the same answer, nothing changes.
    const earlier = await replayOf(db, input.tableId, keys, input.clientRequestId, "call");
    if (earlier) {
      if (REFUSALS.includes(earlier.outcome)) return { ok: false, reason: earlier.outcome as CallRefusal, replayed: true };
      return { ok: true, outcome: earlier.outcome as CallOutcome, call: await stateOfCall(db, input.tableId, keys, earlier.call_id), replayed: true };
    }

    const refuse = async (reason: CallRefusal): Promise<PlaceResult> => {
      await record(db, { tableId: input.tableId, keyHash: keys[0], clientRequestId: input.clientRequestId, action: "call", callId: null, outcome: reason });
      return { ok: false, reason, replayed: false };
    };

    // FOR SHARE: switching calls off (an update of this row) waits until this call is committed, and then its trigger
    // ends it; or the switch-off commits first, and this read waits for it and sees off. Without the lock a call could
    // read "on", the owner switch off (ending the calls there were), and the call be made after, open with calls off.
    // Lock order: the table, then the settings row, then the call (switching off takes the row, then the calls).
    const settings = await db.query<{ on: boolean }>(
      `SELECT waiter_call_enabled AS on FROM public.business_settings WHERE business_id = $1 FOR SHARE`,
      [table.businessId],
    );
    // In both plans; once the subscription has ended nobody would see the call.
    if (!settings.rows[0]?.on || !(await readGuestAccess(table.businessId, db)).waiterCall) return refuse("switched_off");

    // An open call past its time is closed first (the tick would have done it within a minute).
    await db.query(
      `UPDATE public.waiter_calls SET status = 'expired', closed_at = now(), close_reason = 'unanswered'
        WHERE table_id = $1 AND status = 'open' AND expires_at <= now()`,
      [input.tableId],
    );
    const open = await db.query<{ id: string }>(
      `SELECT id FROM public.waiter_calls WHERE table_id = $1 AND status IN ('open', 'acknowledged') FOR UPDATE`,
      [input.tableId],
    );
    let callId = open.rows[0]?.id ?? null;
    let outcome: CallOutcome;
    let keyHash = keys[0];

    if (callId) {
      const mine = await db.query<{ key_hash: string; left: boolean }>(
        `SELECT key_hash, left_at IS NOT NULL AS left FROM public.waiter_call_callers
          WHERE call_id = $1 AND key_hash = ANY($2) ORDER BY (left_at IS NULL) DESC, joined_at LIMIT 1`,
        [callId, keys],
      );
      const row = mine.rows[0];
      if (row && !row.left) {
        outcome = "already_on";
        keyHash = row.key_hash;
      } else {
        if (await inCooldown(db, input.tableId, keys)) return refuse("cooldown");
        if (row) {
          await db.query(
            `UPDATE public.waiter_call_callers SET left_at = NULL, rejoined_at = now() WHERE call_id = $1 AND key_hash = $2`,
            [callId, row.key_hash],
          );
          outcome = "rejoined";
          keyHash = row.key_hash;
        } else {
          await db.query(`INSERT INTO public.waiter_call_callers (call_id, key_hash) VALUES ($1, $2)`, [callId, keyHash]);
          outcome = "joined";
        }
      }
    } else {
      if (await inCooldown(db, input.tableId, keys)) return refuse("cooldown");
      const recent = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.waiter_calls
          WHERE table_id = $1 AND created_at > now() - make_interval(mins => $2)`,
        [input.tableId, CALL_LIMIT_MINUTES],
      );
      if (recent.rows[0].n >= CALL_LIMIT) return refuse("limit");
      const made = await db.query<{ id: string }>(
        `INSERT INTO public.waiter_calls (business_id, table_id, expires_at)
         VALUES ($1, $2, now() + make_interval(mins => $3)) RETURNING id`,
        [table.businessId, input.tableId, CALL_EXPIRY_MINUTES],
      );
      callId = made.rows[0].id;
      await db.query(`INSERT INTO public.waiter_call_callers (call_id, key_hash) VALUES ($1, $2)`, [callId, keyHash]);
      outcome = "created";
    }

    await record(db, { tableId: input.tableId, keyHash, clientRequestId: input.clientRequestId, action: "call", callId, outcome });
    return { ok: true, outcome, call: await stateOfCall(db, input.tableId, keys, callId), replayed: false };
  });
}

/**
 * A phone cancels: only THIS phone leaves the call. The call itself ends (and staff are told) only when no phone is
 * left on it; a phone still waiting keeps it open.
 */
export async function cancelCall(input: { tableId: string; keys: string[]; clientRequestId: string }): Promise<PlaceResult> {
  const keys = input.keys;
  return withTransaction(async (db) => {
    const table = await lockTable(db, input.tableId);
    if (!table) return { ok: false, reason: "not_found", replayed: false };

    const earlier = await replayOf(db, input.tableId, keys, input.clientRequestId, "cancel");
    if (earlier) {
      return { ok: true, outcome: earlier.outcome as CallOutcome, call: await stateOfCall(db, input.tableId, keys, earlier.call_id), replayed: true };
    }

    const open = await db.query<{ id: string }>(
      `SELECT id FROM public.waiter_calls WHERE table_id = $1 AND status IN ('open', 'acknowledged') FOR UPDATE`,
      [input.tableId],
    );
    const callId = open.rows[0]?.id ?? null;
    const left = callId
      ? await db.query<{ key_hash: string }>(
          `UPDATE public.waiter_call_callers SET left_at = now()
            WHERE call_id = $1 AND key_hash = ANY($2) AND left_at IS NULL RETURNING key_hash`,
          [callId, keys],
        )
      : { rows: [] };
    let outcome: CallOutcome = "not_on_call";
    if (callId && left.rows.length > 0) {
      const still = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.waiter_call_callers WHERE call_id = $1 AND left_at IS NULL`,
        [callId],
      );
      if (still.rows[0].n === 0) {
        await db.query(
          `UPDATE public.waiter_calls SET status = 'cancelled', closed_at = now(), close_reason = 'guests_cancelled' WHERE id = $1`,
          [callId],
        );
        outcome = "call_cancelled";
      } else {
        outcome = "left";
      }
    }
    await record(db, {
      tableId: input.tableId,
      keyHash: left.rows[0]?.key_hash ?? keys[0],
      clientRequestId: input.clientRequestId,
      action: "cancel",
      callId: outcome === "not_on_call" ? null : callId,
      outcome,
    });
    return { ok: true, outcome, call: await stateOfCall(db, input.tableId, keys, callId), replayed: false };
  });
}

// ---------------------------------------------------------------------------------------------------------
// Staff
// ---------------------------------------------------------------------------------------------------------

export type StaffAnswer = "on_my_way" | "done";
export type StaffAnswerResult =
  | { ok: true; state: "on_the_way" | "done"; by: string | null }
  | { ok: false; reason: "not_found" | "closed" };

const byName = (username: string | null, role: string | null) =>
  username ?? (role === "restaurant-owner" ? "The owner" : role === "restaurant-admin" ? "An admin" : null);

/**
 * "Done" (closes the call for every phone on it) or "On my way" (the first answer wins: a second one is told who is
 * already going). Always within the caller's restaurant. The staff screens offer Done only, so a busy waiter taps once;
 * On my way stays here for a screen still running the previous release (expand, then contract).
 */
export async function answerCall(input: { businessId: string; userId: string; callId: string; answer: StaffAnswer }): Promise<StaffAnswerResult> {
  if (input.answer === "on_my_way") {
    const taken = await pool.query(
      `UPDATE public.waiter_calls SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = $3
        WHERE id = $1 AND business_id = $2 AND status = 'open' AND expires_at > now() RETURNING id`,
      [input.callId, input.businessId, input.userId],
    );
    if (taken.rows.length > 0) return { ok: true, state: "on_the_way", by: null };
  } else {
    const done = await pool.query(
      `UPDATE public.waiter_calls SET status = 'done', closed_at = now(), closed_by = $3, close_reason = 'done'
        WHERE id = $1 AND business_id = $2 AND status IN ('open', 'acknowledged') RETURNING id`,
      [input.callId, input.businessId, input.userId],
    );
    if (done.rows.length > 0) return { ok: true, state: "done", by: null };
  }
  // Somebody else answered first, or it already ended: say what is true now.
  const now = await pool.query<{ status: string; username: string | null; role: string | null; mine: boolean }>(
    `SELECT c.status, p.username, p.role, c.acknowledged_by = $3 AS mine
       FROM public.waiter_calls c LEFT JOIN public.user_profiles p ON p.id = c.acknowledged_by
      WHERE c.id = $1 AND c.business_id = $2`,
    [input.callId, input.businessId, input.userId],
  );
  const row = now.rows[0];
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status === "acknowledged") return { ok: true, state: "on_the_way", by: row.mine ? null : byName(row.username, row.role) };
  return { ok: false, reason: "closed" };
}

export type StaffCall = { id: string; table: string; at: string; state: "open" | "on_the_way"; by: string | null };

/** The restaurant's calls that still need someone, or that someone is on the way to. `by` is null when it is me. */
export async function listStaffCalls(businessId: string, userId: string): Promise<StaffCall[]> {
  const { rows } = await pool.query<{ id: string; table_number: string; at: string; status: string; username: string | null; role: string | null; mine: boolean }>(
    `SELECT c.id, t.table_number, c.created_at AS at, c.status, p.username, p.role, c.acknowledged_by = $2 AS mine
       FROM public.waiter_calls c
       JOIN public.restaurant_tables t ON t.id = c.table_id
       LEFT JOIN public.user_profiles p ON p.id = c.acknowledged_by
      WHERE c.business_id = $1
        AND ((c.status = 'open' AND c.expires_at > now())
          OR (c.status = 'acknowledged' AND c.acknowledged_at > now() - interval '15 minutes'))
      ORDER BY c.created_at, c.id`,
    [businessId, userId],
  );
  return rows.map((r) => ({
    id: r.id,
    table: r.table_number,
    at: r.at,
    state: r.status === "open" ? "open" : "on_the_way",
    by: r.status === "open" || r.mine ? null : byName(r.username, r.role),
  }));
}

/** Whether calls are switched on (the owner's Settings). */
export async function waiterCallEnabled(db: Db | typeof pool, businessId: string): Promise<boolean> {
  const { rows } = await db.query<{ on: boolean }>(
    `SELECT coalesce((SELECT waiter_call_enabled FROM public.business_settings WHERE business_id = $1), false) AS on`,
    [businessId],
  );
  return rows[0].on;
}
