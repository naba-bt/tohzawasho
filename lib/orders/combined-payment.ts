// Paying several tables in ONE payment (billing 4/5, issue #158).
//
// This is a CHECKOUT action, not a table merge: every table keeps its own order, kitchen tickets, guests, history and
// rate snapshots. One payer pays the combined total; the money is saved as one payment_groups row plus ONE payments row
// per original order (each with only its own order's amount), so receipts, search, the bank filter and revenue (which
// sums payment rows only) keep working on rows.
//
// Same contract as the single-table checkout (lib/orders/checkout.ts, payment.ts):
//   QUOTE      covers every selected order, worked out from live lines and each order's stored rates. Each order is rounded
//              on its own and the results are added: two Nu. 10.30 tables at 5% + 10% are 23.70, not the 23.69 a merged
//              subtotal would give, and tables with different rates keep their own.
//   LOCK       ALL the orders are locked FIRST, in order-id order, before any is reconciled or looked at. Two devices that
//              pick the same tables in opposite order therefore wait for each other instead of deadlocking. Guest sends and
//              the payment trigger take the order lock first and the session lock second (the app-wide order), so this
//              keeps it: sessions are only touched by the trigger, as each order is completed, in the same id order.
//   CONFIRM    the request id is looked up before anything else (a completed request is answered from its recorded group,
//              also when the switch is off), then EVERY order must be open, unpaid, fully served, free of an unanswered
//              large order and without a leftover payment; the quote is rebuilt under the locks and must be the one the
//              owner reviewed. If any table fails, nothing is paid.
//   WRITE      in one transaction: the group, one payment row per order (sharing one payment time and each saving its own
//              snapshot), every order completed through the same UPDATE as today (the existing trigger closes each table's
//              session as 'paid'), and last the 'completed' request row. Any failure rolls back everything.
//
// Everything here is filtered by business: there is no row-level security.

import { diffChanges } from "@/lib/audit/diff";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit } from "@/lib/audit/record";
import { assertEntitled, type Entitlement } from "@/lib/auth/entitlement";
import { pool, withTransaction } from "@/lib/db";
import { fromCents, toCents, CALC_POLICY_VERSION } from "@/lib/billing/money";
import { checkoutDiscountsEnabled, combinedBillingEnabled } from "@/lib/billing/switches";
import { parseDiscountInput, type CheckedDiscount } from "@/lib/billing/discount";
import { lockOrderRow, reconcileOrderForChange } from "@/lib/orders/service";
import { lockOpenDayShared } from "@/lib/day/service";
import { payerProblem } from "@/lib/orders/split-validation";
import {
  buildQuote,
  findCheckoutRequest,
  insertCompletedGroupRequest,
  isValidRequestId,
  requestFingerprint,
  applyDiscount,
  type CheckoutQuote,
  type CheckoutRequestRow,
} from "@/lib/orders/checkout";
import { largeOrderBlock } from "@/lib/sessions/checkout-block";
import { BANK_OPTIONS, type Payment, type PaymentParticipant } from "@/lib/types/order";
import { compareTableNumbers } from "@/lib/utils/table-sort";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

type Db = Pick<PoolClient, "query">;

/** A group is two or more tables. The top is not in the issue: ten keeps the lock set and the dialog manageable. */
export const MIN_COMBINED_TABLES = 2;
export const MAX_COMBINED_TABLES = 10;

const MONEY_TOLERANCE = 0.01;
const round2 = (value: number) => Math.round(value * 100) / 100;
const money = (value: number) => `Nu. ${round2(value).toFixed(2)}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export type CombinedFailure = {
  ok: false;
  error: string;
  code?:
    | "not_found"
    | "not_pending"
    | "unserved"
    | "changed"
    | "busy"
    | "different"
    | "invalid"
    | "reload"
    | "cancelled"
    | "large_order"
    | "disabled";
};

export type PaymentGroupRow = {
  id: string;
  created_at: string;
  total_amount: number;
  order_count: number;
};

export type RecordedCombined = { ok: true; group: PaymentGroupRow; payments: Payment[]; alreadyRecorded: boolean };

/** One table of a combined bill as the owner sees it. */
export type CombinedTableView = {
  order_id: string;
  table_number: string;
  gst_rate: number;
  service_charge_rate: number;
  lines: Array<{ item_name: string; size_name: string; quantity: number; unit_price: number }>;
  subtotal: number;
  /** This table's share of a discount (#159); 0 when there is none. */
  discount: number;
  gst: number;
  service_charge: number;
  total: number;
  /** Can this table be part of a combined payment right now? When not, `reason` says why in plain words. */
  ready: boolean;
  reason: string | null;
};

export type GroupQuote = {
  tables: Array<CheckoutQuote & { table_number: string; payment_status: string }>;
  subtotal: number;
  /** The discount over all the tables (#159), divided between them; 0 when none. */
  discount: number;
  /** What the owner typed (kind, value, reason), or null when there is no discount. */
  discount_info: CheckedDiscount | null;
  gst: number;
  service_charge: number;
  /** The one figure the payer pays: the sum of each table's own rounded total. */
  total: number;
  calc_policy_version: number;
  /** Covers every table's fingerprint (so any change on any table needs a new review) and the set of tables. */
  fingerprint: string;
};

/** Order ids as the server uses them: lowercase, no repeats, sorted (the lock order). Null when one is not an id. */
export function normaliseOrderIds(ids: unknown): string[] | null {
  if (!Array.isArray(ids)) return null;
  const clean = ids.map((id) => (typeof id === "string" ? id.trim().toLowerCase() : ""));
  if (clean.some((id) => !UUID.test(id))) return null;
  return [...new Set(clean)].sort();
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading: table numbers, lines, the group quote, and who can be combined
// ---------------------------------------------------------------------------------------------------------------------

type OrderFacts = { id: string; table_number: string; is_test: boolean; payment_status: string };

async function readFacts(db: Db, businessId: string, orderIds: string[]): Promise<Map<string, OrderFacts>> {
  const { rows } = await db.query<OrderFacts>(
    `SELECT o.id::text AS id, coalesce(t.table_number, '?') AS table_number, o.is_test, o.payment_status
       FROM public.orders o
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id AND t.business_id = o.business_id
      -- A takeaway has no table to combine with: it is paid on its own.
      WHERE o.business_id = $1 AND o.id = ANY($2::uuid[]) AND o.kind = 'table'`,
    [businessId, orderIds],
  );
  return new Map(rows.map((r) => [r.id, r]));
}

type Line = CombinedTableView["lines"][number];

async function readLines(db: Db, businessId: string, orderIds: string[]): Promise<Map<string, Line[]>> {
  const { rows } = await db.query<Line & { order_id: string }>(
    `SELECT order_id::text AS order_id, item_name, size_name, quantity, unit_price::float8 AS unit_price
       FROM public.order_items
      WHERE business_id = $1 AND order_id = ANY($2::uuid[]) AND status NOT IN ('held','cancelled')
      ORDER BY order_id, seq`,
    [businessId, orderIds],
  );
  const byOrder = new Map<string, Line[]>();
  for (const r of rows) {
    const list = byOrder.get(r.order_id) ?? [];
    list.push({ item_name: r.item_name, size_name: r.size_name, quantity: Number(r.quantity), unit_price: Number(r.unit_price) });
    byOrder.set(r.order_id, list);
  }
  return byOrder;
}

/**
 * The quote for several orders: each order's own quote (live lines, its stored rates, rounded on its own), added up.
 * Null when any id is not an order of this business. Reads only; the confirm calls it again under the locks.
 *
 * With a discount (#159) it is worked out ONCE on the combined subtotal and divided between the tables (applyDiscount);
 * each table's GST and service charge are then worked out on its own discounted subtotal. A discount that cannot be applied
 * (more than the bill, or one table left at Nu. 0) comes back as `{ error }` instead of a quote.
 */
export async function buildGroupQuote(db: Db, businessId: string, orderIds: string[], discount: CheckedDiscount | null = null): Promise<GroupQuote | null> {
  const quote = await quoteGroup(db, businessId, orderIds, discount);
  return quote && !("error" in quote) ? quote : null;
}

/** buildGroupQuote, but a discount that cannot be applied says why instead of returning null. */
export async function quoteGroup(
  db: Db,
  businessId: string,
  orderIds: string[],
  discount: CheckedDiscount | null,
): Promise<GroupQuote | { error: string } | null> {
  const facts = await readFacts(db, businessId, orderIds);
  const plain: GroupQuote["tables"] = [];
  for (const id of orderIds) {
    const fact = facts.get(id);
    const quote = fact ? await buildQuote(db, businessId, id) : null;
    if (!fact || !quote) return null;
    plain.push({ ...quote, table_number: fact.table_number });
  }
  const applied = applyDiscount(plain, discount, (q) => `Table ${q.table_number}`);
  if (!applied.ok) return { error: applied.error };
  const tables = applied.quotes;
  const sum = (pick: (q: CheckoutQuote) => number) => fromCents(tables.reduce((total, q) => total + toCents(pick(q)), 0));
  return {
    tables,
    subtotal: sum((q) => q.subtotal),
    discount: sum((q) => q.discount),
    discount_info: discount,
    gst: sum((q) => q.gst),
    service_charge: sum((q) => q.service_charge),
    total: sum((q) => q.total),
    calc_policy_version: CALC_POLICY_VERSION,
    fingerprint: sha256(JSON.stringify({ v: 1, type: "combined", orders: tables.map((q) => [q.order_id, q.fingerprint]) })),
  };
}

type Readiness = { ready: true } | { ready: false; code: NonNullable<CombinedFailure["code"]>; reason: string };

/**
 * Can this order be one of the tables of a combined payment? The same checks the confirm makes, in the same order.
 * `leftover` = a payment row already exists for it (from older code, or a finished payment): that table is finished on
 * its own first. Call it after the order lock when it matters (the confirm); the screens call it without one.
 */
async function readiness(
  db: Db,
  businessId: string,
  quote: CheckoutQuote & { payment_status: string },
  fact: OrderFacts,
  leftover: boolean,
): Promise<Readiness> {
  const table = `Table ${fact.table_number}`;
  if (fact.is_test) return { ready: false, code: "invalid", reason: `${table} is a practice order and cannot be paid` };
  if (quote.payment_status !== "pending") {
    return { ready: false, code: "not_pending", reason: `${table} is already paid or no longer open` };
  }
  if (leftover) {
    return { ready: false, code: "not_pending", reason: `${table} has a payment on record from an older version. Finish it on its own first` };
  }
  // Packaging is on a table's own payment only: the group's record has no place for it, so such a table is paid on its own.
  if (quote.packaging > 0) {
    return { ready: false, code: "invalid", reason: `${table} has packaging on its bill. Pay it on its own, or waive the packaging first` };
  }
  const block = await largeOrderBlock(db, businessId, quote.order_id);
  if (block.blocked) {
    return { ready: false, code: "large_order", reason: `A large order at table ${block.tableNumber} is waiting for your answer` };
  }
  const { rows } = await db.query<{ portions: number }>(
    `SELECT coalesce(sum(quantity), 0)::int AS portions FROM public.order_items
      WHERE order_id = $1 AND business_id = $2 AND status IN ('pending','preparing','ready')`,
    [quote.order_id, businessId],
  );
  const unserved = rows[0]?.portions ?? 0;
  if (unserved > 0) {
    return { ready: false, code: "unserved", reason: `${table} has ${unserved} item${unserved === 1 ? "" : "s"} not served yet` };
  }
  if (!(quote.total > 0)) return { ready: false, code: "invalid", reason: `${table} has nothing to pay (Nu. 0)` };
  return { ready: true };
}

async function leftoverPaymentIds(db: Db, businessId: string, orderIds: string[]): Promise<Set<string>> {
  const { rows } = await db.query<{ order_id: string }>(
    `SELECT order_id::text AS order_id FROM public.payments WHERE business_id = $1 AND order_id = ANY($2::uuid[])`,
    [businessId, orderIds],
  );
  return new Set(rows.map((r) => r.order_id));
}

function viewOf(
  quote: CheckoutQuote & { table_number: string },
  lines: Line[] | undefined,
  state: Readiness,
): CombinedTableView {
  return {
    order_id: quote.order_id,
    table_number: quote.table_number,
    gst_rate: quote.gst_rate,
    service_charge_rate: quote.service_charge_rate,
    lines: lines ?? [],
    subtotal: quote.subtotal,
    discount: quote.discount,
    gst: quote.gst,
    service_charge: quote.service_charge,
    total: quote.total,
    ready: state.ready,
    reason: state.ready ? null : state.reason,
  };
}

/**
 * One cheap query for the payment dialog's button: is there any other open, non-practice table this one could be paid
 * together with? It only decides whether to show "Combine tables"; the full list (listCombineOptions) is read when the
 * owner actually opens the picker.
 */
export async function hasCombineCandidate(businessId: string, orderId: string): Promise<boolean> {
  const { rows } = await pool.query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM public.orders
        WHERE business_id = $1 AND payment_status = 'pending' AND id <> $2 AND NOT is_test AND kind = 'table'
     ) AND EXISTS (SELECT 1 FROM public.orders WHERE id = $2 AND business_id = $1 AND kind = 'table') AS found`,
    [businessId, orderId],
  );
  return rows[0]?.found === true;
}

/**
 * The other open tables of this restaurant that the owner could add to the payment of `orderId`, each with its dishes,
 * charges and amount due, and (when it cannot be added yet) why. Reads only. The order being paid is not in the list.
 */
export async function listCombineOptions(businessId: string, orderId: string): Promise<CombinedTableView[]> {
  const { rows: others } = await pool.query<{ id: string }>(
    `SELECT id::text AS id FROM public.orders
      WHERE business_id = $1 AND payment_status = 'pending' AND id <> $2 AND NOT is_test AND kind = 'table'
      ORDER BY created_at, id LIMIT 60`,
    [businessId, orderId],
  );
  const ids = others.map((r) => r.id);
  if (ids.length === 0) return [];
  const [facts, lines, leftovers] = await Promise.all([
    readFacts(pool, businessId, ids),
    readLines(pool, businessId, ids),
    leftoverPaymentIds(pool, businessId, ids),
  ]);
  const views: CombinedTableView[] = [];
  for (const id of ids) {
    const fact = facts.get(id);
    const quote = await buildQuote(pool, businessId, id);
    if (!fact || !quote) continue;
    const state = await readiness(pool, businessId, quote, fact, leftovers.has(id));
    views.push(viewOf({ ...quote, table_number: fact.table_number }, lines.get(id), state));
  }
  return views.sort((a, b) => compareTableNumbers(a.table_number, b.table_number) || a.order_id.localeCompare(b.order_id));
}

/**
 * The review the owner sees before confirming: every selected table's dishes and charges, and the one combined total.
 * With a discount (#159, already checked by the caller) each table shows its share and the charges on what is left; a
 * discount that cannot be applied comes back as `{ error }` with the reason in plain words.
 */
export async function readCombinedReview(
  businessId: string,
  orderIds: string[],
  discount: CheckedDiscount | null = null,
): Promise<{ tables: CombinedTableView[]; quote: GroupQuote } | { error: string } | null> {
  const quote = await quoteGroup(pool, businessId, orderIds, discount);
  if (!quote) return null;
  if ("error" in quote) return { error: quote.error };
  const [facts, lines, leftovers] = await Promise.all([
    readFacts(pool, businessId, orderIds),
    readLines(pool, businessId, orderIds),
    leftoverPaymentIds(pool, businessId, orderIds),
  ]);
  const tables: CombinedTableView[] = [];
  for (const table of quote.tables) {
    const fact = facts.get(table.order_id)!;
    tables.push(viewOf(table, lines.get(table.order_id), await readiness(pool, businessId, table, fact, leftovers.has(table.order_id))));
  }
  tables.sort((a, b) => compareTableNumbers(a.table_number, b.table_number) || a.order_id.localeCompare(b.order_id));
  return { tables, quote };
}

// ---------------------------------------------------------------------------------------------------------------------
// Taking the payment
// ---------------------------------------------------------------------------------------------------------------------

type CombinedInput = {
  businessId: string;
  /** The owner who confirmed it (recorded on the request row and on the group). */
  actorUserId: string;
  /** Every table of the payment, including the one the owner started from. */
  orderIds: string[];
  requestId: string | null | undefined;
  /** The fingerprint of the GROUP quote the owner reviewed (GroupQuote.fingerprint). */
  quoteFingerprint: string | null | undefined;
  /** Exactly one payer, for the combined total. */
  participants: PaymentParticipant[];
  /** Who is taking the payment. Required: the payments and their audit record commit together (docs/plans/audit-logging.md, section 7). */
  audit: AuditContext;
  /** What the caller was let through on, checked again inside the transaction (lib/auth/entitlement.ts). */
  entitlement?: Entitlement;
  /** A checkout discount over the whole combined bill as the browser sent it (#159): checked here, never trusted. */
  discount?: unknown;
  /** The permission a discount needs (payment:discount), checked again inside the transaction when there is a discount. */
  discountEntitlement?: Entitlement;
};

const RELOAD: CombinedFailure = {
  ok: false,
  code: "reload",
  error: "This page is out of date. Reload it and start the payment again.",
};

// Thrown inside the transaction when the request row could not be inserted: the whole payment rolls back.
class RequestRace extends Error {}

async function readGroup(db: Db, businessId: string, groupId: string): Promise<{ group: PaymentGroupRow; payments: Payment[] } | null> {
  const { rows } = await db.query<PaymentGroupRow>(
    `SELECT id::text AS id, created_at, total_amount::float8 AS total_amount, order_count
       FROM public.payment_groups WHERE id = $1 AND business_id = $2`,
    [groupId, businessId],
  );
  if (!rows[0]) return null;
  const { rows: payments } = await db.query<Payment>(
    `SELECT * FROM public.payments WHERE payment_group_id = $1 AND business_id = $2 ORDER BY created_at, id`,
    [groupId, businessId],
  );
  return { group: rows[0], payments };
}

// The answer for a request id that already has a recorded outcome.
async function answerFromRecorded(
  db: Db,
  businessId: string,
  row: CheckoutRequestRow,
  fingerprint: string,
): Promise<RecordedCombined | CombinedFailure> {
  if (row.state === "cancelled") {
    return { ok: false, code: "cancelled", error: "This payment was abandoned. Start a new checkout." };
  }
  if (row.request_fingerprint !== fingerprint || !row.payment_group_id) {
    return { ok: false, code: "different", error: "This request was already used for a different payment. Reload the page and start again." };
  }
  const found = await readGroup(db, businessId, row.payment_group_id);
  if (!found) return { ok: false, code: "not_found", error: "The recorded payment could not be found" };
  return { ok: true, group: found.group, payments: found.payments, alreadyRecorded: true };
}

export async function recordCombinedPayment(input: CombinedInput): Promise<RecordedCombined | CombinedFailure> {
  // What can be checked from the request alone, before any order is touched.
  if (!isValidRequestId(input.requestId) || !input.quoteFingerprint) return RELOAD;
  const requestId = input.requestId;
  const quoteFingerprint = input.quoteFingerprint;
  const orderIds = normaliseOrderIds(input.orderIds);
  if (!orderIds) return { ok: false, code: "invalid", error: "One of the tables is not valid. Reload the page." };
  if (orderIds.length < MIN_COMBINED_TABLES) {
    return { ok: false, code: "invalid", error: "Choose at least two different tables to pay together." };
  }
  if (orderIds.length > MAX_COMBINED_TABLES) {
    return { ok: false, code: "invalid", error: `At most ${MAX_COMBINED_TABLES} tables can be paid together.` };
  }
  // One payer for the combined total (Split bill stays a single-table feature).
  const badPayers = payerProblem("pay_all", "none", input.participants);
  if (badPayers) return { ok: false, code: "invalid", error: badPayers };
  const payer = input.participants[0];

  // A discount, if any: strictly checked from the request alone (each table's share is worked out under the locks).
  let discount: CheckedDiscount | null = null;
  if (input.discount !== undefined && input.discount !== null) {
    const parsed = parseDiscountInput(input.discount);
    if (!parsed.ok) return { ok: false, code: "invalid", error: parsed.error };
    discount = parsed.discount;
  }

  const fingerprint = requestFingerprint({
    type: "combined",
    orderIds,
    quoteFingerprint,
    paymentMode: "pay_all",
    splitStrategy: "none",
    participants: input.participants,
    discount,
  });

  try {
    return await withTransaction(async (client): Promise<RecordedCombined | CombinedFailure> => {
      // 0. The permission (if this person acts on one) is checked again where the money moves, before anything is locked.
      // A discount needs its own permission (payment:discount), checked here too.
      await assertEntitled(client, input.entitlement, orderIds);
      if (discount) await assertEntitled(client, input.discountEntitlement, orderIds);
      // 1. Lock EVERY order first, in id order, before reconciling or reading any of them.
      for (const id of orderIds) {
        if (!(await lockOrderRow(client, input.businessId, id))) {
          return { ok: false, code: "not_found", error: "One of the tables was not found. Nothing was paid." };
        }
      }

      // 1b. The business day (plan 4.4): the settings row shared, after every order lock, so a close that is running waits for this
      // payment and a payment that waited for a close is stamped after it.
      await lockOpenDayShared(client, input.businessId);

      // 2. The request id: a completed request is answered from its recorded group (also when the switch is off).
      const recorded = await findCheckoutRequest(client, input.businessId, requestId);
      if (recorded) return answerFromRecorded(client, input.businessId, recorded, fingerprint);

      // 3. Only NEW combined payments need the switch.
      if (!combinedBillingEnabled()) {
        return { ok: false, code: "disabled", error: "Paying several tables together is switched off. Pay each table on its own." };
      }
      // A recorded discounted payment was answered above; only NEW ones need the discount switch.
      if (discount && !checkoutDiscountsEnabled()) {
        return { ok: false, code: "disabled", error: "Discounts are switched off. Take the payment without a discount." };
      }

      // 4. Bring every order up to date (anything the previous app version wrote), in the same id order.
      for (const id of orderIds) {
        const refused = await reconcileOrderForChange(client, input.businessId, id);
        if (refused) {
          return refused.code === "not_found"
            ? { ok: false, code: "not_found", error: "One of the tables was not found. Nothing was paid." }
            : { ok: false, code: "changed", error: `${refused.error} Nothing was paid.` };
        }
      }

      // 5. The bill as it is now, from live lines and each order's own stored rates.
      const worked = await quoteGroup(client, input.businessId, orderIds, discount);
      if (!worked) return { ok: false, code: "not_found", error: "One of the tables was not found. Nothing was paid." };
      if ("error" in worked) return { ok: false, code: "invalid", error: `${worked.error}. Nothing was paid.` };
      const quote = worked;
      const facts = await readFacts(client, input.businessId, orderIds);
      const leftovers = await leftoverPaymentIds(client, input.businessId, orderIds);

      // 6. EVERY table must pass; the first that does not refuses the whole payment, and nothing has been written yet.
      for (const table of quote.tables) {
        const state = await readiness(client, input.businessId, table, facts.get(table.order_id)!, leftovers.has(table.order_id));
        if (!state.ready) return { ok: false, code: state.code, error: `${state.reason}. Nothing was paid.` };
      }

      // 7. The owner confirmed exactly this set of tables and these bills.
      if (quote.fingerprint !== quoteFingerprint) {
        return {
          ok: false,
          code: "changed",
          error: "A table changed since you reviewed it. Close this window and check the bills again. Nothing was paid.",
        };
      }
      const paid = round2(Number(payer.amount || 0));
      if (Math.abs(paid - quote.total) > MONEY_TOLERANCE) {
        return {
          ok: false,
          code: "changed",
          error: `The combined bill is ${money(quote.total)} now, not ${money(paid)}. Close this window and check the bills again. Nothing was paid.`,
        };
      }

      // 8. Write it all. One payment time for the group and every row.
      const { rows: clock } = await client.query<{ t: Date }>(`SELECT clock_timestamp() AS t`);
      const paidAt = clock[0].t;
      const lines = await readLines(client, input.businessId, orderIds);
      const snapshot = {
        version: 1,
        calc_policy_version: quote.calc_policy_version,
        // What was typed for the whole bill; each table's own share is in its `discount` below.
        discount: discount ? { type: discount.type, value: discount.value, reason: discount.reason, total: quote.discount } : null,
        tables: quote.tables.map((table) => ({
          order_id: table.order_id,
          table_number: table.table_number,
          gst_rate: table.gst_rate,
          service_charge_rate: table.service_charge_rate,
          lines: lines.get(table.order_id) ?? [],
          subtotal: table.subtotal,
          discount: table.discount,
          gst: table.gst,
          service_charge: table.service_charge,
          total: table.total,
        })),
      };
      const header = {
        phone_number: payer.phone_number?.trim() || null,
        journal_number: payer.bank_name === "Cash" ? null : (payer.journal_number?.trim() ?? null),
        bank_name: payer.bank_name,
      };
      const groupPayer = [{ ...payer, amount: quote.total }];
      const insertedGroup = await client.query<{ id: string }>(
        `INSERT INTO public.payment_groups
           (business_id, created_by, phone_number, journal_number, bank_name, participants_json, order_count,
            subtotal_before_discount, discount_total, gst_total, service_charge_total, total_amount,
            calc_policy_version, receipt_snapshot, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15)
         RETURNING id::text AS id`,
        [
          input.businessId,
          input.actorUserId,
          header.phone_number,
          header.journal_number,
          header.bank_name,
          JSON.stringify(groupPayer),
          orderIds.length,
          quote.subtotal,
          quote.discount,
          quote.gst,
          quote.service_charge,
          quote.total,
          quote.calc_policy_version,
          JSON.stringify(snapshot),
          paidAt,
        ],
      );
      const groupId = insertedGroup.rows[0].id;

      // One payment row per order, in id order, each with ONLY its own order's amount and its own snapshot. The order is
      // completed through the same UPDATE as a single payment, so the existing trigger closes its table's session as paid.
      for (const table of quote.tables) {
        await client.query(
          `INSERT INTO public.payments
             (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count,
              participants_json, phone_number, journal_number, bank_name, payment_group_id, created_at,
              calc_policy_version, subtotal_before_discount, discount_amount, gst_base, service_charge_base,
              gst_amount, service_charge_amount, net_due,
              discount_type, discount_entered_value, discount_reason, discount_by)
           VALUES ($1, $2, 'pay_all', 'none', $3, 1, $4::jsonb, $5, $6, $7, $8, $9,
                   $10, $11, $12, $13, $14, $15, $16, $17,
                   $18, $19, $20, $21)`,
          [
            table.order_id,
            input.businessId,
            table.total,
            JSON.stringify([{ ...payer, amount: table.total }]),
            header.phone_number,
            header.journal_number,
            header.bank_name,
            groupId,
            paidAt,
            table.calc_policy_version,
            table.subtotal,
            table.discount,
            round2(table.subtotal - table.discount), // GST and service charge are worked out on the discounted subtotal
            round2(table.subtotal - table.discount),
            table.gst,
            table.service_charge,
            table.total,
            // The discount that was typed is on every table's row (its own share is in discount_amount), so any one
            // receipt and the group receipt can show the reason.
            discount?.type ?? null,
            discount?.value ?? null,
            discount?.reason ?? null,
            discount ? input.actorUserId : null,
          ],
        );
        const done = await client.query(
          `UPDATE public.orders SET payment_status = 'completed', updated_at = now()
            WHERE id = $1 AND business_id = $2 AND payment_status = 'pending'`,
          [table.order_id, input.businessId],
        );
        // Cannot happen under the locks; if it ever did, throwing rolls the whole group back.
        if (done.rowCount !== 1) throw new Error("An order could not be marked paid");
      }

      // The record of the payment, in the same transaction: if it cannot be written, nothing is paid.
      const tableList = tablesLabel(quote.tables.map((t) => t.table_number));
      await recordAudit(client, input.audit, {
        action: "payment.combined.record",
        target: { type: "payment", id: groupId, label: tableList },
        changes: {
          amount: { from: null, to: quote.total },
          method: { from: null, to: payer.bank_name },
        },
        detail: { tables: tableList, table_count: quote.tables.length },
      });
      // A discount is its own record, in the same transaction: who gave how much off the whole bill, and why.
      if (discount) {
        await recordAudit(client, input.audit, {
          action: "payment.discount.apply",
          target: { type: "payment", id: groupId, label: tableList },
          changes: { amount: { from: null, to: quote.discount } },
          detail: { reason: discount.reason },
        });
      }

      // The request row is written LAST. If the id already has a row (Abandon or another attempt won), everything rolls
      // back, the record of the payment with it, and the answer comes from the row that is there.
      const wrote = await insertCompletedGroupRequest(client, {
        businessId: input.businessId,
        requestId,
        actorUserId: input.actorUserId,
        fingerprint,
        groupId,
      });
      if (!wrote) throw new RequestRace();

      const found = await readGroup(client, input.businessId, groupId);
      if (!found) throw new Error("The recorded payment could not be read back");
      return { ok: true, group: found.group, payments: found.payments, alreadyRecorded: false };
    });
  } catch (error) {
    if (error instanceof RequestRace) {
      const row = await findCheckoutRequest(pool, input.businessId, requestId);
      if (row) return answerFromRecorded(pool, input.businessId, row, fingerprint);
      return { ok: false, code: "busy", error: "This payment is being recorded. Please try again." };
    }
    const dbCode = (error as { code?: string } | null)?.code;
    // 55P03: a lock timed out; 40P01: a deadlock with something outside this path. Nothing was written either way.
    if (dbCode === "55P03" || dbCode === "40P01") {
      return { ok: false, code: "busy", error: "A table is being changed by someone else. Nothing was paid. Please try again." };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Group edit: the payer details of a combined payment, on the group and on every row, all or nothing
// ---------------------------------------------------------------------------------------------------------------------

export type GroupPayerUpdate = { phone_number?: string; journal_number?: string; bank_name?: string };

export type GroupEditResult = { ok: true; participant: PaymentParticipant } | { ok: false; error: string };

/**
 * Change who paid and how, for the whole combined payment at once. Only the payer's phone number, payment method and
 * journal number change (on the group, on every payment row and in each row's participants): never an amount, the
 * split mode, the tables or the snapshot. The group and its rows are locked in id order, so two edits cannot interleave,
 * and the whole change is one transaction: it applies to every row or to none.
 */
export async function updateGroupPayer(input: { businessId: string; groupId: string; updates: GroupPayerUpdate; audit: AuditContext; entitlement?: Entitlement }): Promise<GroupEditResult> {
  const groupId = typeof input.groupId === "string" ? input.groupId.trim().toLowerCase() : "";
  if (!UUID.test(groupId)) return { ok: false, error: "Payment not found" };
  const { updates } = input;
  // The browser sends these; anything that is not text is refused here instead of throwing further down.
  if (!updates || typeof updates !== "object") return { ok: false, error: "Nothing to change" };
  for (const key of ["phone_number", "journal_number", "bank_name"] as const) {
    if (updates[key] !== undefined && typeof updates[key] !== "string") {
      return { ok: false, error: "The payer details are not valid" };
    }
  }
  if (updates.bank_name !== undefined && !BANK_OPTIONS.includes(updates.bank_name as PaymentParticipant["bank_name"])) {
    return { ok: false, error: "Payer payment method is not recognised" };
  }

  return withTransaction(async (client): Promise<GroupEditResult> => {
    // The permission (if this person acts on one) is checked again where the payment is changed, before it is locked.
    await assertEntitled(client, input.entitlement);
    const { rows: groups } = await client.query<{ participants_json: PaymentParticipant[] | null }>(
      `SELECT participants_json FROM public.payment_groups WHERE id = $1 AND business_id = $2 FOR UPDATE`,
      [groupId, input.businessId],
    );
    if (!groups[0]) return { ok: false, error: "Payment not found" };
    const { rows: rowsOfGroup } = await client.query<{ id: string; participants_json: PaymentParticipant[] | null }>(
      `SELECT id::text AS id, participants_json FROM public.payments
        WHERE payment_group_id = $1 AND business_id = $2 ORDER BY id FOR UPDATE`,
      [groupId, input.businessId],
    );

    const current = (Array.isArray(groups[0].participants_json) ? groups[0].participants_json : [])[0];
    if (!current) return { ok: false, error: "This payment has no payer on record to edit" };
    const next: PaymentParticipant = {
      ...current,
      ...(updates.phone_number !== undefined ? { phone_number: updates.phone_number.trim() } : {}),
      ...(updates.bank_name !== undefined
        ? {
            bank_name: updates.bank_name as PaymentParticipant["bank_name"],
            ...(updates.bank_name === "Cash" ? { journal_number: null } : {}),
          }
        : {}),
      ...(updates.journal_number !== undefined ? { journal_number: updates.journal_number.trim() || null } : {}),
    };
    if (next.bank_name === "Cash") next.journal_number = null;
    if (next.bank_name !== "Cash" && !next.phone_number?.trim()) {
      return { ok: false, error: "Phone number is required for non-cash payments" };
    }
    if (next.bank_name !== "Cash" && !next.journal_number?.trim()) {
      return { ok: false, error: "Journal number is required for non-cash payment methods" };
    }

    const header = {
      phone_number: next.phone_number?.trim() || null,
      journal_number: next.bank_name === "Cash" ? null : (next.journal_number?.trim() ?? null),
      bank_name: next.bank_name,
    };
    // Each row keeps its own amount; only the payer's details are copied over.
    for (const row of rowsOfGroup) {
      const own = (Array.isArray(row.participants_json) ? row.participants_json : [])[0] ?? current;
      await client.query(
        `UPDATE public.payments
            SET participants_json = $3::jsonb, phone_number = $4, journal_number = $5, bank_name = $6
          WHERE id = $1 AND business_id = $2`,
        [row.id, input.businessId, JSON.stringify([{ ...own, phone_number: next.phone_number, journal_number: next.journal_number, bank_name: next.bank_name }]), header.phone_number, header.journal_number, header.bank_name],
      );
    }
    await client.query(
      `UPDATE public.payment_groups
          SET participants_json = $3::jsonb, phone_number = $4, journal_number = $5, bank_name = $6
        WHERE id = $1 AND business_id = $2`,
      [groupId, input.businessId, JSON.stringify([next]), header.phone_number, header.journal_number, header.bank_name],
    );

    // Which fields were corrected, never their values (phone and journal numbers are personal and payment details).
    const fields = (["phone_number", "journal_number", "bank_name"] as const).filter((key) => (current[key] ?? null) !== (next[key] ?? null));
    if (fields.length > 0) {
      const { rows: tables } = await client.query<{ table_number: string | null }>(
        `SELECT t.table_number FROM public.payments p
           JOIN public.orders o ON o.id = p.order_id
           LEFT JOIN public.restaurant_tables t ON t.id = o.table_id AND t.business_id = o.business_id
          WHERE p.payment_group_id = $1 AND p.business_id = $2 ORDER BY t.table_number`,
        [groupId, input.businessId],
      );
      const tableList = tablesLabel(tables.map((t) => t.table_number));
      await recordAudit(client, input.audit, {
        action: "payment.combined.payer.update",
        target: { type: "payment", id: groupId, label: tableList },
        changes: diffChanges({ method: current.bank_name }, { method: next.bank_name }, ["method"]),
        detail: { tables: tableList, fields },
      });
    }
    return { ok: true, participant: next };
  });
}

/** "Tables 4 and 7" for the record: the tables a combined payment covered, in the words a person would use. */
function tablesLabel(numbers: Array<string | number | null | undefined>): string {
  const names = numbers
    .map((n) => (n === null || n === undefined || n === "" ? "?" : String(n)))
    .sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
  if (names.length <= 1) return `Table ${names[0] ?? "?"}`;
  return `Tables ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
