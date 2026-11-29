// lib/realtime/sessionChanges.ts
// One Postgres LISTEN connection per server process for table-session changes (db/local/022), fanned
// out to SSE clients. Same shape as orderChanges.ts. The signal has no content, only what changed, the
// restaurant and the table, so a listener learns nothing it was not already allowed to know: the
// customer stream is keyed by table and re-reads under the cookie; the staff stream by restaurant.
import { createListener, type Listener as PgListener } from "./listen";
import { announceRealtimeResync } from "./resync";

export type SessionChangeKind =
  | "table_sessions"
  | "table_session_devices"
  | "table_access_requests"
  | "basket_items"
  | "order_items"
  | "waiter_calls";

export type SessionChange = { kind: SessionChangeKind; businessId: string; tableId: string };

type Listener = {
  businessId: string;
  tableId: string | null; // null: every table of the restaurant
  kinds: ReadonlySet<SessionChangeKind> | null; // null: every kind
  fn: (change: SessionChange) => void;
};

interface State {
  listeners: Set<Listener>;
  listener?: PgListener;
}

const g = globalThis as unknown as { sessionChangesState?: State };
const state: State = (g.sessionChangesState ??= { listeners: new Set() });

const KINDS = new Set<string>(["table_sessions", "table_session_devices", "table_access_requests", "basket_items", "order_items", "waiter_calls"]);

function handleNotification(payload: string) {
  let msg: { kind?: string; business_id?: string; table_id?: string };
  try {
    msg = JSON.parse(payload);
  } catch {
    return;
  }
  if (!msg.kind || !KINDS.has(msg.kind) || !msg.business_id || !msg.table_id) return;
  const change: SessionChange = { kind: msg.kind as SessionChangeKind, businessId: msg.business_id, tableId: msg.table_id };
  for (const l of state.listeners) {
    if (l.businessId !== change.businessId) continue;
    if (l.tableId !== null && l.tableId !== change.tableId) continue;
    if (l.kinds && !l.kinds.has(change.kind)) continue;
    try {
      l.fn(change);
    } catch (e) {
      console.error("[sessionChanges] listener failed:", e);
    }
  }
}

// One kept-alive LISTEN connection (listen.ts). A reconnect means signals may have been missed: the screens read again.
const connection: PgListener = (state.listener ??= createListener({
  channel: "session_changes",
  label: "sessionChanges",
  onNotification: (payload) => {
    if (payload) handleNotification(payload);
  },
  onConnect: (reconnected) => {
    if (reconnected) announceRealtimeResync();
  },
  // Only keep reconnecting while someone is listening.
  wanted: () => state.listeners.size > 0,
}));

/** Subscribe to session changes of one restaurant (and optionally one table, and some kinds). */
export function subscribeToSessionChanges(
  filter: { businessId: string; tableId?: string; kinds?: readonly SessionChangeKind[] },
  fn: (change: SessionChange) => void,
): () => void {
  const listener: Listener = {
    businessId: filter.businessId,
    tableId: filter.tableId ?? null,
    kinds: filter.kinds ? new Set(filter.kinds) : null,
    fn,
  };
  state.listeners.add(listener);
  connection.start();
  return () => {
    state.listeners.delete(listener);
  };
}

/**
 * Turns a burst of signals into one call: the first signal runs `fn` after `ms`, signals that arrive in
 * the meantime are absorbed. A screen that refetches on every row change would otherwise refetch several
 * times for one tap (a send changes a basket row, a submission, a line and the session together).
 */
export function coalesce(fn: () => void, ms = 250): { call: () => void; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    call() {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        fn();
      }, ms);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
