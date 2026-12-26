// lib/plans/billing-read.ts
// What the platform's Billing pages and the printed invoice show (docs/plans/subscription-plans.md, sections 7.2 and 8.2). Reads
// only, and works everything out with the same rules the changes use (lib/plans/state.ts, invoicing.ts), so a screen never offers
// or promises something that lib/plans/billing.ts would do differently.
import { pool } from "@/lib/db";
import { problemText } from "@/lib/plans/billing";
import { addDays, type Day } from "@/lib/plans/days";
import {
  afterPayment,
  nextChoice,
  paymentProblem,
  renewalDraft,
  replacementFor,
  upgradeDraft,
  type InvoiceDraft,
  type InvoiceKind,
  type InvoiceTerms,
  type IssuedInvoice,
  type PlanChoice,
} from "@/lib/plans/invoicing";
import { PERIODS } from "@/lib/plans/prices";
import { billingToday, inTrial, isOpenEnded, lastDayOfAccess, subscriptionState, withChangeStarted, type Subscription, type SubscriptionState } from "@/lib/plans/state";
import { STATE_NAMES } from "@/lib/plans/words";
import { SUBSCRIPTION_COLUMNS } from "@/lib/plans/subscription";
import { zonedDayKey } from "@/lib/utils/timezone";

/** Restaurants that exist only for testing are left out of every count (docs/test-restaurant.md). */
const isTestRestaurant = (name: string): boolean => name.startsWith("TEST");

/** A change that is coming: chosen for the next renewal, or already paid for and starting on `from`. */
export interface ComingChange extends PlanChoice {
  from: Day;
  paid: boolean;
}

export interface BillingSummary extends PlanChoice {
  state: SubscriptionState;
  /** Nothing paid yet: `paidUntil` is the last day of the free trial. */
  trial: boolean;
  /** The last paid day. Null: no end date yet. */
  paidUntil: Day | null;
  lastDayOfAccess: Day | null;
  coming: ComingChange | null;
  /** The owner has cancelled: it ends with the paid days, with no days of grace. */
  cancelled: boolean;
}

function summaryOf(stored: Subscription, today: Day): BillingSummary {
  const sub = withChangeStarted(stored, today);
  const openEnded = isOpenEnded(sub);
  const next = nextChoice(sub);
  const changes = next.plan !== sub.plan || next.period !== sub.period;
  return {
    plan: sub.plan,
    period: sub.period,
    state: subscriptionState(sub, today),
    trial: inTrial(sub),
    paidUntil: openEnded ? null : sub.paid_until,
    lastDayOfAccess: openEnded ? null : lastDayOfAccess(sub),
    coming: changes ? { ...next, from: sub.pending_from ?? renewalDraft(sub, today).covers_from, paid: sub.pending_from !== null } : null,
    cancelled: sub.cancelled_at !== null,
  };
}

// --- all restaurants ---------------------------------------------------------------------------------------------------

export interface BillingRow extends BillingSummary {
  businessId: string;
  name: string;
  suspended: boolean;
  isTest: boolean;
  openTotal: number;
  openCount: number;
  /** The earliest day an open invoice is due. */
  openDue: Day | null;
}

export interface BillingOverview {
  today: Day;
  /** The soonest end date first; those without one last. */
  rows: BillingRow[];
  /** Approved, but the owner has not set the restaurant up yet: no subscription, nothing to bill. */
  notStarted: string[];
  /** Without the test restaurants. */
  counts: { states: Record<SubscriptionState, number>; openTotal: number; openCount: number; collectedThisMonth: number };
}

export async function listBillingRows(now: Date = new Date()): Promise<BillingRow[]> {
  const today = billingToday(now);
  const { rows } = await pool.query<Subscription & { business_id: string; name: string; status: string; open_total: number; open_count: number; open_due: Day | null }>(
    `SELECT s.business_id, ${SUBSCRIPTION_COLUMNS}, p.business_name AS name, p.status, open.open_total, open.open_count, open.open_due
       FROM public.subscriptions s
       JOIN public.business_information b ON b.id = s.business_id
       JOIN public.user_profiles p ON p.id = b.user_id
       CROSS JOIN LATERAL (
         SELECT COALESCE(sum(i.total), 0) AS open_total, count(*)::int AS open_count, to_char(min(i.due_on), 'YYYY-MM-DD') AS open_due
           FROM public.subscription_invoices i WHERE i.business_id = s.business_id AND i.status = 'unpaid'
       ) open
      ORDER BY s.paid_until, lower(p.business_name), s.business_id`,
  );
  return rows.map((row) => ({
    ...summaryOf(row, today),
    businessId: row.business_id,
    name: row.name,
    suspended: row.status !== "approved",
    isTest: isTestRestaurant(row.name),
    openTotal: row.open_total,
    openCount: row.open_count,
    openDue: row.open_due,
  }));
}

export async function getBillingOverview(now: Date = new Date()): Promise<BillingOverview> {
  const month = zonedDayKey(now).slice(0, 7);
  const [rows, waiting, collected] = await Promise.all([
    listBillingRows(now),
    pool.query<{ name: string }>(
      `SELECT p.business_name AS name FROM public.user_profiles p
        WHERE p.role = 'restaurant-owner' AND p.status = 'approved'
          AND NOT EXISTS (SELECT 1 FROM public.business_information b WHERE b.user_id = p.id) ORDER BY lower(p.business_name)`,
    ),
    pool.query<{ total: number }>(
      `SELECT COALESCE(sum(pay.amount), 0) AS total
         FROM public.subscription_payments pay
         JOIN public.subscription_invoices i ON i.id = pay.invoice_id
         JOIN public.business_information b ON b.id = i.business_id
         JOIN public.user_profiles p ON p.id = b.user_id
        WHERE pay.reversed_at IS NULL AND to_char(pay.paid_on, 'YYYY-MM') = $1 AND p.business_name NOT LIKE 'TEST%'`,
      [month],
    ),
  ]);
  const real = rows.filter((row) => !row.isTest);
  const states = Object.fromEntries(Object.keys(STATE_NAMES).map((state) => [state, real.filter((row) => row.state === state).length]));
  return {
    today: billingToday(now),
    rows,
    notStarted: waiting.rows.map((row) => row.name),
    counts: {
      states: states as Record<SubscriptionState, number>,
      openTotal: real.reduce((sum, row) => sum + row.openTotal, 0),
      openCount: real.reduce((sum, row) => sum + row.openCount, 0),
      collectedThisMonth: collected.rows[0].total,
    },
  };
}

/** How many restaurants need a look: a change of plan coming, or an invoice due within 3 days (or overdue). For the menu's badge. */
export async function countBillingAttention(now: Date = new Date()): Promise<number> {
  const soon = addDays(billingToday(now), 3);
  const rows = await listBillingRows(now);
  return rows.filter((row) => !row.isTest && (row.coming !== null || (row.openDue !== null && row.openDue <= soon))).length;
}

// --- one restaurant ----------------------------------------------------------------------------------------------------

export interface PaymentView {
  id: string;
  paidOn: Day;
  method: string;
  journalNumber: string | null;
  amount: number;
  note: string | null;
  recordedBy: string | null;
  /** Why it was taken back, when it was. */
  reversalReason: string | null;
}

/** What recording a payment of an open invoice would do, or why it cannot be paid as it is and what would replace it. */
export type PaymentQuote =
  | { ok: true; paidUntil: Day | null; change: { plan: PlanChoice["plan"]; period: PlanChoice["period"]; from: Day } | null }
  | { ok: false; problem: string; replacement: InvoiceDraft | null };

export interface InvoiceView extends InvoiceTerms {
  id: string;
  number: string;
  status: "unpaid" | "paid" | "void";
  issued_on: Day;
  due_on: Day;
  void_reason: string | null;
  description: string | null;
  /** The payment that counts. */
  payment: PaymentView | null;
  takenBack: PaymentView[];
  /** Only for an open invoice. */
  quote: PaymentQuote | null;
}

export interface EndDateChangeView {
  id: string;
  days: number;
  reason: string;
  previousPaidUntil: Day;
  changedOn: Day;
  changedBy: string | null;
  reversalReason: string | null;
}

export interface RestaurantBilling {
  businessId: string;
  today: Day;
  restaurant: { name: string; email: string; phone: string | null; location: string | null; suspended: boolean };
  summary: BillingSummary;
  next: PlanChoice;
  /** What each action would issue right now; null when it does not apply. */
  offers: { renewal: InvoiceDraft | null; upgrade: InvoiceDraft | null; upgradeToNewPeriod: InvoiceDraft | null };
  invoices: InvoiceView[];
  endDateChanges: EndDateChangeView[];
}

const INVOICE_COLUMNS = `i.id, i.number, i.kind, i.plan, i.period, to_char(i.covers_from, 'YYYY-MM-DD') AS covers_from, to_char(i.covers_to, 'YYYY-MM-DD') AS covers_to,
  i.continues_period, to_char(i.priced_paid_until, 'YYYY-MM-DD') AS priced_paid_until, i.amount, i.credit, i.total, i.status,
  to_char(public.billing_today(i.issued_at), 'YYYY-MM-DD') AS issued_on, to_char(i.due_on, 'YYYY-MM-DD') AS due_on, i.void_reason, i.description`;
type InvoiceRow = Omit<InvoiceView, "payment" | "takenBack" | "quote"> & { kind: InvoiceKind };

const PAYMENT_COLUMNS = `pay.id, pay.invoice_id AS "invoiceId", to_char(pay.paid_on, 'YYYY-MM-DD') AS "paidOn", pay.method, pay.journal_number AS "journalNumber",
  pay.amount, pay.note, u.email AS "recordedBy", pay.reversal_reason AS "reversalReason"`;

function quoteFor(sub: Subscription, invoice: IssuedInvoice, today: Day, now: Date): PaymentQuote {
  const problem = paymentProblem(sub, invoice, today);
  if (problem) return { ok: false, problem: problemText(sub, problem), replacement: replacementFor(sub, invoice, today) };
  if (invoice.kind === "correction") return { ok: true, paidUntil: null, change: null };
  const before = withChangeStarted(sub, today);
  const after = afterPayment(sub, invoice, today, now);
  const atOnce = after.plan !== before.plan || after.period !== before.period;
  const change = atOnce ? { plan: after.plan, period: after.period, from: today }
    : after.pending_from !== null && before.pending_from === null ? { ...nextChoice(after), from: after.pending_from }
    : null;
  return { ok: true, paidUntil: after.paid_until, change };
}

export async function getRestaurantBilling(businessId: string, now: Date = new Date()): Promise<RestaurantBilling | null> {
  const today = billingToday(now);
  const [found, invoices, payments, changes] = await Promise.all([
    pool.query<Subscription & { name: string; email: string; phone: string | null; location: string | null; status: string }>(
      `SELECT ${SUBSCRIPTION_COLUMNS}, p.business_name AS name, u.email, p.phone_number AS phone, b.location, p.status
         FROM public.subscriptions s
         JOIN public.business_information b ON b.id = s.business_id
         JOIN public.user_profiles p ON p.id = b.user_id
         JOIN public.users u ON u.id = p.id
        WHERE s.business_id = $1`,
      [businessId],
    ),
    pool.query<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM public.subscription_invoices i WHERE i.business_id = $1 ORDER BY i.issued_at DESC, i.number DESC`, [businessId]),
    pool.query<PaymentView & { invoiceId: string }>(
      `SELECT ${PAYMENT_COLUMNS} FROM public.subscription_payments pay
         JOIN public.subscription_invoices i ON i.id = pay.invoice_id
         LEFT JOIN public.users u ON u.id = pay.recorded_by
        WHERE i.business_id = $1 ORDER BY pay.recorded_at DESC`,
      [businessId],
    ),
    pool.query<EndDateChangeView>(
      `SELECT e.id, e.days, e.reason, to_char(e.previous_paid_until, 'YYYY-MM-DD') AS "previousPaidUntil",
              to_char(public.billing_today(e.extended_at), 'YYYY-MM-DD') AS "changedOn", u.email AS "changedBy", e.reversal_reason AS "reversalReason"
         FROM public.subscription_extensions e LEFT JOIN public.users u ON u.id = e.extended_by
        WHERE e.business_id = $1 ORDER BY e.extended_at DESC`,
      [businessId],
    ),
  ]);
  const row = found.rows[0];
  if (!row) return null;
  const sub = withChangeStarted(row, today);
  const openEnded = isOpenEnded(sub);
  const next = nextChoice(sub);
  const upgrade = (newPeriod: PlanChoice["period"] | null) => {
    const offer = openEnded ? null : upgradeDraft(sub, today, newPeriod);
    return offer?.ok ? offer.draft : null;
  };
  // In grace or after it Premium is sold as a normal renewal (section 6.5), unless one for Premium is already waiting.
  const premiumWaits = invoices.rows.some((i) => i.status === "unpaid" && (i.kind === "renewal" || i.kind === "trial_end") && i.plan === "premium");
  const tooLateToUpgrade = !openEnded && today > sub.paid_until && sub.plan === "basic";
  const otherPeriod = PERIODS.find((period) => period !== sub.period) ?? null;

  return {
    businessId,
    today,
    restaurant: { name: row.name, email: row.email, phone: row.phone, location: row.location, suspended: row.status !== "approved" },
    summary: summaryOf(row, today),
    next,
    offers: {
      renewal: openEnded ? null : renewalDraft(sub, today),
      upgrade: tooLateToUpgrade ? (premiumWaits ? null : renewalDraft(sub, today, { ...next, plan: "premium" })) : upgrade(null),
      upgradeToNewPeriod: otherPeriod && upgrade(otherPeriod),
    },
    invoices: invoices.rows.map((invoice) => {
      const own = payments.rows.filter((payment) => payment.invoiceId === invoice.id);
      return {
        ...invoice,
        payment: own.find((payment) => payment.reversalReason === null) ?? null,
        takenBack: own.filter((payment) => payment.reversalReason !== null),
        quote: invoice.status === "unpaid" ? quoteFor(sub, invoice, today, now) : null,
      };
    }),
    endDateChanges: changes.rows,
  };
}

// --- where a restaurant stands, for the reminder on its own pages ---------------------------------------------------------

export interface Standing {
  today: Day;
  summary: BillingSummary;
  /** The open invoice for the days after the paid ones, when it can be paid as it is. */
  renewal: { number: string; total: number } | null;
}

const isRenewal = (invoice: { kind: InvoiceKind }): boolean => invoice.kind === "renewal" || invoice.kind === "trial_end";

/** The same as readStanding, from a billing page that has been read already. */
export function standingOf({ today, summary, invoices }: RestaurantBilling): Standing {
  const open = invoices.find((invoice) => isRenewal(invoice) && invoice.quote?.ok);
  return { today, summary, renewal: open ? { number: open.number, total: open.total } : null };
}

/** Read with every page of the owner's dashboard, so it is two small queries and not the whole billing page. */
export async function readStanding(businessId: string, now: Date = new Date()): Promise<Standing | null> {
  const today = billingToday(now);
  const [found, open] = await Promise.all([
    pool.query<Subscription>(`SELECT ${SUBSCRIPTION_COLUMNS} FROM public.subscriptions WHERE business_id = $1`, [businessId]),
    pool.query<InvoiceRow>(
      `SELECT ${INVOICE_COLUMNS} FROM public.subscription_invoices i WHERE i.business_id = $1 AND i.status = 'unpaid' AND i.kind IN ('renewal', 'trial_end')`,
      [businessId],
    ),
  ]);
  const row = found.rows[0];
  if (!row) return null;
  const invoice = open.rows[0]; // at most one is open (migration 066)
  const payable = invoice !== undefined && paymentProblem(withChangeStarted(row, today), invoice, today) === null;
  return { today, summary: summaryOf(row, today), renewal: payable ? { number: invoice.number, total: invoice.total } : null };
}

// --- one invoice, to print ---------------------------------------------------------------------------------------------

export interface PrintedInvoice extends Omit<InvoiceView, "takenBack" | "quote"> {
  businessId: string;
  restaurant: { name: string; email: string; phone: string | null; location: string | null };
}

export async function getPrintedInvoice(invoiceId: string): Promise<PrintedInvoice | null> {
  const [found, payments] = await Promise.all([
    pool.query<InvoiceRow & { businessId: string; name: string; email: string; phone: string | null; location: string | null }>(
      `SELECT ${INVOICE_COLUMNS}, i.business_id AS "businessId", p.business_name AS name, u.email, p.phone_number AS phone, b.location
         FROM public.subscription_invoices i
         JOIN public.business_information b ON b.id = i.business_id
         JOIN public.user_profiles p ON p.id = b.user_id
         JOIN public.users u ON u.id = p.id
        WHERE i.id = $1`,
      [invoiceId],
    ),
    pool.query<PaymentView>(
      `SELECT ${PAYMENT_COLUMNS} FROM public.subscription_payments pay LEFT JOIN public.users u ON u.id = pay.recorded_by
        WHERE pay.invoice_id = $1 AND pay.reversed_at IS NULL`,
      [invoiceId],
    ),
  ]);
  const row = found.rows[0];
  if (!row) return null;
  const { name, email, phone, location, ...invoice } = row;
  return { ...invoice, restaurant: { name, email, phone, location }, payment: payments.rows[0] ?? null };
}
