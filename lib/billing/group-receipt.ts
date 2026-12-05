// The rows behind the receipt of a combined payment (billing 2/5, issue #156): the group and every table's payment,
// order and table number. Every read is filtered by the restaurant (there is no row-level security), so a group of
// another restaurant is "not found".

import { query } from "@/lib/db";
import { compareTableNumbers } from "@/lib/utils/table-sort";

export type GroupReceiptTableRow = {
  payment_id: string;
  order_id: string;
  table_number: string;
  items: unknown;
  order_subtotal: number;
  gst_rate: number | null;
  service_charge_rate: number | null;
  total_amount: number;
  calc_policy_version: number | null;
  subtotal_before_discount: number | null;
  discount_amount: number | null;
  gst_amount: number | null;
  service_charge_amount: number | null;
  net_due: number | null;
};

export type GroupReceiptRows = {
  group: {
    id: string;
    created_at: string;
    total_amount: number;
    participants_json: unknown;
    discount_reason: string | null;
  };
  tables: GroupReceiptTableRow[];
};

export async function readGroupReceipt(businessId: string, groupId: string): Promise<GroupReceiptRows | null> {
  const groups = await query<GroupReceiptRows["group"]>(
    `SELECT g.id, g.created_at, g.total_amount::float8 AS total_amount, g.participants_json,
            (SELECT p.discount_reason FROM public.payments p
              WHERE p.payment_group_id = g.id AND p.business_id = g.business_id AND p.discount_reason IS NOT NULL
              LIMIT 1) AS discount_reason
       FROM public.payment_groups g
      WHERE g.id = $1 AND g.business_id = $2`,
    [groupId, businessId],
  );
  if (!groups[0]) return null;

  const tables = await query<GroupReceiptTableRow>(
    `SELECT p.id AS payment_id, o.id AS order_id, t.table_number, o.items, o.subtotal::float8 AS order_subtotal,
            o.gst_rate::float8 AS gst_rate, o.service_charge_rate::float8 AS service_charge_rate,
            p.total_amount::float8 AS total_amount, p.calc_policy_version,
            p.subtotal_before_discount::float8 AS subtotal_before_discount, p.discount_amount::float8 AS discount_amount,
            p.gst_amount::float8 AS gst_amount, p.service_charge_amount::float8 AS service_charge_amount,
            p.net_due::float8 AS net_due
       FROM public.payments p
       JOIN public.orders o ON o.id = p.order_id AND o.business_id = p.business_id
       JOIN public.restaurant_tables t ON t.id = o.table_id AND t.business_id = p.business_id
      WHERE p.payment_group_id = $1 AND p.business_id = $2
      ORDER BY p.created_at, p.id`,
    [groupId, businessId],
  );
  // The rows of one group share a payment time, so the database order among them is arbitrary: list the tables in
  // their natural order (1, 2, 10), then by payment id for a stable tie.
  tables.sort((a, b) => compareTableNumbers(a.table_number, b.table_number) || a.payment_id.localeCompare(b.payment_id));
  return { group: groups[0], tables };
}
