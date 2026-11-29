// lib/realtime/stationEvents.ts
// One Postgres LISTEN connection per server process for the notification outbox's station announcements
// (db/local/024; the tick's worker sends them with pg_notify on the channel station_events). Same shape as
// sessionChanges.ts. The signal carries ids only (the event id the screen deduplicates by, the kind, the
// restaurant, the station and the batch), never a name or a dish: an open screen answers it by asking the
// server what is new, under its own login.
import { createListener, type Listener as PgListener } from "./listen";
import { announceRealtimeResync } from "./resync";

export type StationEvent = { id: string; kind: string; businessId: string; station: "kitchen" | "bar" | null; batchId: string | null };

type Listener = {
  businessId: string;
  station: "kitchen" | "bar" | null; // null: both stations (the owner)
  fn: (event: StationEvent) => void;
};

interface State {
  listeners: Set<Listener>;
  listener?: PgListener;
}

const g = globalThis as unknown as { stationEventsState?: State };
const state: State = (g.stationEventsState ??= { listeners: new Set() });

export function parseStationEvent(payload: string): StationEvent | null {
  let msg: { id?: unknown; kind?: unknown; business_id?: unknown; station?: unknown; batch_id?: unknown };
  try {
    msg = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof msg.id !== "string" || typeof msg.kind !== "string" || typeof msg.business_id !== "string") return null;
  const station = msg.station === "kitchen" || msg.station === "bar" ? msg.station : null;
  return {
    id: msg.id,
    kind: msg.kind,
    businessId: msg.business_id,
    station,
    batchId: typeof msg.batch_id === "string" ? msg.batch_id : null,
  };
}

function handleNotification(payload: string) {
  const event = parseStationEvent(payload);
  if (!event) return;
  for (const l of state.listeners) {
    if (l.businessId !== event.businessId) continue;
    // A station's screen hears its own station only. An event with no station (a request for the owner, 037) is the
    // owner's: the kitchen and the bar have no business knowing a table asked for something.
    if (l.station !== null && l.station !== event.station) continue;
    try {
      l.fn(event);
    } catch (e) {
      console.error("[stationEvents] listener failed:", e);
    }
  }
}

// One kept-alive LISTEN connection (listen.ts). A reconnect means signals may have been missed: the screens read again.
const connection: PgListener = (state.listener ??= createListener({
  channel: "station_events",
  label: "stationEvents",
  onNotification: (payload) => {
    if (payload) handleNotification(payload);
  },
  onConnect: (reconnected) => {
    if (reconnected) announceRealtimeResync();
  },
  // Only keep reconnecting while someone is listening.
  wanted: () => state.listeners.size > 0,
}));

/** Subscribe to the announcements of one restaurant: one station's, or both (station null). */
export function subscribeToStationEvents(
  filter: { businessId: string; station: "kitchen" | "bar" | null },
  fn: (event: StationEvent) => void,
): () => void {
  const listener: Listener = { businessId: filter.businessId, station: filter.station, fn };
  state.listeners.add(listener);
  connection.start();
  return () => {
    state.listeners.delete(listener);
  };
}
