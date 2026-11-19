// The once-a-minute job runner (plan 14.8). Database timestamps decide what is due; nothing runs when
// no request arrives, so a timer on the server calls the tick endpoint. Every job here is idempotent and
// decided in SQL, so a missed or repeated tick changes nothing a person can see: reads check expiry
// themselves, the tick only makes the stored state agree.
//
// Two ticks must not do the same work at once. A transaction-level advisory lock elects one (a
// session-level lock on a pooled connection can leak or be released from another connection); the loser
// skips and the next tick tries again. Everything under the lock is database work only: nothing that
// waits on the network (push, the outbox) runs inside it, so the outbox is delivered after the lock is
// released. That is safe on its own: the worker claims each row with a lease, so two overlapping
// deliveries never take the same row.

import { withTransaction } from "@/lib/db";
import { deliverOutbox, type OutboxResult } from "@/lib/jobs/outbox";
import { sweepExpiredSessions } from "@/lib/sessions/service";

// An arbitrary constant that names this lock; hashtext keeps it a bigint without a magic number.
const TICK_LOCK = "tohzawasho:tick";

export type TickResult =
  | { ran: false }
  | { ran: true; closedSessions: number; expiredRequests: number; closedBatches: number; outbox: OutboxResult };

export async function runTick(): Promise<TickResult> {
  const swept = await withTransaction(async (db) => {
    const lock = await db.query<{ got: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS got`, [TICK_LOCK]);
    if (!lock.rows[0]?.got) return null;
    const sessions = await sweepExpiredSessions(db);
    // Batches whose window ran out and no new line came to close them. Decided by one SQL statement, so a
    // second instance, or a line arriving at the same moment, cannot close the same batch twice.
    const batches = await db.query<{ closed: number }>(`SELECT public.close_due_batches() AS closed`);
    return { sessions, closedBatches: batches.rows[0].closed };
  });
  if (!swept) return { ran: false };
  // After the lock: the sends wait on the network and must not hold a transaction or the tick lock.
  const outbox = await deliverOutbox();
  return {
    ran: true,
    closedSessions: swept.sessions.closed,
    expiredRequests: swept.sessions.expiredRequests,
    closedBatches: swept.closedBatches,
    outbox,
  };
}
