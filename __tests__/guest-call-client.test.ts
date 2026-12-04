import { describe, expect, it } from "vitest";
import { guestCallClient, type GuestCall, type Send } from "@/lib/client/guest-call";

// The guest's "Call a waiter" client (lib/client/guest-call.ts) with answers held back and released in any order, as
// a slow network does (#148 review): a late read must never hide a call just made, bring back a cancelled one, or
// show anything after the page has gone.

type Reply = Awaited<ReturnType<Send>>;
type Held = { method: string; url: string; body: unknown; answer: (reply: Reply) => Promise<void> };

const open: GuestCall = { callId: "c1", status: "open", reason: null };
const going: GuestCall = { callId: "c1", status: "on_the_way", reason: null };
const ended: GuestCall = { callId: "c1", status: "ended", reason: "guests_cancelled" };
const ok = (call: GuestCall | null): Reply => ({ status: 200, data: { ok: true, call } });
const flush = () => new Promise((r) => setTimeout(r, 0));

function harness() {
  const held: Held[] = [];
  const shown: (GuestCall | null)[] = [];
  const send: Send = (url, method, body) =>
    new Promise((resolve) => {
      held.push({
        url,
        method,
        body,
        answer: async (reply) => {
          resolve(reply);
          await flush();
        },
      });
    });
  const client = guestCallClient({ base: "/api/t/tok", show: (call) => shown.push(call), send, wait: async () => {}, newId: () => "req-1" });
  // The oldest request still waiting for its answer, by method (the identity step is a POST to /call-identity).
  const next = async (method: string, path = "/call") => {
    await flush();
    const at = held.findIndex((h) => h.method === method && h.url.endsWith(path));
    if (at < 0) throw new Error(`no ${method} ${path} waiting`);
    return held.splice(at, 1)[0];
  };
  return { client, shown, held, next };
}

describe("guest call client: answers out of order", () => {
  it("the page's first read, answering after a Call, does not hide the call", async () => {
    const { client, shown, next } = harness();
    const loading = client.read(); // the read on load: no call yet
    const firstRead = await next("GET");
    const calling = client.act("call");
    await (await next("POST", "/call-identity")).answer({ status: 200, data: { ok: true } });
    await (await next("POST")).answer(ok(open));
    expect(await calling).toBe(null);
    expect(shown.at(-1)).toEqual(open);

    await firstRead.answer(ok(null)); // the old "no call" arrives late
    await loading;
    expect(shown).toEqual([open]);
  });

  it("a poll that started before Cancel and answers after it does not bring the call back", async () => {
    const { client, shown, next } = harness();
    const first = client.read();
    await (await next("GET")).answer(ok(open));
    await first;

    const poll = client.read(); // started while the call was open
    const pollRead = await next("GET");
    const cancelling = client.act("cancel");
    await (await next("DELETE")).answer(ok(ended));
    expect(await cancelling).toBe(null);
    expect(shown.at(-1)).toEqual(ended);

    await pollRead.answer(ok(open)); // the stale "open"
    await poll;
    expect(shown).toEqual([open, ended]);
  });

  it("an older read answering after a newer one is dropped (staff on the way, then an old open)", async () => {
    const { client, shown, next } = harness();
    const a = client.read();
    const older = await next("GET");
    const b = client.read();
    await (await next("GET")).answer(ok(going));
    await older.answer(ok(open));
    await Promise.all([a, b]);
    expect(shown).toEqual([going]);
  });

  it("no read is sent while a Call is on its way; the Call's answer is what shows", async () => {
    const { client, shown, held, next } = harness();
    const calling = client.act("call");
    const identity = await next("POST", "/call-identity");
    await client.read(); // the poll or the screen coming back, mid-call: skipped
    expect(held.filter((h) => h.method === "GET")).toHaveLength(0);
    await identity.answer({ status: 200, data: { ok: true } });
    await (await next("POST")).answer(ok(open));
    await calling;
    expect(shown).toEqual([open]);
  });

  it("a lost answer is retried once with the same request id", async () => {
    const { client, shown, next } = harness();
    const calling = client.act("call");
    await (await next("POST", "/call-identity")).answer({ status: 200, data: { ok: true } });
    const first = await next("POST");
    await first.answer(null);
    const retry = await next("POST");
    expect(retry.body).toEqual(first.body);
    await retry.answer(ok(open));
    expect(await calling).toBe(null);
    expect(shown).toEqual([open]);
  });

  it("a refused Call shows its message and reads the call afresh", async () => {
    const { client, shown, next } = harness();
    const calling = client.act("call");
    await (await next("POST", "/call-identity")).answer({ status: 200, data: { ok: true } });
    await (await next("POST")).answer({ status: 403, data: { ok: false, reason: "switched_off" } });
    expect(await calling).toBe("Calling a waiter is not available right now.");
    await (await next("GET")).answer(ok(null));
    expect(shown).toEqual([null]);
  });

  it("after stop() (the page closed, or another table) nothing more shows, from a read or a Call", async () => {
    const { client, shown, next } = harness();
    const loading = client.read();
    const pendingRead = await next("GET");
    const calling = client.act("call");
    const identity = await next("POST", "/call-identity");
    client.stop();
    await pendingRead.answer(ok(open));
    await identity.answer({ status: 200, data: { ok: true } });
    expect(await calling).toBeUndefined(); // no message for a page that is gone
    await loading;
    await client.read();
    expect(await client.act("cancel")).toBeUndefined();
    expect(shown).toEqual([]);
  });
});
