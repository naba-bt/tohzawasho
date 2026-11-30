// The outbox worker's contract (lib/jobs/outbox-worker.ts; plan "staff notifications", 5.3): one run at a time, a
// wake-up during a run is remembered, a run drains batch after batch, and a failure does not spin. The delivery is a
// fake that hands out rows from a queue, so nothing here needs a database.
import { describe, expect, it } from "vitest";
import { createOutboxWorker } from "@/lib/jobs/outbox-worker";
import type { OutboxResult } from "@/lib/jobs/outbox";

const LIMIT = 20;

// A queue of due rows, delivered LIMIT at a time like claimOutbox, with a hook to pause inside a delivery.
function fakeOutbox(due = 0) {
  const state = { due, deliveries: 0, sent: 0, inFlight: 0, maxInFlight: 0 };
  let pause: Promise<void> | null = null;
  let release: () => void = () => {};
  const deliver = async (): Promise<OutboxResult> => {
    state.deliveries++;
    state.inFlight++;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    const claimed = Math.min(LIMIT, state.due);
    state.due -= claimed;
    if (pause) await pause;
    state.sent += claimed;
    state.inFlight--;
    return { claimed, sent: claimed, retried: 0, failed: 0 };
  };
  return {
    state,
    deliver,
    add: (n: number) => {
      state.due += n;
    },
    hold: () => {
      pause = new Promise((resolve) => (release = resolve));
    },
    letGo: () => {
      pause = null;
      release();
    },
  };
}

describe("the outbox worker", () => {
  it("sends 21 rows written by one commit in one run: a full batch means look again", async () => {
    const outbox = fakeOutbox(21);
    const worker = createOutboxWorker({ deliver: outbox.deliver, claimLimit: LIMIT });
    worker.wake();
    await worker.idle();
    expect(outbox.state.sent).toBe(21);
    expect(outbox.state.deliveries).toBe(2); // 20, then 1 (short: stop)
  });

  it("runs once per wake-up when there is nothing to send", async () => {
    const outbox = fakeOutbox(0);
    const worker = createOutboxWorker({ deliver: outbox.deliver, claimLimit: LIMIT });
    worker.wake();
    await worker.idle();
    expect(outbox.state.deliveries).toBe(1);
  });

  it("remembers a wake-up that arrives during a run, and sends that row in a follow-up run, not at the tick", async () => {
    const outbox = fakeOutbox(1);
    const worker = createOutboxWorker({ deliver: outbox.deliver, claimLimit: LIMIT });
    outbox.hold();
    worker.wake(); // the run is now inside its first delivery
    await Promise.resolve();
    outbox.add(1); // a row committed mid-run ...
    worker.wake(); // ... and its signal
    worker.wake(); // more signals during the same run collapse into one follow-up
    outbox.letGo();
    await worker.idle();
    expect(outbox.state.sent).toBe(2);
    expect(outbox.state.deliveries).toBe(2);
  });

  it("never runs two deliveries at once", async () => {
    const outbox = fakeOutbox(65);
    const worker = createOutboxWorker({ deliver: outbox.deliver, claimLimit: LIMIT });
    outbox.hold();
    for (let i = 0; i < 10; i++) worker.wake();
    outbox.letGo();
    await worker.idle();
    expect(outbox.state.maxInFlight).toBe(1);
    expect(outbox.state.sent).toBe(65);
  });

  it("yields after a cap of full batches and goes round again, so a flood still drains", async () => {
    const outbox = fakeOutbox(LIMIT * 7 + 3);
    const worker = createOutboxWorker({ deliver: outbox.deliver, claimLimit: LIMIT, maxBatchesPerRun: 3 });
    worker.wake();
    await worker.idle();
    expect(outbox.state.sent).toBe(LIMIT * 7 + 3);
  });

  it("stops without spinning when a delivery fails, and works again at the next wake-up", async () => {
    let calls = 0;
    let broken = true;
    const worker = createOutboxWorker({
      claimLimit: LIMIT,
      deliver: async () => {
        calls++;
        if (broken) throw new Error("database unreachable");
        return { claimed: 0, sent: 0, retried: 0, failed: 0 };
      },
    });
    const quiet = console.error;
    console.error = () => {};
    try {
      worker.wake();
      worker.wake(); // remembered, but a failure ends the run anyway
      await worker.idle();
      expect(calls).toBe(1);
      broken = false;
      worker.wake();
      await worker.idle();
      expect(calls).toBe(2);
    } finally {
      console.error = quiet;
    }
  });
});
