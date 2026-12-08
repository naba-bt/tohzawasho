// The Transactions page's rows: payments and write-offs together (docs/plans/next-party-and-write-offs.md, 3.6).
//
// One SQL statement lists both, newest (or oldest) first, so paging, counting and the totals are done by the
// database instead of by scanning payments in code. Payments keep their totals exactly as before; a write-off is
// never revenue: it is counted on its own ("Written off Nu. X").
//
// Which write-offs are listed: every one a person did ('owner', 'new_party'), and an 'empty' one only when it threw
// an amount away (an owner's reset recorded by a version before migration 039). An empty bill cleared by the system
// at Nu. 0 is not a transaction (D8). A write-off from before migration 039, or written by the previous app version
// after it, has no written_off_amount: a person's write-off is then worth the bill's total (those paths never zeroed
// the bill), and an empty one Nu. 0.
//
// The caller has already decided who may read this and for which restaurant: every statement is scoped by it.

import { query } from "@/lib/db";
import { compareTableNumbers } from "@/lib/utils/table-sort";
import type { CombinedPaymentRecord, Payment, PaymentParticipant, WriteOffRecord } from "@/lib/types/order";
import { containsPattern, zonedDayRange, type TransactionsType } from "@/lib/utils/transactions-query";

export type TransactionsFilter = {
  search?: string;
  /** A bank name: payments a payer made with it. Write-offs have no bank, so a bank hides them. */
  bank?: string | null;
  /** "YYYY-MM-DD" in Bhutan time. */
  date?: string | null;
  type?: TransactionsType;
};

export type TransactionsPage = {
  rows: Array<{ kind: "payment" | "combined" | "written_off"; id: string }>;
  /** Rows matching the filters, across all pages. */
  total: number;
  /** Every row, ignoring the filters. */
  allTotal: number;
  /** What the matching payments brought in. */
  received: number;
  /** What the matching write-offs did not bring in. */
  writtenOff: number;
};

const WRITE_OFF_AMOUNT = `coalesce(o.written_off_amount,
  CASE WHEN o.write_off_reason IN ('owner', 'new_party') THEN o.total ELSE 0 END)`;

const LISTED_WRITE_OFF = `o.payment_status = 'written_off'
  AND (o.write_off_reason IN ('owner', 'new_party') OR coalesce(o.written_off_amount, 0) > 0)`;

// $1 restaurant, $2 bank or null, $3 ILIKE pattern or null, $4 and $5 the day's first and last instant or null,
// $6 'all' | 'payments' | 'takeaway' (payments of take away orders) | 'written_off'.
const ENTRIES = `
  WITH entries AS (
    SELECT 'payment'::text AS kind, p.id, p.created_at AS at,
           coalesce(p.total_amount, o.total, 0)::numeric AS amount,
           ($3::text IS NULL
             OR coalesce(p.journal_number, '') ILIKE $3 OR coalesce(p.phone_number, '') ILIKE $3
             OR coalesce(t.table_number, '') ILIKE $3
             OR EXISTS (
               SELECT 1 FROM jsonb_array_elements(
                        CASE WHEN jsonb_typeof(p.participants_json) = 'array' THEN p.participants_json ELSE '[]'::jsonb END) e
                WHERE coalesce(e->>'phone_number', '') ILIKE $3 OR coalesce(e->>'journal_number', '') ILIKE $3)) AS matches
      FROM public.payments p
      LEFT JOIN public.orders o ON o.id = p.order_id AND o.business_id = p.business_id
      LEFT JOIN public.restaurant_tables t ON t.id = o.table_id AND t.business_id = p.business_id
     WHERE p.business_id = $1
       AND p.payment_group_id IS NULL
       AND $6::text IN ('all', 'payments', 'takeaway')
       AND ($6::text <> 'takeaway' OR o.kind = 'takeaway')
       AND ($2::text IS NULL OR p.participants_json @> jsonb_build_array(jsonb_build_object('bank_name', $2::text)))
    UNION ALL
    -- A combined payment is ONE entry (its rows are not listed on their own), counted once here, before paging, so it
    -- is never split across pages and every count and total below works on entries. It matches a search by its payer's
    -- journal or phone number or by any of its tables, and a bank filter by its payer's method.
    SELECT 'combined'::text, g.id, g.created_at, g.total_amount::numeric,
           ($3::text IS NULL
             OR coalesce(g.journal_number, '') ILIKE $3 OR coalesce(g.phone_number, '') ILIKE $3
             OR EXISTS (
               SELECT 1 FROM jsonb_array_elements(
                        CASE WHEN jsonb_typeof(g.participants_json) = 'array' THEN g.participants_json ELSE '[]'::jsonb END) e
                WHERE coalesce(e->>'phone_number', '') ILIKE $3 OR coalesce(e->>'journal_number', '') ILIKE $3)
             OR EXISTS (
               SELECT 1 FROM public.payments gp
                 JOIN public.orders go_ ON go_.id = gp.order_id AND go_.business_id = gp.business_id
                 JOIN public.restaurant_tables gt ON gt.id = go_.table_id AND gt.business_id = gp.business_id
                WHERE gp.payment_group_id = g.id AND gp.business_id = g.business_id AND gt.table_number ILIKE $3))
      FROM public.payment_groups g
     WHERE g.business_id = $1
       AND $6::text IN ('all', 'payments')
       AND ($2::text IS NULL OR g.participants_json @> jsonb_build_array(jsonb_build_object('bank_name', $2::text)))
    UNION ALL
    SELECT 'written_off'::text, o.id, o.written_off_at,
           ${WRITE_OFF_AMOUNT}::numeric,
           ($3::text IS NULL OR coalesce(o.write_off_note, '') ILIKE $3 OR coalesce(t.table_number, '') ILIKE $3)
      FROM public.orders o
      LEFT JOIN public.restaurant_tables t ON t.id = o.table_id AND t.business_id = o.business_id
     WHERE o.business_id = $1
       AND ${LISTED_WRITE_OFF}
       AND $6::text IN ('all', 'written_off')
       AND $2::text IS NULL
  ),
  matching AS (
    SELECT * FROM entries
     WHERE matches AND ($4::timestamptz IS NULL OR at BETWEEN $4::timestamptz AND $5::timestamptz)
  )`;

const params = (businessId: string, filter: TransactionsFilter) => {
  const day = filter.date ? zonedDayRange(filter.date) : null;
  return [
    businessId,
    filter.bank && filter.bank !== "all" ? filter.bank : null,
    containsPattern(filter.search ?? ""),
    day?.start ?? null,
    day?.end ?? null,
    filter.type ?? "all",
  ];
};

export async function readTransactionsPage(
  businessId: string,
  options: TransactionsFilter & { page: number; pageSize: number; sortDir: "asc" | "desc" },
): Promise<TransactionsPage> {
  const p = params(businessId, options);
  const direction = options.sortDir === "asc" ? "ASC" : "DESC";
  const offset = Math.max(0, (options.page - 1) * options.pageSize);

  const rows = await query<{ kind: "payment" | "combined" | "written_off"; id: string }>(
    `${ENTRIES}
     SELECT kind, id FROM matching ORDER BY at ${direction}, id ${direction} LIMIT $7 OFFSET $8`,
    [...p, options.pageSize, offset],
  );
  const totals = await query<{ total: number; received: number; written_off: number }>(
    `${ENTRIES}
     SELECT count(*)::int AS total,
            coalesce(sum(amount) FILTER (WHERE kind IN ('payment', 'combined')), 0)::float8 AS received,
            coalesce(sum(amount) FILTER (WHERE kind = 'written_off'), 0)::float8 AS written_off
       FROM matching`,
    p,
  );
  const filtered = !!(p[1] || p[2] || p[3] || p[5] !== "all");
  const all = filtered
    ? await query<{ n: number }>(`${ENTRIES} SELECT count(*)::int AS n FROM entries`, params(businessId, {}))
    : [{ n: totals[0].total }];

  return {
    rows: rows.map((r) => ({ kind: r.kind, id: r.id })),
    total: totals[0].total,
    allTotal: all[0].n,
    received: Number(totals[0].received),
    writtenOff: Number(totals[0].written_off),
  };
}

/** The full payment rows for ids of this restaurant, with their bill's total (`order`), in no particular order. */
export async function readPaymentsByIds(businessId: string, ids: string[]): Promise<Array<Payment & Record<string, unknown>>> {
  if (ids.length === 0) return [];
  return query<Payment & Record<string, unknown>>(
    `SELECT p.*, CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('total', o.total, 'kind', o.kind) END AS "order"
       FROM public.payments p
       LEFT JOIN public.orders o ON o.id = p.order_id AND o.business_id = p.business_id
      WHERE p.business_id = $1 AND p.id = ANY($2::uuid[])`,
    [businessId, ids],
  );
}

/** The write-offs for ids of this restaurant (listed ones only), in no particular order. No guest name is ever read. */
export async function readWriteOffsByIds(businessId: string, ids: string[]): Promise<WriteOffRecord[]> {
  if (ids.length === 0) return [];
  const rows = await query<Omit<WriteOffRecord, "amount"> & { amount: number }>(
    `SELECT o.id, o.written_off_at, o.created_at AS bill_started_at, t.table_number,
            ${WRITE_OFF_AMOUNT}::float8 AS amount,
            o.write_off_reason AS reason, o.write_off_note AS note,
            CASE WHEN jsonb_typeof(o.write_off_dishes) = 'object' THEN o.write_off_dishes END AS dishes,
            CASE WHEN up.id IS NULL THEN NULL
                 WHEN up.role = 'restaurant-owner' THEN 'Owner'
                 ELSE coalesce(up.username, 'Staff') END AS written_off_by
       FROM public.orders o
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id AND t.business_id = o.business_id
       LEFT JOIN public.user_profiles up ON up.id = o.written_off_by
      WHERE o.business_id = $1 AND o.id = ANY($2::uuid[]) AND ${LISTED_WRITE_OFF}`,
    [businessId, ids],
  );
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

/**
 * The combined payments for ids of this restaurant: the group and each table's share (what that table's order was
 * paid, with the discount taken off it), in no particular order.
 */
export async function readGroupsByIds(businessId: string, ids: string[]): Promise<CombinedPaymentRecord[]> {
  if (ids.length === 0) return [];
  const rows = await query<Omit<CombinedPaymentRecord, "participants"> & { participants_json: PaymentParticipant[] | null }>(
    `SELECT g.id, g.created_at, g.total_amount::float8 AS total_amount,
            g.subtotal_before_discount::float8 AS subtotal, g.discount_total::float8 AS discount,
            g.gst_total::float8 AS gst, g.service_charge_total::float8 AS service_charge,
            g.bank_name, g.participants_json,
            (SELECT p.id FROM public.payments p WHERE p.payment_group_id = g.id AND p.business_id = g.business_id
              ORDER BY p.created_at, p.id LIMIT 1) AS receipt_payment_id,
            coalesce((
              SELECT jsonb_agg(jsonb_build_object(
                       'payment_id', p.id, 'order_id', o.id, 'table_number', t.table_number,
                       'subtotal', coalesce(p.subtotal_before_discount, o.subtotal),
                       'discount', coalesce(p.discount_amount, 0),
                       'total', p.total_amount) ORDER BY p.created_at, p.id)
                FROM public.payments p
                JOIN public.orders o ON o.id = p.order_id AND o.business_id = p.business_id
                LEFT JOIN public.restaurant_tables t ON t.id = o.table_id AND t.business_id = p.business_id
               WHERE p.payment_group_id = g.id AND p.business_id = g.business_id), '[]'::jsonb) AS tables
       FROM public.payment_groups g
      WHERE g.business_id = $1 AND g.id = ANY($2::uuid[])`,
    [businessId, ids],
  );
  // The tables of one group share a payment time: list them in their natural order (1, 2, 10), then by payment id.
  const byTable = (a: CombinedPaymentRecord["tables"][number], b: CombinedPaymentRecord["tables"][number]) =>
    compareTableNumbers(a.table_number ?? "", b.table_number ?? "") || a.payment_id.localeCompare(b.payment_id);
  return rows.map(({ participants_json, tables, ...rest }) => ({
    ...rest,
    tables: [...tables].sort(byTable),
    participants: Array.isArray(participants_json) ? participants_json : [],
  }));
}
