// lib/realtime/stationEvents.ts
// One Postgres LISTEN connection per server process for the notification outbox's station announcements
// (db/local/024; the tick's worker sends them with pg_notify on the channel station_events). Same shape as
// sessionChanges.ts. The signal carries ids only (the event id the screen deduplicates by, the kind, the
// restaurant, the station and the batch), never a name or a dish: an open screen answers it by asking the
// server what is new, under its own login.
import { Client } from "pg";

export type StationEvent = { id: string; kind: string; businessId: string; station: "kitchen" | "bar" | null; batchId: string | null };

type Listener = {
  businessId: string;
  station: "kitchen" | "bar" | null; // null: both stations (the owner)
  fn: (event: StationEvent) => void;
};

interface State {
  listeners: Set<Listener>;
  client: Client | null;
  starting: boolean;
}

const g = globalThis as unknown as { stationEventsState?: State };
const state: State = (g.stationEventsState ??= { listeners: new Set(), client: null, starting: false });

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
    // A station's screen hears its own station; an event with no station is for everyone of the restaurant.
    if (l.station !== null && event.station !== null && l.station !== event.station) continue;
    try {
      l.fn(event);
    } catch (e) {
      console.error("[stationEvents] listener failed:", e);
    }
  }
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
    if (m.channel === "station_events" && m.payload) handleNotification(m.payload);
  });
  client.on("error", (e) => {
    console.error("[stationEvents] listen connection error:", e.message);
    retry();
  });
  client.on("end", retry);

  try {
    await client.connect();
    await client.query("LISTEN station_events");
    state.client = client;
  } catch (e) {
    console.error("[stationEvents] could not start listener:", (e as Error).message);
    retry();
  } finally {
    state.starting = false;
  }
}

/** Subscribe to the announcements of one restaurant: one station's, or both (station null). */
export function subscribeToStationEvents(
  filter: { businessId: string; station: "kitchen" | "bar" | null },
  fn: (event: StationEvent) => void,
): () => void {
  const listener: Listener = { businessId: filter.businessId, station: filter.station, fn };
  state.listeners.add(listener);
  void connect();
  return () => {
    state.listeners.delete(listener);
  };
}
