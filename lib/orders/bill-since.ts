// "Since" time of a bill (plan next-party 3.1): when its first dish was placed. Every staff screen shows it beside the
// table ("Table 1 · 3:30 pm") so two groups' bills at one table can be told apart, and a bill with one group looks the
// same way. `orders.created_at` is not used: its default is a timestamp without a zone (001_schema.sql).
import { pool } from "@/lib/db";

const isoOf = (value: string | Date): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

/** The since time of each of these bills (a bill with no dish yet is left out of the map). */
export async function readBillSince(businessId: string, orderIds: string[]): Promise<Map<string, string>> {
  const since = new Map<string, string>();
  if (orderIds.length === 0) return since;
  const { rows } = await pool.query<{ order_id: string; since: string | Date }>(
    `SELECT i.order_id::text AS order_id, min(i.placed_at) AS since
       FROM public.order_items i
      WHERE i.business_id = $1 AND i.order_id = ANY($2::uuid[])
      GROUP BY i.order_id`,
    [businessId, orderIds],
  );
  for (const row of rows) since.set(row.order_id, isoOf(row.since));
  return since;
}
