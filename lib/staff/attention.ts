// lib/staff/attention.ts
// What is waiting for this staff member right now (plan "staff notifications", 5.1). The staff app's alert centre
// reads it on every live signal and every 15 seconds, rings for an item it has not seen before, counts the items in
// the bell and the sidebar, and shows a toast on the other pages.
//
// Ids, kinds, table numbers and times only: never a guest's name or a dish. Scoped by role, always to the caller's
// restaurant (the route passes the signed-in user's business):
//
//   owner          requests that only the owner answers (the Requests tab's cards: a first order, a large order, a
//                  party continuing its tab, a join the captain left unanswered) and new orders
//   waiter         new orders
//   kitchen, bar   nothing here: their station screen reads its own queue and rings by itself
//
// A new order is one submission whose dishes went to the stations in the last NEW_ORDER_MINUTES: an order staff typed
// in, a guest's first order once accepted, or a guest's later round. An order this person placed or accepted is left
// out: they know about it.

import { pool } from "@/lib/db";
import { listFirstOrderCards } from "@/lib/sessions/first-order";
import { listResumeCards } from "@/lib/sessions/resume";
import { listLargeOrderCards } from "@/lib/sessions/rounds";
import { listOwnerRequests } from "@/lib/sessions/service";

export const NEW_ORDER_MINUTES = 10;

export type AttentionKind = "first_order" | "large_order" | "resume" | "join" | "new_order";

export type AttentionItem = {
  /** Stable: the request's id, or the submission's for a new order. */
  id: string;
  kind: AttentionKind;
  table: string;
  /** When it arrived (ISO). */
  at: string;
};

export type AttentionRole = "restaurant-owner" | "waiter" | "kitchen" | "bar";

/** A request needs an answer and stays until it is answered; a new order only needs to be seen. */
export const isRequest = (kind: AttentionKind) => kind !== "new_order";

async function newOrders(businessId: string, userId: string): Promise<AttentionItem[]> {
  const { rows } = await pool.query<{ id: string; table_number: string | null; at: string }>(
    `SELECT s.id, t.table_number, coalesce(s.decided_at, s.created_at) AS at
       FROM public.order_submissions s
       JOIN public.orders o ON o.id = s.order_id AND o.business_id = s.business_id
       LEFT JOIN public.restaurant_tables t ON t.id = o.table_id
      WHERE s.business_id = $1
        AND s.status = 'accepted'
        AND NOT s.is_test
        AND coalesce(s.decided_at, s.created_at) > now() - make_interval(mins => $3)
        AND s.actor_user_id IS DISTINCT FROM $2
        AND s.decided_by IS DISTINCT FROM $2
        AND EXISTS (
          SELECT 1 FROM public.order_items i
           WHERE i.submission_id = s.id AND i.business_id = s.business_id AND i.status NOT IN ('held', 'cancelled'))
      ORDER BY at, s.id`,
    [businessId, userId, NEW_ORDER_MINUTES],
  );
  return rows.map((r) => ({ id: r.id, kind: "new_order", table: r.table_number ?? "?", at: r.at }));
}

async function ownerRequests(businessId: string): Promise<AttentionItem[]> {
  const [first, large, resume, joins] = await Promise.all([
    listFirstOrderCards(businessId),
    listLargeOrderCards(businessId),
    listResumeCards(businessId),
    listOwnerRequests(businessId),
  ]);
  const item = (kind: AttentionKind) => (c: { request_id: string; table_number: string; asked_at: string }): AttentionItem => ({
    id: c.request_id,
    kind,
    table: c.table_number,
    at: c.asked_at,
  });
  return [...first.map(item("first_order")), ...large.map(item("large_order")), ...resume.map(item("resume")), ...joins.map(item("join"))];
}

export async function readAttention(who: { businessId: string; userId: string; role: AttentionRole }): Promise<AttentionItem[]> {
  if (who.role === "kitchen" || who.role === "bar") return [];
  const [requests, orders] = await Promise.all([
    who.role === "restaurant-owner" ? ownerRequests(who.businessId) : Promise.resolve([]),
    newOrders(who.businessId, who.userId),
  ]);
  return [...requests, ...orders].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
