// lib/client/staff-stream.ts
// ONE live connection to /api/orders/stream per browser tab, shared by everything on the staff screens that listens
// (plan "staff notifications", B2): the alert centre, the Tables view, the Requests tab, the station screen and the
// dashboard. Before, each opened its own EventSource. It opens with the first listener and closes with the last.
//
// The stream is reconnected after a drop or an error answer (see reopening-source), and the server says "connected" every time a stream starts. Changes
// made while it was down are not replayed, so a "connected" after the first one is passed on as "resync": read again.

export type StaffStreamEvent = { type: StaffStreamType; data: string };
export type StaffStreamType = "insert" | "update" | "sessions" | "station" | "resync";

import { openReopeningSource } from "@/lib/client/reopening-source";

type Listener = (event: StaffStreamEvent) => void;

const URL_PATH = "/api/orders/stream";
const FORWARDED: StaffStreamType[] = ["insert", "update", "sessions", "station", "resync"];

const listeners = new Set<Listener>();
let source: { close: () => void } | null = null;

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
  let missed = false; // true once a connection has been made or has failed: the next "connected" means read again
  source = openReopeningSource(URL_PATH, (es) => {
    es.addEventListener("connected", () => {
      if (missed) emit({ type: "resync", data: "{}" });
      missed = true;
    });
    es.addEventListener("error", () => {
      missed = true;
    });
    for (const type of FORWARDED) {
      es.addEventListener(type, (e) => emit({ type, data: (e as MessageEvent).data ?? "" }));
    }
  });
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
