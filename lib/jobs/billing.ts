// lib/jobs/billing.ts
// The daily billing job (docs/plans/subscription-plans.md, 12.8): issues the renewal invoices that are due and queues the
// reminders; once the plans are enforced it also starts the changes of plan whose day has come and signs out the staff of
// restaurants whose access has ended. What happens to one restaurant is decided in lib/plans/billing.ts (runBillingDay).
//
// Nothing depends on it running on time: what a restaurant may use is worked out from the dates each time it is asked. Running
// it twice changes nothing, and a day it missed is caught up by the next run.
import { revalidateTag } from "next/cache";
import { systemAuditContext } from "@/lib/audit/envelope";
import { pool } from "@/lib/db";
import { log } from "@/lib/log";
import { invalidateAvailability } from "@/lib/menu/availability";
import { restaurantsToBill, runBillingDay } from "@/lib/plans/billing";
import { missingCompanyDetails } from "@/lib/plans/company";

const BILLING_JOB = "billing_day";
/** There while a day's work is not finished: when it was last tried. */
const RETRY_JOB = "billing_day_retry";
const RETRY_EVERY = "1 hour";

export interface BillingDay {
  /** Restaurants looked at: the paid days end soon or have ended, or a change of plan has come. */
  restaurants: number;
  invoices: number;
  /** Renewals that are due but were not issued, because our own details are still missing on the invoice. */
  held: number;
  expired: number;
  changesStarted: number;
  failed: number;
}

/** True for exactly one caller per billing day, which starts at 04:00 in Bhutan. */
export async function claimBillingDay(now: Date): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO public.housekeeping_runs (job, last_run) VALUES ($1, $2)
     ON CONFLICT (job) DO UPDATE SET last_run = excluded.last_run
       WHERE public.billing_today(housekeeping_runs.last_run) < public.billing_today(excluded.last_run)`,
    [BILLING_JOB, now],
  );
  return rowCount === 1;
}

/** True for exactly one caller an hour, while a day's work is not finished. */
async function claimRetry(now: Date): Promise<boolean> {
  const { rowCount } = await pool.query(`UPDATE public.housekeeping_runs SET last_run = $2 WHERE job = $1 AND last_run <= $2::timestamptz - $3::interval`, [
    RETRY_JOB, now, RETRY_EVERY,
  ]);
  return rowCount === 1;
}

/**
 * The day's work, when it is due; null when it is not. Work that failed, or that a restart cut off, is tried again every hour and
 * not every minute: a restaurant that fails each time must not fill the log.
 */
export async function billTheDayIfDue(now: Date): Promise<BillingDay | null> {
  if (!(await claimBillingDay(now)) && !(await claimRetry(now))) return null;
  await pool.query(`INSERT INTO public.housekeeping_runs (job, last_run) VALUES ($1, $2) ON CONFLICT (job) DO UPDATE SET last_run = excluded.last_run`, [RETRY_JOB, now]);
  const day = await billTheDay(now);
  if (day.failed === 0) await pool.query(`DELETE FROM public.housekeeping_runs WHERE job = $1`, [RETRY_JOB]);
  return day;
}

/** One restaurant that fails is logged and does not stop the others. */
export async function billTheDay(now: Date = new Date()): Promise<BillingDay> {
  // An invoice that does not say who we are or where to pay is never sent out by itself.
  const mayInvoice = missingCompanyDetails().length === 0;
  const audit = systemAuditContext("daily billing");
  const day: BillingDay = { restaurants: 0, invoices: 0, held: 0, expired: 0, changesStarted: 0, failed: 0 };

  for (const { businessId, suspended } of await restaurantsToBill(now)) {
    day.restaurants += 1;
    try {
      const result = await runBillingDay({ businessId, suspended, mayInvoice }, audit, now);
      if (!result.ok) throw new Error(result.error);
      if (result.invoice === "issued") day.invoices += 1;
      if (result.invoice === "held") day.held += 1;
      if (result.expired) day.expired += 1;
      if (result.changeStarted) day.changesStarted += 1;
      if (result.expired || result.changeStarted) {
        // Guests see within seconds what the restaurant has now.
        revalidateTag(`menu-${businessId}`, { expire: 0 });
        invalidateAvailability(businessId);
      }
    } catch (error) {
      day.failed += 1;
      log.error("billing_day failed for a restaurant; it will be tried again", { businessId, error });
    }
  }
  log.info("billing_day", { ...day });
  return day;
}
