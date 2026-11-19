// The notification outbox worker (plan 14.8). A state change that must be announced (a batch closing, later
// a new request or a bill) writes its outbox row in the SAME transaction; this worker delivers the rows
// afterwards, so a crash between "committed" and "sent" loses nothing.
//
// A lease, not a long lock: one short statement claims due rows and pushes their next_attempt_at into the
// future, then the row lock is gone. The sends run with no transaction and no pooled connection held, and
// the completion is conditioned on the claim (`attempts` is the claim's generation), so a worker that
// outlived its lease and was overtaken by a later claim cannot overwrite the newer claim's result.
// Delivery is therefore at least once: a crash after sending, or a slow worker, can send twice, and the
// screens hide the second by the row's dedupe_key.

import { pool } from "@/lib/db";
import { pushOutboxRow } from "@/lib/push/service";

// Short enough that a crashed worker's rows come back within the next tick or two, long enough that a
// normal batch (CLAIM_LIMIT rows, SEND_TIMEOUT_MS each) always finishes inside it.
export const LEASE_SECONDS = 120;
export const CLAIM_LIMIT = 20;
export const SEND_TIMEOUT_MS = 10_000;
// After this many tries a row stops being retried and is left as 'failed' for a person to look at.
export const MAX_ATTEMPTS = 8;

export type OutboxRow = {
  id: string;
  business_id: string;
  kind: string;
  station: "kitchen" | "bar" | null;
  payload: Record<string, unknown>;
  dedupe_key: string;
  /** The claim's generation: how many times the row has been claimed, this claim included. */
  attempts: number;
};

export type Sender = (row: OutboxRow) => Promise<void>;

export type OutboxResult = { claimed: number; sent: number; retried: number; failed: number };

export async function claimOutbox(limit = CLAIM_LIMIT, leaseSeconds = LEASE_SECONDS): Promise<OutboxRow[]> {
  const claimed = await pool.query<OutboxRow>(
    `UPDATE public.notification_outbox
        SET next_attempt_at = now() + make_interval(secs => $2), attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM public.notification_outbox
         WHERE status = 'pending' AND next_attempt_at <= now()
         ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING id::text, business_id, kind, station, payload, dedupe_key, attempts`,
    [limit, leaseSeconds],
  );
  // RETURNING has no order; the oldest event goes first.
  return claimed.rows.sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)));
}

async function markSent(row: OutboxRow): Promise<boolean> {
  const done = await pool.query(
    `UPDATE public.notification_outbox SET status = 'sent', sent_at = now()
      WHERE id = $1 AND attempts = $2 AND status = 'pending'`,
    [row.id, row.attempts],
  );
  return (done.rowCount ?? 0) > 0;
}

async function markFailed(row: OutboxRow): Promise<"retry" | "failed" | "superseded"> {
  // Backoff 30 s, 60 s, 2 min ... capped at 15 min. The lease already put next_attempt_at two minutes out;
  // a failure only ever brings it forward or leaves it, never pushes a row past its backoff.
  const done = await pool.query<{ status: string }>(
    `UPDATE public.notification_outbox
        SET status = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'pending' END,
            next_attempt_at = now() + make_interval(secs => LEAST(30 * power(2, attempts - 1), 900))
      WHERE id = $1 AND attempts = $2 AND status = 'pending'
      RETURNING status`,
    [row.id, row.attempts, MAX_ATTEMPTS],
  );
  if (!done.rows[0]) return "superseded";
  return done.rows[0].status === "failed" ? "failed" : "retry";
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("send timed out")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

// Nothing to prepare, nothing to announce: the batch's lines were all cancelled before it closed. Read now,
// not when the batch closed, so a line committed at the last moment still counts.
async function nothingToAnnounce(row: OutboxRow): Promise<boolean> {
  if (row.kind !== "batch_ready") return false;
  const live = await pool.query(
    `SELECT 1 FROM public.order_items WHERE batch_id = $1 AND business_id = $2 AND status <> 'cancelled' LIMIT 1`,
    [row.payload.batch_id, row.business_id],
  );
  return live.rows.length === 0;
}

const broadcast: Sender = async (row) => {
  await pool.query(`SELECT pg_notify('station_events', $1)`, [
    JSON.stringify({ id: row.dedupe_key, kind: row.kind, business_id: row.business_id, station: row.station, ...row.payload }),
  ]);
};

// The screens' channel: a signal with ids only, which an open station screen answers by asking the
// server what is new. The row's dedupe_key rides along as the event id the screen deduplicates by.
export const sendToScreens: Sender = async (row) => {
  if (await nothingToAnnounce(row)) return;
  await broadcast(row);
};

// Everything a row is announced on: the open screens first (they carry the bell), then the phones with
// notifications on (phase 8b), best effort. A push that needs another try makes the row retry, which
// signals the screens again; they hide the second signal by the event id.
export const sendEverywhere: Sender = async (row) => {
  if (await nothingToAnnounce(row)) return;
  await broadcast(row);
  await pushOutboxRow(row);
};

export async function deliverOutbox(send: Sender = sendEverywhere): Promise<OutboxResult> {
  const rows = await claimOutbox();
  const result: OutboxResult = { claimed: rows.length, sent: 0, retried: 0, failed: 0 };
  for (const row of rows) {
    try {
      await withTimeout(send(row), SEND_TIMEOUT_MS);
    } catch (error) {
      console.error(`[outbox] ${row.kind} ${row.dedupe_key} failed (try ${row.attempts}):`, error);
      const outcome = await markFailed(row);
      if (outcome === "retry") result.retried++;
      else if (outcome === "failed") result.failed++;
      continue;
    }
    if (await markSent(row)) result.sent++;
  }
  return result;
}
