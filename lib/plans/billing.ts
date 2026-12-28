// lib/plans/billing.ts
// Every change to a restaurant's subscription, its invoices and its payments (docs/plans/subscription-plans.md, sections 6, 7 and
// 12.10). What each change does is decided by the pure rules in lib/plans/invoicing.ts; this file runs them.
//
// ONE WAY IN. Each change is one transaction that locks the subscription row FIRST and only then touches invoices, payments or
// staff sessions. Taking money for an order locks the same row first too (lib/auth/entitlement.ts), so the two wait for each
// other and never cross. The change, its invoices and its audit records are saved together or not at all.
//
// The caller checks who may do it, and afterwards drops the restaurant's cached pages (lib/actions/billing/actions.ts).
import type { PoolClient } from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit } from "@/lib/audit/record";
import { pool, queryOne, withTransaction } from "@/lib/db";
import { addDays, daysCovered, type Day } from "@/lib/plans/days";
import { isEnforced } from "@/lib/plans/enforced";
import {
  afterPayment,
  afterReversal,
  closedTooLong,
  nextChoice,
  paymentProblem,
  renewalDraft,
  replacementFor,
  sameInvoice,
  upgradeDraft,
  withPaidUntil,
  type BeforePayment,
  type InvoiceDraft,
  type InvoiceKind,
  type IssuedInvoice,
  type PlanChoice,
  type ShownInvoice,
  type UpgradeRefusal,
} from "@/lib/plans/invoicing";
import { queueNotice } from "@/lib/plans/notices";
import {
  billingToday,
  dueSoonFrom,
  effectivePlan,
  firstExpiredDay,
  isOpenEnded,
  subscriptionState,
  withChangeStarted,
  type Subscription,
} from "@/lib/plans/state";
import { SUBSCRIPTION_COLUMNS } from "@/lib/plans/subscription";
import { choiceText, dayText, daysText, nu, PLAN_NAMES } from "@/lib/plans/words";

export type BillingResult<T extends object = object> = ({ ok: true; businessId: string } & T) | { ok: false; error: string };

/** Money that arrived, as the person recording it read it from the bank or the receipt book. */
export interface ReceivedPayment {
  paidOn: Day;
  method: string;
  journalNumber: string | null;
  amount: number;
  note: string | null;
}

/** Thrown inside a change to stop it: everything done so far rolls back, and the person reads the message. */
class Refused extends Error {}
function refuse(message: string): never {
  throw new Refused(message);
}

interface Change {
  db: PoolClient;
  audit: AuditContext;
  businessId: string;
  restaurant: string | null;
  now: Date;
  today: Day;
  /** The subscription as it was read. */
  stored: Subscription;
  /** The subscription as the change leaves it; saved at the end. */
  sub: Subscription;
}

interface Invoice extends IssuedInvoice {
  id: string;
  number: string;
  business_id: string;
  status: "unpaid" | "paid" | "void";
}

const INVOICE_COLUMNS = `id, number, business_id, kind, plan, period, to_char(covers_from, 'YYYY-MM-DD') AS covers_from,
  to_char(covers_to, 'YYYY-MM-DD') AS covers_to, continues_period, to_char(priced_paid_until, 'YYYY-MM-DD') AS priced_paid_until,
  amount, credit, total, status, to_char(public.billing_today(issued_at), 'YYYY-MM-DD') AS issued_on`;

/** The first invoice after a trial is a renewal like the others: at most one of the two is ever open. */
const RENEWALS: readonly InvoiceKind[] = ["trial_end", "renewal"];
/** Priced against the paid days, so of no use once those move. */
const PRICED_BY_PERIOD: readonly InvoiceKind[] = [...RENEWALS, "upgrade"];

const NOT_FOUND = { restaurant: "Restaurant not found", invoice: "Invoice not found", payment: "Payment not found", extension: "Change not found" };
const LOCK_TIMEOUT = "55P03";

/** One change: lock the subscription, do the work, save what it left. See ONE WAY IN above. */
async function change<T extends object>(
  businessId: string | null,
  audit: AuditContext,
  now: Date,
  work: (tx: Change) => Promise<T>,
  notFound: string = NOT_FOUND.restaurant,
): Promise<BillingResult<T>> {
  if (businessId === null) return { ok: false, error: notFound };
  try {
    return await withTransaction(async (db): Promise<BillingResult<T>> => {
      const { rows } = await db.query<Subscription>(
        `SELECT ${SUBSCRIPTION_COLUMNS} FROM public.subscriptions WHERE business_id = $1 FOR UPDATE`,
        [businessId],
      );
      if (!rows[0]) refuse(NOT_FOUND.restaurant);
      const named = await db.query<{ name: string | null }>(
        `SELECT p.business_name AS name FROM public.business_information b JOIN public.user_profiles p ON p.id = b.user_id WHERE b.id = $1`,
        [businessId],
      );
      const today = billingToday(now);
      const tx: Change = { db, audit, businessId, restaurant: named.rows[0]?.name ?? null, now, today, stored: rows[0], sub: withChangeStarted(rows[0], today) };
      const started = tx.sub;
      const result = await work(tx);
      if (tx.sub !== rows[0]) await saveSubscription(tx, [rows[0], started]);
      return { ok: true, businessId, ...result };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, error: error.message };
    if ((error as { code?: string }).code === LOCK_TIMEOUT) return { ok: false, error: "This restaurant's account is busy. Please try again." };
    throw error;
  }
}

/** Writes the subscription down, records each change of plan it went through, and ends the staff's sessions when they have no plan. */
async function saveSubscription(tx: Change, before: readonly Subscription[]): Promise<void> {
  const { sub } = tx;
  await tx.db.query(
    `UPDATE public.subscriptions
        SET plan = $2, period = $3, paid_until = $4, trial_ends_on = $5, pending_plan = $6, pending_period = $7, pending_from = $8,
            cancelled_at = $9, basic_since = $10, renewal_day = $11, updated_at = now()
      WHERE business_id = $1`,
    [
      tx.businessId, sub.plan, sub.period, sub.paid_until, sub.trial_ends_on, sub.pending_plan, sub.pending_period, sub.pending_from,
      sub.cancelled_at, sub.basic_since, sub.renewal_day,
    ],
  );
  const steps = [...before, sub];
  for (let i = 1; i < steps.length; i++) {
    if (steps[i].plan === steps[i - 1].plan) continue;
    await recordAudit(tx.db, tx.audit, {
      action: "subscription.plan.change",
      businessId: tx.businessId,
      target: { type: "restaurant", id: tx.businessId, label: tx.restaurant },
      changes: { plan: { from: steps[i - 1].plan, to: steps[i].plan } },
    });
  }
  // Staff accounts are part of Premium. The sign-in check refuses them anyway; this ends what is still open.
  if (isEnforced() && effectivePlan(sub, tx.today) !== "premium") await endStaffSessions(tx);
}

const endStaffSessions = (tx: Change) =>
  tx.db.query(`DELETE FROM public.sessions WHERE user_id IN (SELECT id FROM public.user_profiles WHERE employer_business_id = $1)`, [tx.businessId]);

// --- the steps the changes are made of -------------------------------------------------------------------------------

async function openInvoices(tx: Change, kinds: readonly InvoiceKind[]): Promise<Invoice[]> {
  const { rows } = await tx.db.query<Invoice>(
    `SELECT ${INVOICE_COLUMNS} FROM public.subscription_invoices
      WHERE business_id = $1 AND status = 'unpaid' AND kind = ANY($2::text[]) ORDER BY issued_at, number FOR UPDATE`,
    [tx.businessId, kinds],
  );
  return rows;
}

const openRenewal = async (tx: Change): Promise<Invoice | undefined> => (await openInvoices(tx, RENEWALS))[0];

/** The invoice, held for this change, and still to be paid. */
async function unpaidInvoice(tx: Change, invoiceId: string): Promise<Invoice> {
  const { rows } = await tx.db.query<Invoice>(
    `SELECT ${INVOICE_COLUMNS} FROM public.subscription_invoices WHERE id = $1 AND business_id = $2 FOR UPDATE`,
    [invoiceId, tx.businessId],
  );
  const invoice = rows[0];
  if (!invoice) return refuse(NOT_FOUND.invoice);
  if (invoice.status === "paid") refuse(`${invoice.number} is already paid`);
  if (invoice.status === "void") refuse(`${invoice.number} was cancelled and can no longer be paid`);
  return invoice;
}

/**
 * Only the invoice that was confirmed may be issued. Somebody else may have changed the plan or the dates while the dialog was
 * open, so what it showed is compared with what the rules give now, under the lock.
 */
function refuseUnlessShown(draft: InvoiceDraft, shown: ShownInvoice): void {
  if (sameInvoice(draft, shown)) return;
  refuse(`This has changed. The invoice would now be for ${choiceText(draft)}, ${daysText(draft.covers_from, draft.covers_to)}: ${nu(draft.total)}. Close this and look again.`);
}

/**
 * Issues an invoice under the next number of the year. The counter is held until the end, so a failure gives the number back. The
 * owner gets an e-mail about it, unless `reminded`: the reminder that is queued with it already names it.
 */
async function issue(tx: Change, draft: InvoiceDraft, extra: { description?: string; reason?: string; reminded?: boolean } = {}): Promise<Invoice> {
  const year = Number(tx.today.slice(0, 4));
  const counter = await tx.db.query<{ last_number: number }>(
    `INSERT INTO public.invoice_counters (year, last_number) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_number = invoice_counters.last_number + 1 RETURNING last_number`,
    [year],
  );
  const number = `TZS-${year}-${String(counter.rows[0].last_number).padStart(4, "0")}`;
  const { rows } = await tx.db.query<Invoice>(
    `INSERT INTO public.subscription_invoices (number, business_id, kind, plan, period, covers_from, covers_to, continues_period,
                                               priced_paid_until, amount, credit, total, due_on, issued_at, issued_by, description)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING ${INVOICE_COLUMNS}`,
    [
      number, tx.businessId, draft.kind, draft.plan, draft.period, draft.covers_from, draft.covers_to, draft.continues_period,
      draft.priced_paid_until, draft.amount, draft.credit, draft.total, draft.due_on, tx.now, tx.audit.actorId, extra.description ?? null,
    ],
  );
  await recordAudit(tx.db, tx.audit, {
    action: "subscription.invoice.issue",
    businessId: tx.businessId,
    target: { type: "invoice", id: rows[0].id, label: number },
    changes: { amount: draft.total },
    detail: { kind: draft.kind, plan: draft.plan, period: draft.period, covers_from: draft.covers_from, covers_to: draft.covers_to, reason: extra.reason },
  });
  if (!extra.reminded) await queueNotice(tx.db, tx.businessId, { kind: "invoice_issued", invoiceId: rows[0].id });
  return rows[0];
}

/** Cancels an unpaid invoice. It keeps its number, so the sequence has no gaps. */
async function voidOne(tx: Change, invoice: Invoice, reason: string): Promise<void> {
  await tx.db.query(
    `UPDATE public.subscription_invoices SET status = 'void', void_reason = $2, voided_by = $3, voided_at = $4 WHERE id = $1`,
    [invoice.id, reason, tx.audit.actorId, tx.now],
  );
  await recordAudit(tx.db, tx.audit, {
    action: "subscription.invoice.void",
    businessId: tx.businessId,
    target: { type: "invoice", id: invoice.id, label: invoice.number },
    changes: { amount: invoice.total },
    detail: { reason },
  });
}

/** Records the payment of an invoice that can be paid as it is, and what it does to the subscription. Always the full total. */
async function pay(tx: Change, invoice: Invoice, payment: ReceivedPayment): Promise<void> {
  const before = tx.sub;
  tx.sub = afterPayment(before, invoice, tx.today, tx.now);

  // An upgrade changes what the renewal that is waiting has to cost (section 6.5, check 2). A reversal needs to know both.
  let replaced: Invoice | null = null;
  let reissued: Invoice | null = null;
  const waiting = invoice.kind === "upgrade" ? await openRenewal(tx) : undefined;
  if (waiting) {
    const samePeriod = tx.sub.paid_until === before.paid_until;
    const { plan, period } = nextChoice(tx.sub);
    if (!samePeriod || waiting.plan !== plan || waiting.period !== period) {
      await voidOne(tx, waiting, "The restaurant was upgraded to Premium");
      replaced = waiting;
      // With a new period from today the next renewal is a whole period away, and is issued when it is due.
      if (samePeriod) reissued = await issue(tx, renewalDraft(tx.sub, tx.today));
    }
  }

  // clock_timestamp(), not now(): the order of two changes is the order they got the lock in, not the order they asked for it.
  const recorded = await tx.db.query<{ id: string }>(
    `INSERT INTO public.subscription_payments (invoice_id, paid_on, method, journal_number, amount, note, previous_paid_until, previous_plan,
                                               previous_period, previous_pending_plan, previous_pending_period, previous_pending_from,
                                               previous_cancelled_at, previous_renewal_day, voided_invoice_id, reissued_invoice_id, recorded_by, recorded_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, clock_timestamp()) RETURNING id`,
    [
      invoice.id, payment.paidOn, payment.method, payment.journalNumber, invoice.total, payment.note, before.paid_until, before.plan,
      before.period, before.pending_plan, before.pending_period, before.pending_from, before.cancelled_at, before.renewal_day,
      replaced?.id ?? null, reissued?.id ?? null, tx.audit.actorId,
    ],
  );
  await tx.db.query(`UPDATE public.subscription_invoices SET status = 'paid' WHERE id = $1`, [invoice.id]);
  await queueNotice(tx.db, tx.businessId, { kind: "payment_received", paymentId: recorded.rows[0].id });
  await recordAudit(tx.db, tx.audit, {
    action: "subscription.payment.record",
    businessId: tx.businessId,
    target: { type: "invoice", id: invoice.id, label: invoice.number },
    changes: { amount: invoice.total, method: payment.method, paid_until: { from: before.paid_until, to: tx.sub.paid_until } },
  });
}

/**
 * Pays the invoice with the money that arrived. Only the full total is ever recorded: with less, nothing is, and `missing` says how
 * much is still to come; what was too much is written in the note, to be returned outside the system (sections 6.5 and 7.6).
 */
async function payWithWhatCame(tx: Change, invoice: Invoice, payment: ReceivedPayment): Promise<{ missing: number }> {
  const missing = invoice.total - payment.amount;
  if (missing > 0) return { missing };
  const tooMuch = missing < 0 ? `Received ${nu(payment.amount)}, which is ${nu(-missing)} too much. To be returned.` : null;
  await pay(tx, invoice, { ...payment, note: [payment.note, tooMuch].filter(Boolean).join(" ") || null });
  return { missing: 0 };
}

const notOpenEnded = (sub: Subscription) => {
  if (isOpenEnded(sub)) refuse("This restaurant has no end date yet. Set one first.");
};

/** Why an invoice cannot be paid as it is, in words. */
export const problemText = (sub: Subscription, problem: NonNullable<ReturnType<typeof paymentProblem>>): string =>
  ({
    free: "An invoice for nothing cannot be paid",
    period_changed: "The paid days have changed since this invoice was issued",
    closed_too_long: `This restaurant has been closed since ${dayText(firstExpiredDay(sub))}. The paid period has to start today`,
    change_waiting: `A renewal that is already paid brings ${choiceText(nextChoice(sub))} from ${sub.pending_from ? dayText(sub.pending_from) : "its first day"}`,
  })[problem];

const UPGRADE_REFUSED: Record<UpgradeRefusal, string> = {
  already_premium: "This restaurant already has Premium for all its paid days",
  no_days_left: "There are no paid days left to upgrade",
  change_waiting: "A renewal is already paid and starts later. Upgrade the paid days instead of starting a new period.",
  credit_covers_price: "The unused Basic days are worth more than the new period. Upgrade the paid days instead of starting a new period.",
};

// --- finding the restaurant an invoice, payment or extension belongs to, before its subscription is locked ------------

const businessOf = async (sql: string, id: string): Promise<string | null> => (await queryOne<{ business_id: string }>(sql, [id]))?.business_id ?? null;
const businessOfInvoice = (id: string) => businessOf(`SELECT business_id FROM public.subscription_invoices WHERE id = $1`, id);
const businessOfPayment = (id: string) =>
  businessOf(`SELECT i.business_id FROM public.subscription_payments p JOIN public.subscription_invoices i ON i.id = p.invoice_id WHERE p.id = $1`, id);
const businessOfExtension = (id: string) => businessOf(`SELECT business_id FROM public.subscription_extensions WHERE id = $1`, id);

// --- invoices ----------------------------------------------------------------------------------------------------------

/** Issues the invoice for the next period, or the one that opens the restaurant again. One at a time. */
export async function issueRenewal(
  input: { businessId: string; shown: ShownInvoice },
  audit: AuditContext,
  now: Date = new Date(),
): Promise<BillingResult<{ number: string }>> {
  return change(input.businessId, audit, now, async (tx) => {
    notOpenEnded(tx.sub);
    const open = await openRenewal(tx);
    if (open) refuse(`${open.number} is still open. Record its payment, or cancel it first.`);
    const draft = renewalDraft(tx.sub, tx.today);
    refuseUnlessShown(draft, input.shown);
    return { number: (await issue(tx, draft)).number };
  });
}

/**
 * Issues the invoice that brings Premium before the next renewal. Nothing changes until it is paid, except that a renewal that is
 * waiting is replaced by one for Premium, so the two can be paid together. After the paid days it is a normal Premium renewal.
 *
 * An upgrade invoice that is still open is replaced by one at today's price. Not with `unlessOpen`, for the restaurant itself: they
 * may be paying it right now, and pressing twice must not give them two.
 */
export async function issueUpgrade(
  input: { businessId: string; newPeriod: PlanChoice["period"] | null; shown: ShownInvoice; unlessOpen?: boolean },
  audit: AuditContext,
  now: Date = new Date(),
): Promise<BillingResult<{ number: string }>> {
  return change(input.businessId, audit, now, async (tx) => {
    notOpenEnded(tx.sub);
    const waiting = await openRenewal(tx);
    const earlier = await openInvoices(tx, ["upgrade"]);
    const toPay = input.unlessOpen ? earlier.find((old) => paymentProblem(tx.sub, old, tx.today) === null) : undefined;
    if (toPay) refuse(`${toPay.number} is already waiting to be paid for this upgrade`);
    const period = nextChoice(tx.sub).period;

    const upgrade = upgradeDraft(tx.sub, tx.today, input.newPeriod);
    if (!upgrade.ok && (upgrade.reason !== "no_days_left" || tx.sub.plan === "premium")) return refuse(UPGRADE_REFUSED[upgrade.reason]);
    const draft = upgrade.ok ? upgrade.draft : renewalDraft(tx.sub, tx.today, { plan: "premium", period: input.newPeriod ?? period });
    refuseUnlessShown(draft, input.shown);
    if (waiting && !upgrade.ok && waiting.plan === "premium" && waiting.period === draft.period) refuse(`${waiting.number} is already for Premium`);

    for (const old of earlier) await voidOne(tx, old, "Replaced by a new upgrade invoice");
    if (waiting && !upgrade.ok) await voidOne(tx, waiting, "Premium was chosen instead");
    const { number } = await issue(tx, draft);
    if (waiting && upgrade.ok && draft.continues_period && waiting.plan !== "premium") {
      await voidOne(tx, waiting, "Replaced by a renewal for Premium");
      await issue(tx, renewalDraft(tx.sub, tx.today, { plan: "premium", period }));
    }
    return { number };
  });
}

/** An invoice for something else, in words. Paying it never changes the subscription. */
export async function issueCorrection(
  input: { businessId: string; amount: number; description: string },
  audit: AuditContext,
  now: Date = new Date(),
): Promise<BillingResult<{ number: string }>> {
  return change(input.businessId, audit, now, async (tx) => {
    const { today, sub } = tx;
    const draft: InvoiceDraft = {
      kind: "correction", plan: sub.plan, period: sub.period, covers_from: today, covers_to: today, continues_period: false,
      priced_paid_until: sub.paid_until, amount: input.amount, credit: 0, total: input.amount, due_on: addDays(today, 7),
    };
    return { number: (await issue(tx, draft, { description: input.description })).number };
  });
}

/** Cancels an unpaid invoice. Without the upgrade it came with, a renewal for Premium goes back to what the restaurant is on. */
export async function voidInvoice(input: { invoiceId: string; reason: string }, audit: AuditContext, now: Date = new Date()): Promise<BillingResult> {
  return change(await businessOfInvoice(input.invoiceId), audit, now, async (tx) => {
    const invoice = await unpaidInvoice(tx, input.invoiceId);
    await voidOne(tx, invoice, input.reason);
    const waiting = invoice.kind === "upgrade" ? await openRenewal(tx) : undefined;
    if (waiting && waiting.plan !== nextChoice(tx.sub).plan) {
      await voidOne(tx, waiting, "The upgrade was cancelled");
      await issue(tx, renewalDraft(tx.sub, tx.today));
    }
    return {};
  }, NOT_FOUND.invoice);
}

// --- payments ----------------------------------------------------------------------------------------------------------

/** Records that an invoice was paid, in full. This is what gives a restaurant its days, or Premium. */
export async function recordPayment(
  input: { invoiceId: string; payment: ReceivedPayment },
  audit: AuditContext,
  now: Date = new Date(),
): Promise<BillingResult<{ paidUntil: Day }>> {
  return change(await businessOfInvoice(input.invoiceId), audit, now, async (tx) => {
    const invoice = await unpaidInvoice(tx, input.invoiceId);
    const problem = paymentProblem(tx.sub, invoice, tx.today);
    if (problem) refuse(`${problemText(tx.sub, problem)}.`);
    const { missing } = await payWithWhatCame(tx, invoice, input.payment);
    if (missing > 0) refuse(`Only the full ${nu(invoice.total)} can be recorded. ${nu(missing)} is missing.`);
    return { paidUntil: tx.sub.paid_until };
  }, NOT_FOUND.invoice);
}

/**
 * Replaces an invoice that can no longer be paid by one that can, and records the money that already came for it (sections 6.5
 * and 6.9), all in one transaction. When that is less than the new total the new invoice stays open for the rest, unless the old
 * price is honoured, with a reason.
 */
export async function reissueInvoice(
  input: { invoiceId: string; shown: ShownInvoice; payment: ReceivedPayment | null; honourOldPrice: string | null },
  audit: AuditContext,
  now: Date = new Date(),
): Promise<BillingResult<{ number: string; paid: boolean; missing: number }>> {
  return change(await businessOfInvoice(input.invoiceId), audit, now, async (tx) => {
    const old = await unpaidInvoice(tx, input.invoiceId);
    const problem = paymentProblem(tx.sub, old, tx.today);
    if (!problem) return refuse(`${old.number} can be paid as it is`);
    const draft = replacementFor(tx.sub, old, tx.today);
    if (!draft) return refuse(`${problemText(tx.sub, problem)}. Cancel this invoice instead.`);
    const reason = problem === "closed_too_long" ? "Paid late: replaced by an invoice from today" : "Replaced: the paid days had changed";
    return replaceAndPay(tx, old, draft, { ...input, reason });
  }, NOT_FOUND.invoice);
}

/** Cancels `old`, issues `draft` in its place, and records the money that came for the old one against it. */
async function replaceAndPay(
  tx: Change,
  old: Invoice,
  draft: InvoiceDraft,
  { shown, payment, honourOldPrice, reason }: { shown: ShownInvoice; payment: ReceivedPayment | null; honourOldPrice: string | null; reason: string },
): Promise<{ number: string; paid: boolean; missing: number }> {
  // Only for the same thing at a price that has gone up since; never an upgrade's price for a whole new period.
  if (honourOldPrice && (old.total >= draft.total || (old.kind === "upgrade") !== (draft.kind === "upgrade"))) refuse("The old price cannot be kept for this invoice");
  const terms = honourOldPrice ? { ...draft, amount: old.amount, credit: old.credit, total: old.total } : draft;
  refuseUnlessShown(terms, shown);
  await voidOne(tx, old, reason);
  // An upgrade that came too late becomes a renewal, and there can be only one of those.
  const waiting = RENEWALS.includes(terms.kind) ? await openRenewal(tx) : undefined;
  if (waiting) await voidOne(tx, waiting, "Premium was chosen instead");
  const invoice = await issue(tx, terms, honourOldPrice ? { reason: `Old price kept: ${honourOldPrice}` } : {});
  const { missing } = payment ? await payWithWhatCame(tx, invoice, payment) : { missing: 0 };
  return { number: invoice.number, paid: payment !== null && missing === 0, missing };
}

/** Takes a payment back: the invoice is unpaid again and the subscription is as it was before it (section 7.6). */
export async function reversePayment(input: { paymentId: string; reason: string }, audit: AuditContext, now: Date = new Date()): Promise<BillingResult> {
  return change(await businessOfPayment(input.paymentId), audit, now, async (tx) => {
    const found = await tx.db.query<BeforePayment & { invoice_id: string; amount: number; reversed: boolean }>(
      `SELECT invoice_id, amount, reversed_at IS NOT NULL AS reversed, to_char(previous_paid_until, 'YYYY-MM-DD') AS paid_until, previous_plan AS plan,
              previous_period AS period, previous_pending_plan AS pending_plan, previous_pending_period AS pending_period,
              to_char(previous_pending_from, 'YYYY-MM-DD') AS pending_from, previous_cancelled_at AS cancelled_at, previous_renewal_day AS renewal_day
         FROM public.subscription_payments WHERE id = $1 FOR UPDATE`,
      [input.paymentId],
    );
    const { invoice_id: invoiceId, amount, reversed, ...before } = found.rows[0];
    if (reversed) refuse("This payment was already taken back");
    const { rows } = await tx.db.query<Invoice>(`SELECT ${INVOICE_COLUMNS} FROM public.subscription_invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
    const invoice = rows[0];
    const paidUntil = tx.sub.paid_until;

    if (invoice.kind !== "correction") {
      await refuseIfDependedOn(tx, `SELECT recorded_at FROM public.subscription_payments WHERE id = $1`, input.paymentId, "payment");
      const renewalWaited = (await openRenewal(tx)) !== undefined;
      tx.sub = afterReversal(tx.sub, before, tx.today, tx.now);
      for (const stale of await openInvoices(tx, PRICED_BY_PERIOD)) await voidOne(tx, stale, `The payment of ${invoice.number} was taken back`);
      // The renewal beside an upgrade is priced again for the plan the restaurant is back on.
      if (invoice.kind === "upgrade" && renewalWaited) await issue(tx, renewalDraft(tx.sub, tx.today));
    }

    await tx.db.query(`UPDATE public.subscription_payments SET reversed_at = $2, reversed_by = $3, reversal_reason = $4 WHERE id = $1`, [
      input.paymentId, tx.now, tx.audit.actorId, input.reason,
    ]);
    await tx.db.query(`UPDATE public.subscription_invoices SET status = 'unpaid' WHERE id = $1`, [invoice.id]);
    await recordAudit(tx.db, tx.audit, {
      action: "subscription.payment.reverse",
      businessId: tx.businessId,
      target: { type: "invoice", id: invoice.id, label: invoice.number },
      changes: { amount, paid_until: { from: paidUntil, to: tx.sub.paid_until } },
      detail: { reason: input.reason },
    });
    return {};
  }, NOT_FOUND.payment);
}

/** Changes are undone newest first: refuses, and names it, when a later payment or change of the end date builds on this one. */
async function refuseIfDependedOn(tx: Change, madeAt: string, id: string, what: "payment" | "change"): Promise<void> {
  const { rows } = await tx.db.query<{ number: string | null; days: number | null }>(
    `SELECT number, days FROM (
       SELECT i.number, NULL::int AS days, p.recorded_at AS at FROM public.subscription_payments p JOIN public.subscription_invoices i ON i.id = p.invoice_id
        WHERE i.business_id = $2 AND i.kind <> 'correction' AND p.reversed_at IS NULL
       UNION ALL
       SELECT NULL, days, extended_at FROM public.subscription_extensions WHERE business_id = $2 AND reversed_at IS NULL
     ) later WHERE at > (${madeAt}) ORDER BY at DESC LIMIT 1`,
    [id, tx.businessId],
  );
  const later = rows[0];
  if (!later) return;
  const name = later.number ? `The payment of ${later.number}` : `A change of the end date by ${later.days} days`;
  refuse(`${name} was recorded after this ${what}. Take that back first.`);
}

// --- the end date and the plan -----------------------------------------------------------------------------------------

/**
 * Moves the last paid day by hand, with a reason: days given, or a real end date for a restaurant that had none (sections 6.11
 * and 13). The open invoices were priced for the old day, so they are cancelled. When the restaurant had already paid the
 * renewal among them, `received` issues it again for the new days and records the money in the same step.
 */
export async function changeEndDate(
  input: { businessId: string; paidUntil: Day; reason: string; received: { invoiceId: string; payment: ReceivedPayment } | null },
  audit: AuditContext,
  now: Date = new Date(),
): Promise<BillingResult<{ missing: number }>> {
  return change(input.businessId, audit, now, async (tx) => {
    const { sub } = tx;
    const days = daysCovered(sub.paid_until, input.paidUntil) - 1;
    if (days === 0) refuse(`${dayText(sub.paid_until)} is already the last paid day`);
    if (input.paidUntil < tx.today) refuse("Choose today or a later day");
    if (sub.pending_from !== null && input.paidUntil < sub.pending_from) {
      refuse(`${choiceText(nextChoice(sub))} is already paid from ${dayText(sub.pending_from)}. Choose that day or a later one.`);
    }
    const open = await openInvoices(tx, PRICED_BY_PERIOD);
    const paidAlready = input.received ? open.find((i) => i.id === input.received?.invoiceId && RENEWALS.includes(i.kind)) : undefined;
    if (input.received && !paidAlready) refuse("That invoice is no longer open. Please look again.");

    tx.sub = withPaidUntil(sub, input.paidUntil);
    const { rows } = await tx.db.query<{ id: string }>(
      `INSERT INTO public.subscription_extensions (business_id, days, reason, previous_paid_until, previous_renewal_day, extended_by, extended_at)
       VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp()) RETURNING id`,
      [tx.businessId, days, input.reason, sub.paid_until, sub.renewal_day, tx.audit.actorId],
    );
    await recordAudit(tx.db, tx.audit, {
      action: "subscription.extend",
      businessId: tx.businessId,
      target: { type: "subscription_extension", id: rows[0].id, label: tx.restaurant },
      changes: { paid_until: { from: sub.paid_until, to: input.paidUntil } },
      detail: { days, reason: input.reason },
    });
    for (const stale of open) await voidOne(tx, stale, "The end date was changed");
    if (!paidAlready || !input.received) return { missing: 0 };
    const again = await issue(tx, renewalDraft(tx.sub, tx.today, { plan: paidAlready.plan, period: paidAlready.period }));
    return payWithWhatCame(tx, again, input.received.payment);
  });
}

/** Puts back the last paid day from before a change of the end date (section 7.6). */
export async function reverseEndDate(input: { extensionId: string; reason: string }, audit: AuditContext, now: Date = new Date()): Promise<BillingResult> {
  return change(await businessOfExtension(input.extensionId), audit, now, async (tx) => {
    const { rows } = await tx.db.query<{ previous_paid_until: Day; previous_renewal_day: number | null; reversed: boolean }>(
      `SELECT to_char(previous_paid_until, 'YYYY-MM-DD') AS previous_paid_until, previous_renewal_day, reversed_at IS NOT NULL AS reversed
         FROM public.subscription_extensions WHERE id = $1 FOR UPDATE`,
      [input.extensionId],
    );
    const extension = rows[0];
    if (extension.reversed) refuse("This change was already taken back");
    await refuseIfDependedOn(tx, `SELECT extended_at FROM public.subscription_extensions WHERE id = $1`, input.extensionId, "change");
    const from = tx.sub.paid_until;
    tx.sub = withPaidUntil(tx.sub, extension.previous_paid_until, extension.previous_renewal_day);
    for (const stale of await openInvoices(tx, PRICED_BY_PERIOD)) await voidOne(tx, stale, "The end date was changed back");
    await tx.db.query(`UPDATE public.subscription_extensions SET reversed_at = $2, reversed_by = $3, reversal_reason = $4 WHERE id = $1`, [
      input.extensionId, tx.now, tx.audit.actorId, input.reason,
    ]);
    await recordAudit(tx.db, tx.audit, {
      action: "subscription.extend.reverse",
      businessId: tx.businessId,
      target: { type: "subscription_extension", id: input.extensionId, label: tx.restaurant },
      changes: { paid_until: { from, to: tx.sub.paid_until } },
      detail: { reason: input.reason },
    });
    return {};
  }, NOT_FOUND.extension);
}

/**
 * Chooses the plan and period of the next renewal. Costs nothing now and changes nothing before that day; an open renewal is
 * replaced by one for the choice. Refused while a renewal that is already paid brings its own (section 6.6).
 *
 * The open renewal counts as well as what was chosen: an upgrade that was asked for but not paid has made it one for Premium, and
 * choosing Basic brings the Basic one back.
 */
export async function chooseNext(input: { businessId: string } & PlanChoice, audit: AuditContext, now: Date = new Date()): Promise<BillingResult> {
  return change(input.businessId, audit, now, async (tx) => {
    const { sub } = tx;
    notOpenEnded(sub);
    const was = nextChoice(sub);
    if (sub.pending_from !== null) {
      const way = was.plan === "basic" ? " To stay on Premium, upgrade: the difference for that period is invoiced." : "";
      refuse(`${choiceText(was)} is already paid from ${dayText(sub.pending_from)}.${way}`);
    }
    if (was.plan !== input.plan || was.period !== input.period) {
      tx.sub = {
        ...sub,
        pending_plan: input.plan === sub.plan ? null : input.plan,
        pending_period: input.period === sub.period ? null : input.period,
      };
      await recordAudit(tx.db, tx.audit, {
        action: "subscription.change.request",
        businessId: tx.businessId,
        target: { type: "restaurant", id: tx.businessId, label: tx.restaurant },
        changes: { plan: { from: was.plan, to: input.plan }, period: { from: was.period, to: input.period } },
      });
      // Tells us what the restaurant chose. What we chose for them ourselves is no news to us.
      if (tx.audit.businessId === tx.businessId) await queueNotice(tx.db, tx.businessId, { kind: "change_requested", paidUntil: sub.paid_until });
    }
    const waiting = await openRenewal(tx);
    if (waiting && (waiting.plan !== input.plan || waiting.period !== input.period)) {
      await voidOne(tx, waiting, `${PLAN_NAMES[input.plan]}, ${input.period} was chosen instead`);
      await issue(tx, renewalDraft(tx.sub, tx.today));
    }
    return {};
  });
}

// --- the daily job (section 12.8; lib/jobs/billing.ts runs it) -----------------------------------------------------------

export interface RestaurantToBill {
  businessId: string;
  /** Suspended by the platform: no invoices and no e-mails until it is back (section 6.10). */
  suspended: boolean;
}

/**
 * The restaurants the daily job has to look at: the paid days end soon or have ended, or a change of plan has come. The last only
 * while the plans are enforced (section 12.9). One without an end date is never among them.
 */
export async function restaurantsToBill(now: Date): Promise<RestaurantToBill[]> {
  const today = billingToday(now);
  const { rows } = await pool.query<Pick<Subscription, "paid_until" | "pending_from"> & { business_id: string; status: string }>(
    `SELECT s.business_id, to_char(s.paid_until, 'YYYY-MM-DD') AS paid_until, to_char(s.pending_from, 'YYYY-MM-DD') AS pending_from, p.status
       FROM public.subscriptions s
       JOIN public.business_information b ON b.id = s.business_id
       JOIN public.user_profiles p ON p.id = b.user_id
      ORDER BY s.paid_until, s.business_id`,
  );
  const changeCame = (row: (typeof rows)[number]) => isEnforced() && row.pending_from !== null && today >= row.pending_from;
  return rows
    .filter((row) => !isOpenEnded(row) && (today >= dueSoonFrom(row) || changeCame(row)))
    .map((row) => ({ businessId: row.business_id, suspended: row.status !== "approved" }));
}

export interface BillingDayResult {
  /** held: due, but it may not be issued yet. */
  invoice: "issued" | "held" | null;
  /** Access ended since the last run. */
  expired: boolean;
  /** A change that was chosen and paid for started today. */
  changeStarted: boolean;
}

/**
 * One restaurant's day. Doing it twice changes nothing: there is one open renewal at a time, one of each reminder per period, and
 * an end of access is dealt with once for each last paid day.
 *
 * While the plans are not enforced it only issues the renewal and reminds of it: nobody is signed out or told that access ends.
 */
export async function runBillingDay(
  input: { businessId: string; suspended: boolean; mayInvoice: boolean },
  audit: AuditContext,
  now: Date,
): Promise<BillingResult<BillingDayResult>> {
  return change(input.businessId, audit, now, async (tx) => {
    const { sub, today } = tx;
    const state = subscriptionState(sub, today);
    const result: BillingDayResult = { invoice: null, expired: false, changeStarted: tx.sub !== tx.stored };

    if (!input.suspended && sub.cancelled_at === null && !isOpenEnded(sub) && today >= dueSoonFrom(sub)) {
      let open = (await openRenewal(tx)) !== undefined;
      // Closed for long: an invoice would only be right on the day it is paid, so one is issued when they come back (section 6.9).
      if (!open && !closedTooLong(sub, today)) {
        if (input.mayInvoice) await issue(tx, renewalDraft(sub, today), { reminded: state === "due_soon" });
        result.invoice = input.mayInvoice ? "issued" : "held";
        open = input.mayInvoice;
      }
      if (state === "due_soon" && open) await queueNotice(tx.db, tx.businessId, { kind: "due_soon", paidUntil: sub.paid_until });
      if (isEnforced() && state === "grace") await queueNotice(tx.db, tx.businessId, { kind: "plan_ended", paidUntil: sub.paid_until });
      if (isEnforced() && state === "expired") await queueNotice(tx.db, tx.businessId, { kind: "access_stopped", paidUntil: sub.paid_until });
    }

    if (isEnforced() && state === "expired") {
      const { rowCount } = await tx.db.query(
        `UPDATE public.subscriptions SET expiry_handled_for = paid_until WHERE business_id = $1 AND expiry_handled_for IS DISTINCT FROM paid_until`,
        [tx.businessId],
      );
      if (rowCount === 1) {
        result.expired = true;
        await endStaffSessions(tx);
        await recordAudit(tx.db, tx.audit, {
          action: "subscription.expire",
          businessId: tx.businessId,
          target: { type: "restaurant", id: tx.businessId, label: tx.restaurant },
          detail: { paid_until: sub.paid_until },
        });
      }
    }
    return result;
  });
}
