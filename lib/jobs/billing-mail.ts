// lib/jobs/billing-mail.ts
// Sends the billing e-mails that are queued in `billing_notices` (docs/plans/subscription-plans.md, section 11). The once-a-minute
// tick calls it. A row is claimed with a lease before it is sent, like the invitations (lib/auth/invite-delivery.ts), so two
// overlapping runs never send the same one; one that fails is tried again with a growing wait.
//
// OFF BY DEFAULT. Nothing is sent until BILLING_EMAILS_ENABLED=true, which waits for our new sender address, and never while our
// own details are missing: an owner could not know where to pay. Meanwhile the e-mails are queued as usual and dropped after
// 3 days, on or off, so switching it on never sends old news.
import { query } from "@/lib/db";
import { billingMail, sendBillingMail, type QueuedNotice } from "@/lib/email/billing";
import { log } from "@/lib/log";
import { getRestaurantBilling } from "@/lib/plans/billing-read";
import { missingCompanyDetails } from "@/lib/plans/company";
import { isEnforced } from "@/lib/plans/enforced";

const MAX_ATTEMPTS = 8;
const LEASE_SECONDS = 120;

export interface BillingMailResult {
  sent: number;
  failed: number;
  /** Too old, or no longer true. */
  dropped: number;
}

const mailIsOn = (): boolean => process.env.BILLING_EMAILS_ENABLED === "true" && missingCompanyDetails().length === 0;

export async function deliverBillingMail(now: Date = new Date(), limit = 10): Promise<BillingMailResult> {
  const result: BillingMailResult = { sent: 0, failed: 0, dropped: 0 };
  const old = await query<{ id: string }>(
    `UPDATE public.billing_notices SET dropped_at = now()
      WHERE sent_at IS NULL AND dropped_at IS NULL AND created_at < now() - interval '3 days' AND (lease_until IS NULL OR lease_until < now())
      RETURNING id`,
  );
  result.dropped = old.length;
  if (!mailIsOn()) return result;

  const claimed = await query<QueuedNotice & { id: string; businessId: string; attempts: number }>(
    `UPDATE public.billing_notices
        SET attempts = attempts + 1, lease_until = now() + make_interval(secs => $2)
      WHERE id IN (SELECT id FROM public.billing_notices
                    WHERE sent_at IS NULL AND dropped_at IS NULL AND attempts < $3 AND next_attempt_at <= now() AND (lease_until IS NULL OR lease_until < now())
                    ORDER BY next_attempt_at
                    LIMIT $1
                      FOR UPDATE SKIP LOCKED)
      RETURNING id, business_id AS "businessId", kind, to_char(for_paid_until, 'YYYY-MM-DD') AS "paidUntil", invoice_id AS "invoiceId",
                payment_id AS "paymentId", attempts`,
    [limit, LEASE_SECONDS, MAX_ATTEMPTS],
  );

  for (const notice of claimed) {
    let outcome: { success: boolean; error?: string };
    try {
      const billing = await getRestaurantBilling(notice.businessId, now);
      const mail = billing && billingMail(notice, billing, isEnforced());
      const to = mail?.to === "us" ? process.env.SUPPORT_EMAIL : billing?.restaurant.email;
      if (!mail || !to) {
        await query(`UPDATE public.billing_notices SET dropped_at = now() WHERE id = $1`, [notice.id]);
        result.dropped++;
        continue;
      }
      outcome = await sendBillingMail(to, mail);
    } catch (error) {
      outcome = { success: false, error: (error as Error).message };
    }
    if (outcome.success) {
      await query(`UPDATE public.billing_notices SET sent_at = now(), lease_until = NULL WHERE id = $1`, [notice.id]);
      result.sent++;
    } else {
      const wait = Math.min(60 * 2 ** (notice.attempts - 1), 3600); // 1, 2, 4 ... minutes, at most an hour
      await query(`UPDATE public.billing_notices SET lease_until = NULL, next_attempt_at = now() + make_interval(secs => $2) WHERE id = $1`, [notice.id, wait]);
      log.warn("a billing e-mail was not sent", { businessId: notice.businessId, kind: notice.kind, attempts: notice.attempts, reason: outcome.error });
      result.failed++;
    }
  }
  return result;
}
