// lib/plans/notices.ts
// Puts a billing e-mail in the queue, `billing_notices` (docs/plans/subscription-plans.md, section 11), in the same transaction as
// the change it tells about. lib/jobs/billing-mail.ts sends it later, and only if it is still true by then.
//
// The table allows one of each reminder per period, one notice per invoice and one per payment. A second one is left out without
// an error, so a notice can never stop a payment.
import type { Day } from "@/lib/plans/days";

type NoticeDb = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

export type Notice =
  /** About the paid days that end on `paidUntil`. `change_requested` goes to us, the others to the owner. */
  | { kind: "due_soon" | "plan_ended" | "access_stopped" | "change_requested"; paidUntil: Day }
  | { kind: "invoice_issued"; invoiceId: string }
  | { kind: "payment_received"; paymentId: string };

export async function queueNotice(db: NoticeDb, businessId: string, notice: Notice): Promise<void> {
  // An owner may change their mind several times in a row: one message to us says what they chose in the end.
  const waiting = notice.kind === "change_requested"
    ? `WHERE NOT EXISTS (SELECT 1 FROM public.billing_notices WHERE business_id = $1 AND kind = $2 AND sent_at IS NULL AND dropped_at IS NULL)`
    : "";
  await db.query(
    `INSERT INTO public.billing_notices (business_id, kind, for_paid_until, invoice_id, payment_id)
     SELECT $1::uuid, $2::text, $3::date, $4::uuid, $5::uuid ${waiting}
     ON CONFLICT DO NOTHING`,
    [
      businessId,
      notice.kind,
      "paidUntil" in notice ? notice.paidUntil : null,
      "invoiceId" in notice ? notice.invoiceId : null,
      "paymentId" in notice ? notice.paymentId : null,
    ],
  );
}
