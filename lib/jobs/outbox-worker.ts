// lib/jobs/outbox-worker.ts
// Sends the outbox as soon as rows are written, instead of at the next minute's tick (plan "staff notifications",
// 5.3, finding D2). The contract:
//
// - Wake-up: `wake()` is called for every outbox_new signal (037), at start-up and after the listener reconnects
//   (outbox-listener.ts). The signal carries nothing; it only means "look".
// - One run at a time per server. A wake-up that arrives while a run is busy is remembered (`wakeAgain`) and
//   starts one more run when this one ends, so a row written mid-run is never left for the tick.
// - A run drains: it delivers batch after batch while a batch comes back full (CLAIM_LIMIT rows), so 21 rows
//   written by one commit (one signal) all go in the same run. After MAX_BATCHES_PER_RUN full batches it yields
//   and goes round again, so a flood cannot hold the event loop.
// - A failed delivery (the database is unreachable) ends the run without spinning; the next signal or the tick
//   tries again. The lease in claimOutbox stops two runs (two servers, or a run and the tick) taking the same row.
//
// "About a second" is the target for a run to START after the commit. It is not a promise that the phone shows
// it then: the push service and the phone add their own delay, and a failed send still backs off.

import { CLAIM_LIMIT, deliverOutbox, type OutboxResult } from "@/lib/jobs/outbox";

export const MAX_BATCHES_PER_RUN = 25;

export type OutboxWorker = {
  /** Ask for a run: starts one now, or one more after the current one. */
  wake: () => void;
  /** Resolves when no run is going (for tests and shutdown). */
  idle: () => Promise<void>;
};

export type WorkerOptions = {
  deliver?: () => Promise<OutboxResult>;
  claimLimit?: number;
  maxBatchesPerRun?: number;
};

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

export function createOutboxWorker(options: WorkerOptions = {}): OutboxWorker {
  const deliver = options.deliver ?? (() => deliverOutbox());
  const claimLimit = options.claimLimit ?? CLAIM_LIMIT;
  const maxBatches = options.maxBatchesPerRun ?? MAX_BATCHES_PER_RUN;

  let running: Promise<void> | null = null;
  let wakeAgain = false;

  // One run: batches until one comes back short. True when it stopped only because of the batch cap.
  const drain = async (): Promise<boolean> => {
    for (let batch = 0; batch < maxBatches; batch++) {
      let result: OutboxResult;
      try {
        result = await deliver();
      } catch (error) {
        console.error("[outbox] delivery failed; the next signal or the tick tries again:", (error as Error).message);
        wakeAgain = false;
        return false;
      }
      if (result.claimed < claimLimit) return false;
    }
    return true;
  };

  const start = () => {
    running = (async () => {
      do {
        wakeAgain = false;
        const capped = await drain();
        if (capped) {
          wakeAgain = true;
          await yieldToEventLoop();
        }
      } while (wakeAgain);
    })().finally(() => {
      running = null;
      // A wake-up between the last check and here must not be lost.
      if (wakeAgain) start();
    });
  };

  return {
    wake: () => {
      if (running) {
        wakeAgain = true;
        return;
      }
      start();
    },
    idle: async () => {
      while (running) await running;
    },
  };
}
