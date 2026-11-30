// lib/realtime/resync.ts
// "Read everything again": said when a LISTEN connection of this server process came back after being down
// (listen.ts). Signals sent while it was down are lost, so the open streams pass this on and the screens re-read
// from the server instead of waiting for their next poll. Carries nothing.

type Fn = () => void;

const g = globalThis as unknown as { realtimeResync?: Set<Fn> };
const subscribers: Set<Fn> = (g.realtimeResync ??= new Set());

/** Hear every resync of this server process. Returns an unsubscribe function. */
export function onRealtimeResync(fn: Fn): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

export function announceRealtimeResync(): void {
  for (const fn of subscribers) {
    try {
      fn();
    } catch (e) {
      console.error("[resync] subscriber failed:", e);
    }
  }
}
