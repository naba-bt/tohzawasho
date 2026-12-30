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
import { deliverBillingMail, type BillingMailResult } from "@/lib/jobs/billing-mail";
import { runDailyHousekeeping, type Housekeeping } from "@/lib/jobs/housekeeping";
import { deliverOutbox, type OutboxResult } from "@/lib/jobs/outbox";
import { deliverInvites, type InviteDeliveryResult } from "@/lib/auth/invite-delivery";
import { log } from "@/lib/log";
import { sweepExpiredSessions } from "@/lib/sessions/service";

// An arbitrary constant that names this lock; hashtext keeps it a bigint without a magic number.
const TICK_LOCK = "tohzawasho:tick";

export type TickResult =
  | { ran: false }
  | {
      ran: true;
      closedSessions: number;
      expiredRequests: number;
      closedBatches: number;
      finishedBatches: number;
      pruned: { outbox: number; batches: number; waiterCalls: number };
      expiredWaiterCalls: number;
      // the jobs that run once a day, and what they did when they were due (null otherwise)
      housekeeping: Housekeeping;
      outbox: OutboxResult;
      inviteMail: InviteDeliveryResult;
      billingMail: BillingMailResult;
    };

export async function runTick(): Promise<TickResult> {
  const swept = await withTransaction(async (db) => {
    const lock = await db.query<{ got: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS got`, [TICK_LOCK]);
    if (!lock.rows[0]?.got) return null;
    const sessions = await sweepExpiredSessions(db);
    // Batches whose window ran out and no new line came to close them. Decided by one SQL statement, so a
    // second instance, or a line arriving at the same moment, cannot close the same batch twice.
    const batches = await db.query<{ closed: number }>(`SELECT public.close_due_batches() AS closed`);
    // Closed batches whose lines are all ready or served become history, and history past its retention
    // (7 days; 30 for an announcement that never got through) is deleted, a bounded amount per tick.
    const finished = await db.query<{ finished: number }>(`SELECT public.finish_done_batches() AS finished`);
    const pruned = await db.query<{ outbox_rows: number; batches: number }>(`SELECT * FROM public.prune_batch_history()`);
    // Calls to a waiter nobody answered in time end, and history older than 7 days goes (038).
    const calls = await db.query<{ expired: number; pruned: number }>(
      `SELECT public.expire_waiter_calls() AS expired, public.prune_waiter_calls() AS pruned`,
    );
    return {
      sessions,
      closedBatches: batches.rows[0].closed,
      finishedBatches: finished.rows[0].finished,
      pruned: { outbox: pruned.rows[0].outbox_rows, batches: pruned.rows[0].batches, waiterCalls: calls.rows[0].pruned },
      expiredWaiterCalls: calls.rows[0].expired,
    };
  });
  if (!swept) return { ran: false };
  // Once a day, decided in SQL (031): clearing expired sign-in data. After the lock, like the sends below.
  const housekeeping = await runDailyHousekeeping();
  // After the lock: the sends wait on the network and must not hold a transaction or the tick lock.
  const outbox = await deliverOutbox();
  const inviteMail = await deliverInvites().catch((error) => {
    // a mail problem must not stop the rest of the tick; the rows stay queued and the next tick tries again
    console.error("[tick] invite mail failed:", (error as Error).message);
    return { sent: 0, failed: 0, dropped: 0, pruned: 0 };
  });
  const billingMail = await deliverBillingMail().catch((error) => {
    log.error("billing mail failed; it will be tried again", { error });
    return { sent: 0, failed: 0, dropped: 0 };
  });
  return {
    ran: true,
    closedSessions: swept.sessions.closed,
    expiredRequests: swept.sessions.expiredRequests,
    closedBatches: swept.closedBatches,
    finishedBatches: swept.finishedBatches,
    pruned: swept.pruned,
    expiredWaiterCalls: swept.expiredWaiterCalls,
    housekeeping,
    outbox,
    inviteMail,
    billingMail,
  };
}
