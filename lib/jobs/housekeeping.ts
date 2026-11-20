// Jobs the tick runs once a day, not once a minute (plan 14.8; migration 031). Whether one is due is decided in
// SQL (claim_housekeeping), so two ticks, or two server instances, never both run it, and a restart does not
// make it run again or forget it. A job that fails gives its claim back, so the next tick tries again.

import { pool } from "@/lib/db";
import { pruneStaleAuthData } from "@/lib/auth/session";

export const AUTH_CLEANUP_EVERY = "24 hours";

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

export type Housekeeping = { authCleanup: AuthCleanup | null };

/** The daily jobs that are due, run now. A failing job is logged and tried again on the next tick. */
export async function runDailyHousekeeping(): Promise<Housekeeping> {
  const result: Housekeeping = { authCleanup: null };
  if (await claimHousekeeping("auth_cleanup", AUTH_CLEANUP_EVERY)) {
    try {
      result.authCleanup = await runAuthCleanup();
    } catch (error) {
      console.error("[tick] the daily sign-in cleanup failed; it will be tried again:", error);
      await giveBack("auth_cleanup");
    }
  }
  return result;
}
