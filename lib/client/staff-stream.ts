// lib/client/staff-stream.ts
// ONE live connection to /api/orders/stream per browser tab, shared by everything on the staff screens that listens
// (plan "staff notifications", B2): the alert centre, the Tables view, the Requests tab, the station screen and the
// dashboard. Before, each opened its own EventSource. It opens with the first listener and closes with the last.
//
// EventSource reconnects by itself after a drop, and the server says "connected" every time a stream starts. Changes
// made while it was down are not replayed, so a "connected" after the first one is passed on as "resync": read again.

export type StaffStreamEvent = { type: StaffStreamType; data: string };
export type StaffStreamType = "insert" | "update" | "sessions" | "station" | "resync";

type Listener = (event: StaffStreamEvent) => void;

const URL_PATH = "/api/orders/stream";
const FORWARDED: StaffStreamType[] = ["insert", "update", "sessions", "station", "resync"];

const listeners = new Set<Listener>();
let source: EventSource | null = null;

function emit(event: StaffStreamEvent) {
  for (const fn of [...listeners]) {
    try {
      fn(event);
    } catch (error) {
      console.error("[staff-stream] listener failed:", error);
    }
  }
}

function open() {
  const es = new EventSource(URL_PATH);
  let connectedBefore = false;
  es.addEventListener("connected", () => {
    if (connectedBefore) emit({ type: "resync", data: "{}" });
    connectedBefore = true;
  });
  for (const type of FORWARDED) {
    es.addEventListener(type, (e) => emit({ type, data: (e as MessageEvent).data ?? "" }));
  }
  source = es;
}

/** Listen to the tab's shared staff stream. Returns a function that stops listening. */
export function subscribeStaffStream(fn: Listener): () => void {
  listeners.add(fn);
  if (!source && typeof window !== "undefined" && "EventSource" in window) open();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && source) {
      source.close();
      source = null;
    }
  };
}
