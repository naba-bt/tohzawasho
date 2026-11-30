// lib/jobs/outbox-listener.ts
// Wakes the outbox worker (outbox-worker.ts) whenever a commit wrote outbox rows (the outbox_new signal of 037).
// Started once per server process, with its first database connection (lib/db). It listens always, not only while a
// screen is open: a push must go out while every staff screen is closed. Signals sent while the connection was down
// are lost, so every (re)connect also runs the worker once, which sends whatever is due.

import { createListener, type Listener } from "@/lib/realtime/listen";
import { createOutboxWorker, type OutboxWorker } from "@/lib/jobs/outbox-worker";

type Running = { listener: Listener; worker: OutboxWorker };

const g = globalThis as unknown as { outboxListener?: Running };

export function startOutboxListener(): Running | null {
  if (g.outboxListener) return g.outboxListener;
  if (!process.env.DATABASE_URL) return null;
  const worker = createOutboxWorker();
  const listener = createListener({
    channel: "outbox_new",
    label: "outbox",
    onNotification: () => worker.wake(),
    onConnect: () => worker.wake(),
  });
  listener.start();
  g.outboxListener = { listener, worker };
  return g.outboxListener;
}
