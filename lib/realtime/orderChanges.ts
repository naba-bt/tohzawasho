// lib/realtime/orderChanges.ts
// One Postgres LISTEN connection per server process, fanned out to SSE clients by business.
// The trigger in db/local/005_order_notify.sql sends {op, id, business_id}; the full row is
// fetched here once per change and shared by every subscriber of that business.
import { Client } from "pg";
import { queryOne } from "@/lib/db";
import type { Order } from "@/lib/types/order";

export type OrderChangeEvent = { op: "INSERT" | "UPDATE"; order: Order };
type Listener = (event: OrderChangeEvent) => void;

interface State {
  listeners: Map<string, Set<Listener>>; // business_id -> listeners
  client: Client | null;
  starting: boolean;
}

const g = globalThis as unknown as { orderChangesState?: State };
const state: State = (g.orderChangesState ??= {
  listeners: new Map(),
  client: null,
  starting: false,
});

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

  for (const fn of subs) fn({ op: msg.op, order });
}

async function connect(attempt = 0) {
  if (state.client || state.starting) return;
  state.starting = true;

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  const retry = () => {
    if (state.client === client) state.client = null;
    client.removeAllListeners();
    client.end().catch(() => {});
    // Only keep reconnecting while someone is listening.
    if (state.listeners.size > 0) {
      setTimeout(() => connect(attempt + 1), Math.min(1000 * 2 ** attempt, 15000));
    }
  };

  client.on("notification", (m) => {
    if (m.channel === "order_changes" && m.payload) {
      handleNotification(m.payload).catch((e) =>
        console.error("[orderChanges] notify handler failed:", e),
      );
    }
  });
  client.on("error", (e) => {
    console.error("[orderChanges] listen connection error:", e.message);
    retry();
  });
  client.on("end", retry);

  try {
    await client.connect();
    await client.query("LISTEN order_changes");
    state.client = client;
  } catch (e) {
    console.error("[orderChanges] could not start listener:", (e as Error).message);
    retry();
  } finally {
    state.starting = false;
  }
}

/** Subscribe to order changes for one business. Returns an unsubscribe function. */
export function subscribeToOrderChanges(businessId: string, fn: Listener): () => void {
  let set = state.listeners.get(businessId);
  if (!set) state.listeners.set(businessId, (set = new Set()));
  set.add(fn);
  void connect();

  return () => {
    const subs = state.listeners.get(businessId);
    if (!subs) return;
    subs.delete(fn);
    if (subs.size === 0) state.listeners.delete(businessId);
  };
}
