// lib/orders/takeaway.ts
//
// Takeaway orders (pickup or delivery): an order with no table, a customer, and packaging from the owner's list.
//
// A takeaway is "open" while it is unfinished and finished (payment_status 'completed') when it is BOTH paid AND every
// dish has been served. It can be paid before it is made or after it is handed over, so the payment alone never closes it
// (lib/orders/payment.ts and migration 059 do that). Until then it stays in the kitchen's and the bar's queues.
//
// Everything that changes lines goes through lib/orders/service.ts (the one place that does), so the stations, the live
// stream and the audit trail see a takeaway's dishes exactly as they see a table's.
import type { PoolClient } from "pg";
import { pool, withTransaction } from "@/lib/db";
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit } from "@/lib/audit/record";
import {
  cancelBillLines,
  describeDbError,
  lockOrder,
  reconcileOrderForChange,
  refreshOrder,
  resolvePackaging,
  takeawayIsPaid,
  writePackaging,
  type ServiceError,
  type TakeawayInput,
} from "@/lib/orders/service";
import { writeOffEmptyBill } from "@/lib/sessions/service";
import type { OrderItemDetail } from "@/lib/types/order";

// ---------------------------------------------------------------------------
// The customer's details
// ---------------------------------------------------------------------------

export type RawTakeawayInput = {
  name: unknown;
  phone: unknown;
  handover: unknown;
  location: unknown;
  waived: unknown;
  packaging: unknown;
};

const clean = (value: unknown): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";

/**
 * Check and clean what staff typed for a takeaway. Pure. The name is 1 to 80 characters; the phone is 5 to 30 characters of
 * digits, spaces and + - ( ) . with at least 5 digits; a delivery needs a place (300 characters at most) and a pickup keeps none.
 */
export function cleanTakeawayInput(raw: RawTakeawayInput): { ok: true; value: TakeawayInput } | { ok: false; error: string } {
  const name = clean(raw.name);
  if (name.length < 1 || name.length > 80) return { ok: false, error: "Enter the customer's name (80 characters at most)" };
  const phone = clean(raw.phone);
  if (phone.length < 5 || phone.length > 30 || !/^[0-9+\-().\s]+$/.test(phone) || phone.replace(/\D/g, "").length < 5) {
    return { ok: false, error: "Enter a phone number we can call (at least 5 digits)" };
  }
  if (raw.handover !== "pickup" && raw.handover !== "delivery") return { ok: false, error: "Choose pickup or delivery" };
  let location: string | null = null;
  if (raw.handover === "delivery") {
    location = clean(raw.location);
    if (location.length < 1) return { ok: false, error: "Enter where it is going" };
    if (location.length > 300) return { ok: false, error: "The delivery place is too long (300 characters at most)" };
  }
  const packaging = cleanPackagingChoices(raw.packaging);
  if (!packaging.ok) return packaging;
  return { ok: true, value: { name, phone, handover: raw.handover, location, waived: raw.waived === true, packaging: packaging.value } };
}

/** The packaging chosen from the owner's list (an option and a quantity each, 30 entries at most). Pure; the quantity range is checked with the list. */
export function cleanPackagingChoices(raw: unknown): { ok: true; value: TakeawayInput["packaging"] } | { ok: false; error: string } {
  const packaging: TakeawayInput["packaging"] = [];
  if (raw !== undefined && raw !== null) {
    if (!Array.isArray(raw) || raw.length > 30) return { ok: false, error: "Packaging could not be read" };
    for (const p of raw as unknown[]) {
      const entry = p as { optionId?: unknown; quantity?: unknown } | null;
      if (!entry || typeof entry.optionId !== "string" || !/^[0-9a-f-]{36}$/i.test(entry.optionId) || typeof entry.quantity !== "number") {
        return { ok: false, error: "Packaging could not be read" };
      }
      packaging.push({ optionId: entry.optionId, quantity: entry.quantity });
    }
  }
  return { ok: true, value: packaging };
}

/**
 * True when the chosen packaging cannot add a charge to the bill: every option chosen is a line that is already on it, in a
 * total quantity no larger than it has (entries for the same option are added up, as they are when saved). An empty choice
 * (taking all packaging off) qualifies. Pure; this is what stays allowed
 * while takeaway is switched off, so a mistaken charge can still be taken off or reduced.
 */
export function packagingOnlyShrinks(current: Array<{ id: string; count: number }>, choices: TakeawayInput["packaging"]): boolean {
  const have = new Map(current.map((l) => [l.id, l.count]));
  const asked = new Map<string, number>();
  for (const c of choices) asked.set(c.optionId, (asked.get(c.optionId) ?? 0) + c.quantity);
  return [...asked].every(([id, quantity]) => quantity <= (have.get(id) ?? 0));
}

// ---------------------------------------------------------------------------
// Reading the open takeaways
// ---------------------------------------------------------------------------

export type TakeawayPackagingLine = { id: string; name: string; price: number; count: number };

/** One open takeaway, in the shape the Orders screen shows. */
export type OpenTakeaway = {
  id: string;
  name: string;
  phone: string;
  handover: "pickup" | "delivery";
  location?: string;
  created_at: string;
  items: OrderItemDetail[];
  note?: string;
  packaging: TakeawayPackagingLine[];
  packagingWaived: boolean;
  /** The GST and service charge percentages the order was placed with (they stay fixed for it). */
  gstRate: number;
  serviceRate: number;
  paid: boolean;
  payMethod?: string;
};

type TakeawayRow = {
  id: string;
  customer_name: string;
  customer_phone: string;
  handover: "pickup" | "delivery";
  delivery_location: string | null;
  created_at: string;
  special_note: string | null;
  packaging_waived: boolean;
  gst_rate: number;
  service_charge_rate: number;
  paid: boolean;
  pay_method: string | null;
  items: OrderItemDetail[] | null;
  packaging: TakeawayPackagingLine[] | null;
};

/**
 * The takeaways that are not finished yet, oldest first: not paid, or paid but still being made. "Paid" is a payment row, the
 * same fact the bill uses. Dishes held for an approval and cancelled ones are not shown (they are not on the bill).
 */
export async function readTakeaways(businessId: string): Promise<OpenTakeaway[]> {
  const { rows } = await pool.query<TakeawayRow>(
    `SELECT o.id::text AS id, o.customer_name, o.customer_phone, o.handover, o.delivery_location,
            o.created_at::text AS created_at, o.special_note, o.packaging_waived,
            o.gst_rate::float8 AS gst_rate, o.service_charge_rate::float8 AS service_charge_rate,
            EXISTS (SELECT 1 FROM public.payments p WHERE p.order_id = o.id AND p.business_id = o.business_id) AS paid,
            (SELECT min(p.bank_name) FROM public.payments p WHERE p.order_id = o.id AND p.business_id = o.business_id) AS pay_method,
            (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                      'line_id', i.id::text, 'menu_item_id', i.menu_item_id, 'size_id', i.size_id,
                      'item_name', i.item_name, 'size_name', i.size_name, 'unit_price', i.unit_price,
                      'quantity', i.quantity, 'subtotal', i.subtotal, 'status', i.status,
                      'kind_at_order', i.kind_at_order, 'preparing_started_at', i.preparing_started_at,
                      'ready_at', i.ready_at, 'served_at', i.served_at, 'note', i.note)) ORDER BY i.seq)
               FROM public.order_items i
              WHERE i.order_id = o.id AND i.business_id = o.business_id AND i.status NOT IN ('held', 'cancelled')) AS items,
            (SELECT jsonb_agg(jsonb_build_object('id', p.packaging_option_id::text, 'name', p.name,
                                                 'price', p.unit_price::float8, 'count', p.quantity) ORDER BY p.name)
               FROM public.order_packaging_lines p WHERE p.order_id = o.id AND p.business_id = o.business_id) AS packaging
       FROM public.orders o
      WHERE o.business_id = $1 AND o.kind = 'takeaway' AND o.payment_status = 'pending'
      ORDER BY o.created_at, o.id`,
    [businessId],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.customer_name,
    phone: r.customer_phone,
    handover: r.handover,
    ...(r.delivery_location ? { location: r.delivery_location } : {}),
    created_at: r.created_at,
    items: (r.items ?? []).map((i) => ({ ...i, unit_price: Number(i.unit_price), subtotal: Number(i.subtotal) })),
    ...(r.special_note ? { note: r.special_note } : {}),
    // A line whose list entry was deleted has no id; its name is the key the screen can use.
    packaging: (r.packaging ?? []).map((p) => ({ ...p, id: p.id ?? p.name, price: Number(p.price) })),
    packagingWaived: r.packaging_waived,
    gstRate: Number(r.gst_rate),
    serviceRate: Number(r.service_charge_rate),
    paid: r.paid === true,
    ...(r.pay_method ? { payMethod: r.pay_method } : {}),
  }));
}

/** The restaurant's GST and service charge percentages: what a takeaway placed now will be priced with. */
export async function readTakeawayRates(businessId: string): Promise<{ gst: number; service: number }> {
  const { rows } = await pool.query<{ gst: number; service: number }>(
    `SELECT coalesce(gst_rate, 0)::float8 AS gst, coalesce(service_charge_rate, 0)::float8 AS service
       FROM public.business_information WHERE id = $1`,
    [businessId],
  );
  return { gst: Number(rows[0]?.gst ?? 0), service: Number(rows[0]?.service ?? 0) };
}

// ---------------------------------------------------------------------------
// Changing a takeaway
// ---------------------------------------------------------------------------

type Locked = { ok: true; name: string } | ServiceError;

/** Lock a takeaway that is still open, bring it up to date with the previous app version, and say whose it is. */
async function lockOpenTakeaway(client: PoolClient, businessId: string, orderId: string): Promise<Locked> {
  const order = await lockOrder(client, businessId, orderId);
  if (!order) return { ok: false, code: "not_found", error: "Takeaway not found" };
  if (order.payment_status !== "pending") return { ok: false, code: "not_pending", error: "This takeaway is finished." };
  const kind = await client.query<{ kind: string; customer_name: string | null }>(
    `SELECT kind, customer_name FROM public.orders WHERE id = $1 AND business_id = $2`,
    [orderId, businessId],
  );
  if (kind.rows[0]?.kind !== "takeaway") return { ok: false, code: "not_found", error: "Takeaway not found" };
  const refused = await reconcileOrderForChange(client, businessId, orderId);
  if (refused) return refused;
  return { ok: true, name: kind.rows[0].customer_name ?? "" };
}

const label = (name: string) => (name ? `Takeaway · ${name}` : "a takeaway");

/** Change the customer, the handover and the packaging of an unpaid takeaway. The dishes are changed with editStaffOrder. */
export async function updateTakeawayDetails(input: {
  businessId: string;
  userId: string;
  orderId: string;
  details: TakeawayInput;
  audit: AuditContext;
}): Promise<{ ok: true } | ServiceError> {
  try {
    return await withTransaction(async (client) => {
      const open = await lockOpenTakeaway(client, input.businessId, input.orderId);
      if (!open.ok) return open;
      if (await takeawayIsPaid(client, input.businessId, input.orderId)) {
        return { ok: false as const, code: "not_pending" as const, error: "This takeaway has been paid, so it cannot be changed." };
      }
      const resolved = await resolvePackaging(client, input.businessId, input.orderId, input.details.packaging);
      if (!resolved.ok) return { ok: false as const, code: "conflict" as const, error: resolved.error };
      const before = await client.query<{ total: number; waived: boolean }>(
        `SELECT total::float8 AS total, packaging_waived AS waived FROM public.orders WHERE id = $1`,
        [input.orderId],
      );
      await client.query(
        `UPDATE public.orders
            SET customer_name = $3, customer_phone = $4, handover = $5, delivery_location = $6, updated_at = now()
          WHERE id = $1 AND business_id = $2`,
        [input.orderId, input.businessId, input.details.name, input.details.phone, input.details.handover, input.details.location],
      );
      await writePackaging(client, input.businessId, input.orderId, resolved.lines, input.details.waived);
      const refreshed = await refreshOrder(client, input.businessId, input.orderId);
      await recordAudit(client, input.audit, {
        action: "order.update",
        target: { type: "order", id: input.orderId, label: label(input.details.name) },
        changes: {
          total: { from: before.rows[0]?.total ?? null, to: refreshed.total },
          // Waiving the packaging is a discount: say so when it is switched on or off.
          ...(before.rows[0] && before.rows[0].waived !== input.details.waived
            ? { packaging_waived: { from: before.rows[0].waived, to: input.details.waived } }
            : {}),
        },
        detail: { table: "Takeaway" },
      });
      return { ok: true as const };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Packaging on a table's bill (food packed to take away from a dine-in order)
// ---------------------------------------------------------------------------

export type TablePackaging = { lines: TakeawayPackagingLine[]; waived: boolean };

/** The packaging on a table's open bill: what was chosen (with its name and price at that moment) and whether it is waived. */
export async function readTablePackaging(businessId: string, orderId: string): Promise<TablePackaging | null> {
  const { rows: order } = await pool.query<{ waived: boolean }>(
    `SELECT packaging_waived AS waived FROM public.orders WHERE id = $1 AND business_id = $2 AND kind = 'table'`,
    [orderId, businessId],
  );
  if (order.length === 0) return null;
  const { rows } = await pool.query<{ id: string | null; name: string; price: number; count: number }>(
    `SELECT packaging_option_id::text AS id, name, unit_price::float8 AS price, quantity AS count
       FROM public.order_packaging_lines WHERE order_id = $1 AND business_id = $2 ORDER BY name`,
    [orderId, businessId],
  );
  return { lines: rows.map((r) => ({ id: r.id ?? "", name: r.name, price: r.price, count: r.count })), waived: order[0].waived };
}

/**
 * Pack leftovers, or food to take away, on a table's open bill: the packaging chosen from the owner's list is added to that
 * bill (the table keeps ONE bill), untaxed, and the staff may waive it. The whole choice is replaced, like a takeaway's.
 */
export async function setTablePackaging(input: {
  businessId: string;
  userId: string;
  orderId: string;
  packaging: TakeawayInput["packaging"];
  waived: boolean;
  audit: AuditContext;
}): Promise<{ ok: true } | ServiceError> {
  try {
    return await withTransaction(async (client) => {
      const order = await lockOrder(client, input.businessId, input.orderId);
      if (!order) return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      if (order.payment_status !== "pending") {
        return { ok: false as const, code: "not_pending" as const, error: "This bill is already settled." };
      }
      const info = await client.query<{ kind: string; table_number: string | null }>(
        `SELECT o.kind, t.table_number FROM public.orders o LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
          WHERE o.id = $1 AND o.business_id = $2`,
        [input.orderId, input.businessId],
      );
      if (info.rows[0]?.kind !== "table") return { ok: false as const, code: "not_found" as const, error: "Order not found" };
      const refused = await reconcileOrderForChange(client, input.businessId, input.orderId);
      if (refused) return refused;
      const resolved = await resolvePackaging(client, input.businessId, input.orderId, input.packaging);
      if (!resolved.ok) return { ok: false as const, code: "conflict" as const, error: resolved.error };
      const before = await client.query<{ total: number; waived: boolean; packaging: number }>(
        `SELECT total::float8 AS total, packaging_waived AS waived, packaging_amount::float8 AS packaging FROM public.orders WHERE id = $1`,
        [input.orderId],
      );
      await writePackaging(client, input.businessId, input.orderId, resolved.lines, input.waived);
      const refreshed = await refreshOrder(client, input.businessId, input.orderId);
      const after = await client.query<{ packaging: number }>(`SELECT packaging_amount::float8 AS packaging FROM public.orders WHERE id = $1`, [input.orderId]);
      const packagingNow = after.rows[0]?.packaging ?? 0;
      const table = info.rows[0].table_number;
      const was = before.rows[0];
      if (!was || was.total !== Number(refreshed.total) || was.waived !== input.waived || was.packaging !== packagingNow) {
        await recordAudit(client, input.audit, {
          action: "order.update",
          target: { type: "order", id: input.orderId, label: table ? `Table ${table}` : "an order" },
          changes: {
            total: { from: was?.total ?? null, to: refreshed.total },
            packaging_amount: { from: was?.packaging ?? 0, to: packagingNow },
            ...(was && was.waived !== input.waived ? { packaging_waived: { from: was.waived, to: input.waived } } : {}),
          },
          detail: { table },
        });
      }
      return { ok: true as const };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

/**
 * Hand the takeaway over to the customer (collected, or given to the rider): every ready dish becomes served. It needs at
 * least one dish and nothing still waiting or being made. A takeaway that was paid first finishes now (migration 059); one
 * to be paid on collection stays open until it is paid.
 */
export async function handOverTakeaway(input: {
  businessId: string;
  orderId: string;
}): Promise<{ ok: true; finished: boolean } | ServiceError> {
  try {
    return await withTransaction(async (client) => {
      const open = await lockOpenTakeaway(client, input.businessId, input.orderId);
      if (!open.ok) return open;
      const counts = await client.query<{ waiting: number; ready: number; served: number }>(
        `SELECT count(*) FILTER (WHERE status IN ('pending', 'preparing'))::int AS waiting,
                count(*) FILTER (WHERE status = 'ready')::int AS ready,
                count(*) FILTER (WHERE status = 'served')::int AS served
           FROM public.order_items WHERE order_id = $1 AND business_id = $2 AND status NOT IN ('held', 'cancelled')`,
        [input.orderId, input.businessId],
      );
      const c = counts.rows[0];
      if (c.waiting > 0) return { ok: false as const, code: "conflict" as const, error: "Something is still being made." };
      if (c.ready === 0 && c.served === 0) return { ok: false as const, code: "conflict" as const, error: "There is nothing to hand over." };
      if (c.ready > 0) {
        await client.query(
          `UPDATE public.order_items SET status = 'served', served_at = now()
            WHERE business_id = $1 AND order_id = $2 AND status = 'ready'`,
          [input.businessId, input.orderId],
        );
        await refreshOrder(client, input.businessId, input.orderId);
      }
      const after = await client.query<{ payment_status: string }>(
        `SELECT payment_status FROM public.orders WHERE id = $1 AND business_id = $2`,
        [input.orderId, input.businessId],
      );
      return { ok: true as const, finished: after.rows[0]?.payment_status === "completed" };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

/**
 * Cancel a takeaway nobody has paid for: its dishes are cancelled (the kitchen and the bar are told the same way as for a
 * table), and the order is cleared at Nu. 0, kept with its reason like an empty bill. A paid takeaway is refused: taking
 * money back is not done here.
 */
export async function cancelTakeaway(input: {
  businessId: string;
  userId: string;
  orderId: string;
  audit: AuditContext;
}): Promise<{ ok: true; cancelled: number } | ServiceError> {
  try {
    return await withTransaction(async (client) => {
      const open = await lockOpenTakeaway(client, input.businessId, input.orderId);
      if (!open.ok) return open;
      if (await takeawayIsPaid(client, input.businessId, input.orderId)) {
        return { ok: false as const, code: "not_pending" as const, error: "This takeaway has been paid, so it cannot be cancelled." };
      }
      const done = await cancelBillLines(client, {
        businessId: input.businessId,
        orderId: input.orderId,
        // The same reason a table's cancelled order uses, so the kitchen and the bar are told the same way.
        reason: "table_reset",
        cancelledBy: input.userId,
      });
      if (!done.ok) return done;
      // Packaging goes with it: the cleared order is Nu. 0 end to end.
      await client.query(`UPDATE public.orders SET packaging_amount = 0 WHERE id = $1 AND business_id = $2`, [input.orderId, input.businessId]);
      const cleared = await writeOffEmptyBill(client, input.businessId, input.orderId, input.userId);
      if (cleared === 0) {
        return { ok: false as const, code: "busy" as const, error: "This takeaway is being changed by someone else. Please try again." };
      }
      await recordAudit(client, input.audit, {
        action: "order.cancel",
        target: { type: "order", id: input.orderId, label: label(open.name) },
        detail: { table: "Takeaway" },
      });
      return { ok: true as const, cancelled: done.cancelled };
    });
  } catch (error) {
    const known = describeDbError(error);
    if (known) return known;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// The owner's packaging list
// ---------------------------------------------------------------------------

export type PackagingOptionRow = { id: string; name: string; price: number };

export async function listPackagingOptions(businessId: string): Promise<PackagingOptionRow[]> {
  const { rows } = await pool.query<PackagingOptionRow>(
    `SELECT id::text, name, price::float8 AS price FROM public.packaging_options
      WHERE business_id = $1 AND archived_at IS NULL ORDER BY display_order, created_at, id`,
    [businessId],
  );
  return rows;
}

/** Check a packaging name and price (pure). */
export function cleanPackaging(name: unknown, price: unknown): { ok: true; name: string; price: number } | { ok: false; error: string } {
  const n = clean(name);
  if (n.length < 1 || n.length > 60) return { ok: false, error: "Enter a name (60 characters at most)" };
  if (typeof price !== "number" || !Number.isFinite(price) || price < 0 || price > 100000) return { ok: false, error: "Enter a price of 0 or more" };
  return { ok: true, name: n, price: Math.round(price * 100) / 100 };
}

const NAME_TAKEN = "There is already packaging with that name.";

export async function createPackagingOption(input: {
  businessId: string;
  name: string;
  price: number;
}): Promise<{ ok: true; option: PackagingOptionRow } | { ok: false; error: string }> {
  try {
    const { rows } = await pool.query<PackagingOptionRow>(
      `INSERT INTO public.packaging_options (business_id, name, price, display_order)
       VALUES ($1, $2, $3, coalesce((SELECT max(display_order) + 1 FROM public.packaging_options WHERE business_id = $1), 0))
       RETURNING id::text, name, price::float8 AS price`,
      [input.businessId, input.name, input.price],
    );
    return { ok: true, option: rows[0] };
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return { ok: false, error: NAME_TAKEN };
    throw error;
  }
}

export async function updatePackagingOption(input: {
  businessId: string;
  id: string;
  name: string;
  price: number;
}): Promise<{ ok: true; option: PackagingOptionRow; before: PackagingOptionRow } | { ok: false; error: string }> {
  try {
    return await withTransaction(async (client) => {
      const before = await client.query<PackagingOptionRow>(
        `SELECT id::text, name, price::float8 AS price FROM public.packaging_options
          WHERE id = $1 AND business_id = $2 AND archived_at IS NULL FOR UPDATE`,
        [input.id, input.businessId],
      );
      if (!before.rows[0]) return { ok: false as const, error: "That packaging is not on the list any more." };
      const { rows } = await client.query<PackagingOptionRow>(
        `UPDATE public.packaging_options SET name = $3, price = $4, updated_at = now()
          WHERE id = $1 AND business_id = $2 RETURNING id::text, name, price::float8 AS price`,
        [input.id, input.businessId, input.name, input.price],
      );
      return { ok: true as const, option: rows[0], before: before.rows[0] };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return { ok: false, error: NAME_TAKEN };
    throw error;
  }
}

/** Removing packaging archives it: takeaways that used it keep their copy, and it leaves the list. */
export async function archivePackagingOption(input: {
  businessId: string;
  id: string;
}): Promise<{ ok: true; option: PackagingOptionRow } | { ok: false; error: string }> {
  const { rows } = await pool.query<PackagingOptionRow>(
    `UPDATE public.packaging_options SET archived_at = now(), updated_at = now()
      WHERE id = $1 AND business_id = $2 AND archived_at IS NULL RETURNING id::text, name, price::float8 AS price`,
    [input.id, input.businessId],
  );
  return rows[0] ? { ok: true, option: rows[0] } : { ok: false, error: "That packaging is not on the list any more." };
}
