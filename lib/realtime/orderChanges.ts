// lib/realtime/orderChanges.ts
// One Postgres LISTEN connection per server process, fanned out to SSE clients by business.
// The trigger in db/local/005_order_notify.sql sends {op, id, business_id}; the full row is
// fetched here once per change and shared by every subscriber of that business.
import { createListener, type Listener } from "./listen";
import { announceRealtimeResync } from "./resync";
import { queryOne } from "@/lib/db";
import { readBillSince } from "@/lib/orders/bill-since";
import { readBillHosts } from "@/lib/orders/bill-host";
import type { Order } from "@/lib/types/order";

export type OrderChangeEvent = { op: "INSERT" | "UPDATE"; order: Order };
type Subscriber = (event: OrderChangeEvent) => void;

interface State {
  listeners: Map<string, Set<Subscriber>>; // business_id -> listeners
  listener?: Listener;
}

const g = globalThis as unknown as { orderChangesState?: State };
const state: State = (g.orderChangesState ??= { listeners: new Map() });

async function handleNotification(payload: string) {
  let msg: { op: "INSERT" | "UPDATE"; id: string; business_id: string };
  try {
    msg = JSON.parse(payload);
  } catch {
    return;
  }

  const subs = state.listeners.get(msg.business_id);
  if (!subs || subs.size === 0) return;

  const order = await queryOne<Order>("SELECT * FROM orders WHERE id = $1", [msg.id]);
  if (!order) return;
  // A takeaway's customer phone and delivery place are not broadcast: every staff screen on the stream (the kitchen's and
  // the bar's too) receives this row, and the takeaway screen reads them with its own permission check.
  if (order.kind === "takeaway") {
    delete (order as unknown as Record<string, unknown>).customer_phone;
    delete (order as unknown as Record<string, unknown>).delivery_location;
  }
  // the bill's "since" time rides with it, so the screen can label two groups' bills at one table (plan next-party 3.1)
  order.since = (await readBillSince(msg.business_id, [order.id])).get(order.id) ?? null;
  order.host_name = (await readBillHosts(msg.business_id, [order.id])).get(order.id) ?? null;

  for (const fn of subs) fn({ op: msg.op, order });
}

// One kept-alive LISTEN connection (listen.ts). A reconnect means signals may have been missed: the screens read again.
const connection: Listener = (state.listener ??= createListener({
  channel: "order_changes",
  label: "orderChanges",
  onNotification: (payload) => {
    handleNotification(payload).catch((e) => console.error("[orderChanges] notify handler failed:", e));
  },
  onConnect: (reconnected) => {
    if (reconnected) announceRealtimeResync();
  },
  // Only keep reconnecting while someone is listening.
  wanted: () => state.listeners.size > 0,
}));

/** Subscribe to order changes for one business. Returns an unsubscribe function. */
export function subscribeToOrderChanges(businessId: string, fn: Subscriber): () => void {
  let set = state.listeners.get(businessId);
  if (!set) state.listeners.set(businessId, (set = new Set()));
  set.add(fn);
  connection.start();

  return () => {
    const subs = state.listeners.get(businessId);
    if (!subs) return;
    subs.delete(fn);
    if (subs.size === 0) state.listeners.delete(businessId);
  };
}
