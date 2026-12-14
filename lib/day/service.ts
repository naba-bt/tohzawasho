// lib/day/service.ts
// The business day, closed by hand (docs/plans/business-day-close.md). The open day is everything paid since the last close; a
// closed day is one frozen row in business_days. Nothing here reads the DAY_CLOSE_ENABLED switch (the actions do), so the rules
// can be tested on their own.
//
// LOCKS (plan 4.4). The close takes the business's settings row FOR UPDATE and only THEN reads the clock; a payment takes the same
// row FOR SHARE (lockOpenDayShared, after its order lock) and stamps created_at from clock_timestamp(). So a payment that waited
// for a close is stamped after closed_at and lands in the next day, and a payment that finished first is in the close's figures.
// Lock order: payment = order, then settings (shared); close = settings only (exclusive). No cycle.
import type { PoolClient } from "pg";
import { withTransaction } from "@/lib/db";
import { paymentFigures, type PaymentFiguresInput } from "@/lib/billing/payment-figures";
import { cashShare, type CashSharePayment } from "@/lib/billing/cash-share";

type Db = Pick<PoolClient, "query">;

/** Round money to 2 places, in the one place figures are rounded (plan 4.1a). */
export const roundMoney = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

export interface DayFigures {
  revenue: number;
  cash: number;
  bank: number;
  gst: number;
  service: number;
  orders: number;
}

export interface ClosedDay extends DayFigures {
  id: string;
  openedAt: string;
  closedAt: string;
  closedBy: string;
  closedByLabel: string;
  label: string;
  countedCash: number | null;
  note: string | null;
}

export interface ReopenedDay {
  id: string;
  label: string;
  openedAt: string;
  closedAt: string;
  closedBy: string;
  closedByLabel: string;
  revenue: number;
  cash: number;
  bank: number;
  countedCash: number | null;
  reopenedAt: string;
  reopenedBy: string;
  reopenedByLabel: string;
}

export interface OpenDay extends DayFigures {
  /** How many of `orders` were take away. Read for the dashboard only; a closed day does not store it. */
  takeaway?: number;
  openedAt: string;
  /** The date of the first payment (Bhutan time), or of the start when there is none: what the day would be listed under. */
  label: string;
}

export type DayFailure = { ok: false; code: "too_soon" | "no_settings" | "none" | "not_latest" | "invalid"; error: string };

/** The settings row of the business, shared: a payment in flight holds it until it commits (plan 4.4). Call after the order lock. */
export async function lockOpenDayShared(db: Db, businessId: string): Promise<void> {
  await db.query(`SELECT 1 FROM public.business_settings WHERE business_id = $1 FOR SHARE`, [businessId]);
}

interface OpenStart {
  openedAt: string;
}

/** Where the open day starts: the latest close, else the day tracking began. Null if the business has no settings row. */
async function openStart(db: Db, businessId: string): Promise<OpenStart | null> {
  const { rows } = await db.query<{ opened_at: string }>(
    `SELECT coalesce(
              (SELECT max(closed_at) FROM public.business_days WHERE business_id = $1),
              s.day_tracking_from
            ) AS opened_at
       FROM public.business_settings s WHERE s.business_id = $1`,
    [businessId],
  );
  return rows[0] ? { openedAt: new Date(rows[0].opened_at).toISOString() } : null;
}

interface PaidOrderRow extends PaymentFiguresInput, CashSharePayment {
  created_at: string;
  order_total: number | null;
  order_subtotal: number | null;
  gst_rate: number | null;
  service_charge_rate: number | null;
}

/** The completed orders paid in [from, to), worked out like the Revenue card does (one payment row per order). */
async function figuresBetween(db: Db, businessId: string, from: string, to: string | null): Promise<DayFigures & { firstPaidAt: string | null }> {
  const { rows } = await db.query<PaidOrderRow>(
    `SELECT p.created_at, p.total_amount, p.calc_policy_version, p.subtotal_before_discount, p.discount_amount, p.gst_amount,
            p.service_charge_amount, p.net_due, p.packaging_amount, p.bank_name, p.participants_json,
            o.total AS order_total, o.subtotal AS order_subtotal, o.gst_rate, o.service_charge_rate
       FROM public.payments p
       JOIN public.orders o ON o.id = p.order_id AND o.business_id = p.business_id
      WHERE p.business_id = $1 AND o.payment_status = 'completed'
        AND p.created_at >= $2 AND ($3::timestamptz IS NULL OR p.created_at < $3)`,
    [businessId, from, to],
  );
  let revenue = 0;
  let cash = 0;
  let gst = 0;
  let service = 0;
  let first: string | null = null;
  for (const row of rows) {
    const figures = paymentFigures(row, { subtotal: row.order_subtotal, gst_rate: row.gst_rate, service_charge_rate: row.service_charge_rate });
    revenue += figures.net;
    gst += figures.gst;
    service += figures.service_charge;
    cash += cashShare(row, figures.net);
    const at = new Date(row.created_at).toISOString();
    if (first === null || at < first) first = at;
  }
  // Rounded once, here. Bank is what is left of the rounded revenue after the rounded cash, so cash + bank = revenue by construction.
  const roundedRevenue = roundMoney(revenue);
  const roundedCash = Math.min(Math.max(roundMoney(cash), 0), roundedRevenue);
  return {
    revenue: roundedRevenue,
    cash: roundedCash,
    bank: roundMoney(roundedRevenue - roundedCash),
    gst: roundMoney(gst),
    service: roundMoney(service),
    orders: rows.length,
    firstPaidAt: first,
  };
}

/** The Bhutan date a day is listed under: its first payment's date, or its start when it has none (plan 4.6). */
async function labelOf(db: Db, firstPaidAt: string | null, openedAt: string): Promise<string> {
  const { rows } = await db.query<{ label: string }>(
    `SELECT to_char(($1::timestamptz AT TIME ZONE 'Asia/Thimphu')::date, 'YYYY-MM-DD') AS label`,
    [firstPaidAt ?? openedAt],
  );
  return rows[0].label;
}

/** The open day as it stands now. Null when the business has no settings row to count from. */
export async function readOpenDay(db: Db, businessId: string): Promise<OpenDay | null> {
  const start = await openStart(db, businessId);
  if (!start) return null;
  const figures = await figuresBetween(db, businessId, start.openedAt, null);
  const { firstPaidAt, ...rest } = figures;
  const { rows: takeawayRows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM public.payments p
       JOIN public.orders o ON o.id = p.order_id AND o.business_id = p.business_id
      WHERE p.business_id = $1 AND o.payment_status = 'completed' AND o.kind = 'takeaway' AND p.created_at >= $2`,
    [businessId, start.openedAt],
  );
  return { ...rest, takeaway: Number(takeawayRows[0]?.n ?? 0), openedAt: start.openedAt, label: await labelOf(db, firstPaidAt, start.openedAt) };
}

// `label` is a date column, which the driver turns into a JS Date at local midnight: read it as text.
const DAY_COLUMNS = `id, business_id, opened_at, closed_at, closed_by, closed_by_label, to_char(label, 'YYYY-MM-DD') AS label,
  revenue, cash, bank, gst, service, orders, counted_cash, note`;
const REOPEN_COLUMNS = `id, business_id, to_char(label, 'YYYY-MM-DD') AS label, opened_at, closed_at, closed_by, closed_by_label,
  revenue, cash, bank, counted_cash, reopened_at, reopened_by, reopened_by_label`;

const dayOf = (r: Record<string, unknown>): ClosedDay => ({
  id: String(r.id),
  openedAt: new Date(r.opened_at as string).toISOString(),
  closedAt: new Date(r.closed_at as string).toISOString(),
  closedBy: String(r.closed_by),
  closedByLabel: String(r.closed_by_label),
  label: String(r.label),
  revenue: Number(r.revenue),
  cash: Number(r.cash),
  bank: Number(r.bank),
  gst: Number(r.gst),
  service: Number(r.service),
  orders: Number(r.orders),
  countedCash: r.counted_cash === null ? null : Number(r.counted_cash),
  note: (r.note as string | null) ?? null,
});

export interface CloseInput {
  businessId: string;
  actorId: string;
  /** The username or email at the time, kept on the row so the name survives the account. */
  actorLabel: string;
  countedCash?: number | null;
  note?: string | null;
  /** Runs in the close's own transaction, so the audit row and the day commit or fail together. */
  record?: (db: Db, result: { day: ClosedDay; difference: number | null }) => Promise<void>;
}

/**
 * A day with no sales can be closed, so the owner has a record of a day with none. To keep a double tap or a quick second close from
 * stacking empty rows, an empty day is refused until it has been open this long.
 */
export const EMPTY_DAY_MIN_MINUTES = 5;

/** Close the open day: one row with the figures frozen. A day with no sales closes too, once it has been open a few minutes. */
export async function closeDay(input: CloseInput): Promise<{ ok: true; day: ClosedDay; difference: number | null } | DayFailure> {
  const counted = input.countedCash ?? null;
  if (counted !== null && (!Number.isFinite(counted) || counted < 0)) return { ok: false, code: "invalid", error: "Cash counted must be zero or more" };
  const note = input.note?.trim() || null;
  if (note && note.length > 500) return { ok: false, code: "invalid", error: "The note is too long" };
  return withTransaction(async (db): Promise<{ ok: true; day: ClosedDay; difference: number | null } | DayFailure> => {
    // The close first locks the settings row (exclusive), THEN reads the clock: payments already holding it finish before.
    const locked = await db.query(`SELECT 1 FROM public.business_settings WHERE business_id = $1 FOR UPDATE`, [input.businessId]);
    if (locked.rows.length === 0) return { ok: false, code: "no_settings", error: "This restaurant has no settings to count a day from" };
    const start = await openStart(db, input.businessId);
    if (!start) return { ok: false, code: "no_settings", error: "This restaurant has no settings to count a day from" };
    const { rows: clock } = await db.query<{ t: string }>(`SELECT clock_timestamp() AS t`);
    const closedAt = new Date(clock[0].t).toISOString();
    const figures = await figuresBetween(db, input.businessId, start.openedAt, closedAt);
    if (figures.orders === 0 && new Date(closedAt).getTime() - new Date(start.openedAt).getTime() < EMPTY_DAY_MIN_MINUTES * 60_000) {
      return { ok: false, code: "too_soon", error: "This day only just opened. Try again in a few minutes." };
    }
    // A day with sales takes the date of its first sale; a day with none takes the date it was closed on.
    const label = await labelOf(db, figures.firstPaidAt ?? closedAt, start.openedAt);
    const inserted = await db.query(
      `INSERT INTO public.business_days
         (business_id, opened_at, closed_at, closed_by, closed_by_label, label, revenue, cash, bank, gst, service, orders, counted_cash, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING ${DAY_COLUMNS}`,
      [input.businessId, start.openedAt, closedAt, input.actorId, input.actorLabel, label, figures.revenue, figures.cash, figures.bank,
       figures.gst, figures.service, figures.orders, counted, note],
    );
    const day = dayOf(inserted.rows[0]);
    const difference = counted === null ? null : roundMoney(counted - day.cash);
    await input.record?.(db, { day, difference });
    return { ok: true, day, difference };
  });
}

export interface ReopenInput {
  businessId: string;
  actorId: string;
  actorLabel: string;
  /** When given, must be the latest closed day: a day before it is refused. */
  dayId?: string;
  /** Runs in the reopen's own transaction, after the history row is written. */
  record?: (db: Db, day: ClosedDay) => Promise<void>;
}

/** Reopen the latest closed day: its row goes, and one row in business_day_reopens keeps what it was and who reopened it. */
export async function reopenLatestDay(input: ReopenInput): Promise<{ ok: true; day: ClosedDay } | DayFailure> {
  return withTransaction(async (db): Promise<{ ok: true; day: ClosedDay } | DayFailure> => {
    const locked = await db.query(`SELECT 1 FROM public.business_settings WHERE business_id = $1 FOR UPDATE`, [input.businessId]);
    if (locked.rows.length === 0) return { ok: false, code: "no_settings", error: "This restaurant has no settings to count a day from" };
    const { rows } = await db.query(
      `SELECT ${DAY_COLUMNS} FROM public.business_days WHERE business_id = $1 ORDER BY closed_at DESC LIMIT 1 FOR UPDATE`,
      [input.businessId],
    );
    if (!rows[0]) return { ok: false, code: "none", error: "There is no closed day to reopen" };
    const day = dayOf(rows[0]);
    if (input.dayId && input.dayId !== day.id) return { ok: false, code: "not_latest", error: "Only the latest closed day can be reopened" };
    await db.query(
      `INSERT INTO public.business_day_reopens
         (business_id, label, opened_at, closed_at, closed_by, closed_by_label, revenue, cash, bank, counted_cash, reopened_by, reopened_by_label)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [input.businessId, day.label, day.openedAt, day.closedAt, day.closedBy, day.closedByLabel, day.revenue, day.cash, day.bank,
       day.countedCash, input.actorId, input.actorLabel],
    );
    // The reopen path is the one delete the guard allows: its flag lives for this transaction only.
    await db.query(`SELECT set_config('app.day_reopen', 'on', true)`);
    await db.query(`DELETE FROM public.business_days WHERE id = $1 AND business_id = $2`, [day.id, input.businessId]);
    await db.query(`SELECT set_config('app.day_reopen', 'off', true)`);
    await input.record?.(db, day);
    return { ok: true, day };
  });
}

/** The closed days, newest first. */
export async function listDays(db: Db, businessId: string, limit = 60): Promise<ClosedDay[]> {
  const { rows } = await db.query(
    `SELECT ${DAY_COLUMNS} FROM public.business_days WHERE business_id = $1 ORDER BY closed_at DESC LIMIT $2`,
    [businessId, Math.min(Math.max(Math.trunc(limit), 1), 200)],
  );
  return rows.map(dayOf);
}

/** The reopens, newest first. */
export async function listReopens(db: Db, businessId: string, limit = 60): Promise<ReopenedDay[]> {
  const { rows } = await db.query(
    `SELECT ${REOPEN_COLUMNS} FROM public.business_day_reopens WHERE business_id = $1 ORDER BY reopened_at DESC, id LIMIT $2`,
    [businessId, Math.min(Math.max(Math.trunc(limit), 1), 200)],
  );
  return rows.map((r) => ({
    id: String(r.id),
    label: String(r.label),
    openedAt: new Date(r.opened_at as string).toISOString(),
    closedAt: new Date(r.closed_at as string).toISOString(),
    closedBy: String(r.closed_by),
    closedByLabel: String(r.closed_by_label),
    revenue: Number(r.revenue),
    cash: Number(r.cash),
    bank: Number(r.bank),
    countedCash: r.counted_cash === null ? null : Number(r.counted_cash),
    reopenedAt: new Date(r.reopened_at as string).toISOString(),
    reopenedBy: String(r.reopened_by),
    reopenedByLabel: String(r.reopened_by_label),
  }));
}

/** Tables that still hold an unpaid bill, with how many bills each has: the close's warning. Their bills count in the next day. */
export interface UnpaidTable {
  table: string;
  bills: number;
}

export async function listUnpaidTables(db: Db, businessId: string): Promise<UnpaidTable[]> {
  const { rows } = await db.query(
    `SELECT CASE WHEN o.kind = 'table' THEN coalesce(t.table_number, '?') ELSE 'Takeaway' END AS label, count(*)::int AS bills
       FROM public.orders o
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id AND t.business_id = o.business_id
      WHERE o.business_id = $1 AND o.payment_status = 'pending' AND coalesce(o.is_test, false) = false
      GROUP BY 1 ORDER BY 1`,
    [businessId],
  );
  return rows.map((r) => ({ table: String(r.label), bills: Number(r.bills) }));
}
