// The once-a-minute job runner (plan 14.8). Database timestamps decide what is due; nothing runs when
// no request arrives, so a timer on the server calls the tick endpoint. Every job here is idempotent and
// decided in SQL, so a missed or repeated tick changes nothing a person can see: reads check expiry
// themselves, the tick only makes the stored state agree.
//
// Two ticks must not do the same work at once. A transaction-level advisory lock elects one (a
// session-level lock on a pooled connection can leak or be released from another connection); the loser
// skips and the next tick tries again. Everything under the lock is database work only: nothing that
// waits on the network (push, the outbox) runs inside it.

import { withTransaction } from "@/lib/db";
import { sweepExpiredSessions } from "@/lib/sessions/service";

// An arbitrary constant that names this lock; hashtext keeps it a bigint without a magic number.
const TICK_LOCK = "tohzawasho:tick";

export type TickResult =
  | { ran: false }
  | { ran: true; closedSessions: number; expiredRequests: number };

export async function runTick(): Promise<TickResult> {
  return withTransaction(async (db): Promise<TickResult> => {
    const lock = await db.query<{ got: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS got`, [TICK_LOCK]);
    if (!lock.rows[0]?.got) return { ran: false };
    const swept = await sweepExpiredSessions(db);
    return { ran: true, closedSessions: swept.closed, expiredRequests: swept.expiredRequests };
  });
}
