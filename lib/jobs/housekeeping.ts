// Jobs the tick runs once a day, not once a minute (plan 14.8; migration 031). Whether one is due is decided in
// SQL (claim_housekeeping), so two ticks, or two server instances, never both run it, and a restart does not
// make it run again or forget it. A job that fails gives its claim back, so the next tick tries again.

import { pool } from "@/lib/db";
import { pruneStaleAuthData } from "@/lib/auth/session";
import { AUDIT_RETENTION } from "@/lib/audit/record";
import { BILLING_JOB, billTheDay, claimBillingDay, type BillingDay } from "@/lib/jobs/billing";
import { log } from "@/lib/log";

export const AUTH_CLEANUP_EVERY = "24 hours";
export const AUDIT_PRUNE_EVERY = "24 hours";
/** Rows deleted per batch, and how long one run keeps going between batches (plan section 10). A batch size, not a daily ceiling. */
export const AUDIT_PRUNE_BATCH = 5000;
export const AUDIT_PRUNE_BUDGET_MS = 5000;

export type AuthCleanup = { sessions: number; attempts: number; resetTokens: number };

/** True for exactly one caller per interval. */
export async function claimHousekeeping(job: string, every: string): Promise<boolean> {
  const { rows } = await pool.query<{ claimed: boolean }>(`SELECT public.claim_housekeeping($1, $2::interval) AS claimed`, [job, every]);
  return rows[0].claimed;
}

async function giveBack(job: string): Promise<void> {
  await pool.query(`UPDATE public.housekeeping_runs SET last_run = 'epoch' WHERE job = $1`, [job]);
}

/**
 * Clears what only needs clearing now and then: expired sign-in sessions, old login-throttling rows, and
 * password-reset tokens that expired or were used. None of it is read once expired (the checks look at the time),
 * so this is about not keeping it forever. The same work the cleanup endpoint does, which nothing called.
 */
export async function runAuthCleanup(): Promise<AuthCleanup> {
  const pruned = await pruneStaleAuthData();
  const tokens = await pool.query(`DELETE FROM public.password_reset_tokens WHERE expires_at < now() OR used RETURNING 1`);
  return { ...pruned, resetTokens: tokens.rowCount ?? 0 };
}

export type AuditPrune = {
  /** Rows deleted in this run. */
  deleted: number;
  batches: number;
  /** Expired rows are still there (the budget ran out): the claim was given back so the next tick continues. */
  backlog: boolean;
  /** The oldest row that is past its retention and still here (ISO), or null. */
  oldestExpiredAt: string | null;
  /** The backlog has outlived a whole day: the job is not keeping up, and it says so in the logs. */
  overdue: boolean;
};

/**
 * Deletes audit rows past their retention (24 months for `audit`, 90 days for `security`), at most `batch` rows at a time, each
 * batch in its own transaction through prune_audit_log (the only way rows leave the table), until none are left or the time budget
 * is spent. Reports whether expired rows remain, so the caller can keep the daily claim only once the backlog is drained.
 */
export async function pruneAuditLog(options: { batch?: number; budgetMs?: number; now?: () => number } = {}): Promise<AuditPrune> {
  const batch = options.batch ?? AUDIT_PRUNE_BATCH;
  const budget = options.budgetMs ?? AUDIT_PRUNE_BUDGET_MS;
  const now = options.now ?? Date.now;
  const started = now();
  let deleted = 0;
  let batches = 0;
  for (;;) {
    const { rows } = await pool.query<{ n: number }>(`SELECT public.prune_audit_log($1, $2, $3) AS n`, [
      AUDIT_RETENTION.auditMonths,
      AUDIT_RETENTION.securityDays,
      batch,
    ]);
    const n = rows[0].n;
    batches += 1;
    deleted += n;
    if (n < batch) break; // a short batch: nothing expired is left
    if (now() - started >= budget) break;
  }
  // "Overdue": something has been past its retention for more than a day, so the daily job is not keeping up.
  const { rows } = await pool.query<{ oldest: string | null; overdue: boolean }>(
    // The oldest row of each category, read through (category, at): never a scan of the live rows.
    `WITH oldest AS (
       SELECT (SELECT min(at) FROM public.audit_log WHERE category = 'audit' AND at < now() - make_interval(months => $1)) AS audit_at,
              (SELECT min(at) FROM public.audit_log WHERE category = 'security' AND at < now() - make_interval(days => $2)) AS security_at
     )
     SELECT least(audit_at, security_at) AS oldest,
            coalesce(audit_at < now() - make_interval(months => $1) - interval '1 day', false)
              OR coalesce(security_at < now() - make_interval(days => $2) - interval '1 day', false) AS overdue
       FROM oldest`,
    [AUDIT_RETENTION.auditMonths, AUDIT_RETENTION.securityDays],
  );
  const oldestExpiredAt = rows[0].oldest ? new Date(rows[0].oldest).toISOString() : null;
  const overdue = rows[0].overdue;
  return { deleted, batches, backlog: oldestExpiredAt !== null, oldestExpiredAt, overdue };
}

export type Housekeeping = { authCleanup: AuthCleanup | null; auditPrune: AuditPrune | null; billing: BillingDay | null };

/** The daily jobs that are due, run now. A failing job is logged and tried again on the next tick. */
export async function runDailyHousekeeping(now: Date = new Date()): Promise<Housekeeping> {
  const result: Housekeeping = { authCleanup: null, auditPrune: null, billing: null };
  if (await claimHousekeeping("auth_cleanup", AUTH_CLEANUP_EVERY)) {
    try {
      result.authCleanup = await runAuthCleanup();
    } catch (error) {
      console.error("[tick] the daily sign-in cleanup failed; it will be tried again:", error);
      await giveBack("auth_cleanup");
    }
  }
  if (await claimHousekeeping("audit_prune", AUDIT_PRUNE_EVERY)) {
    try {
      result.auditPrune = await pruneAuditLog();
      // Held for the day only once nothing past its retention is left; otherwise the next tick carries on.
      if (result.auditPrune.backlog) await giveBack("audit_prune");
      const { deleted, batches, backlog, oldestExpiredAt, overdue } = result.auditPrune;
      (overdue ? log.error : log.info)("audit_prune", { deleted, batches, backlog, oldestExpiredAt });
    } catch (error) {
      log.error("audit_prune failed; it will be tried again", { error });
      await giveBack("audit_prune");
    }
  }
  // Once per billing day, which starts at 04:00 in Bhutan, and not 24 hours after the last time like the others.
  if (await claimBillingDay(now)) {
    try {
      result.billing = await billTheDay(now);
      if (result.billing.failed > 0) await giveBack(BILLING_JOB);
    } catch (error) {
      log.error("billing_day failed; it will be tried again", { error });
      await giveBack(BILLING_JOB);
    }
  }
  return result;
}
