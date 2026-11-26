import { beforeEach, describe, expect, it } from "vitest";
import {
  changedWords,
  differenceOf,
  hasUnsettledSend,
  runSend,
  settleEarlierSend,
  GAVE_UP_WORDS,
  MAX_FAILED_CHECKS,
  UNSURE_WORDS,
  type SendStorage,
} from "@/components/customer-menu/sendFlow";
import type { ApiResult } from "@/components/customer-menu/tableSessionApi";

// What pressing Send does (audit F05 and F05b, issue #103), against a small pretend server that behaves as the
// real one does: it checks each row's version, takes the rows it sends, replays a key it has seen, and can lose
// an answer, never receive a request, or fail at the gateway after committing.

type Row = { id: string; version: number; quantity: number; note: string | null; available: boolean; unitPrice?: number };

function pretendServer() {
  const s = {
    rows: [] as Row[],
    consumed: new Set<string>(),
    submissions: new Map<string, { rows: string[]; status: "accepted" | "held" | "cancelled" }>(),
    committed: 0,
    // what happens to the next send: "ok", "lose" (commits, the answer never arrives), "drop" (never arrives),
    // "gateway" (commits, a 502 comes back), "refuse" (a plain refusal)
    next: "ok" as "ok" | "lose" | "drop" | "gateway" | "slow",
    down: false,
    statusDown: false, // only the "what became of my send" check fails (a 502); everything else works
    late: [] as Array<() => void>, // sends that are still on their way: they reach the server later
    lateRefused: 0,
    holdSends: false, // large order: sent but held for the owner
    calls: [] as string[],
    rates: { gst: 5, service: 10 } as { gst: number; service: number }, // the tab's rates now
    posted: [] as unknown[], // what each send carried
  };
  const open = () => s.rows.filter((r) => !s.consumed.has(r.id));
  const answer = (over: Record<string, unknown>): ApiResult => ({ ok: true, status: 200, ...over }) as ApiResult;
  const refused = (reason: string, status = 409): ApiResult => ({ ok: false, status, reason });
  const unreachable = (): ApiResult => ({ ok: false, status: 0, reason: "unavailable" });

  const api = async (path: string, method: "GET" | "POST", body?: unknown): Promise<ApiResult> => {
    s.calls.push(`${method} ${path.split("?")[0]}`);
    if (s.down) return unreachable();
    if (method === "GET" && path === "/api/table-session") return answer({ basket: { rows: open(), rates: s.rates } });
    if (method === "GET" && path.startsWith("/api/table-session/send?clientRequestId=")) {
      if (s.statusDown) return { ok: false, status: 502, reason: "unavailable" } as ApiResult;
      const known = s.submissions.get(decodeURIComponent(path.split("=")[1]));
      if (!known) return answer({ state: "not_received", undoSeconds: null });
      return answer({ state: known.status === "accepted" ? "placed" : known.status === "held" ? "waiting" : "withdrawn", undoSeconds: known.status === "accepted" ? 10 : null });
    }
    if (method === "POST" && path === "/api/table-session/send") {
      const { rows, clientRequestId, rates } = body as { rows: Array<{ id: string; version: number; unitPrice?: number }>; clientRequestId: string; rates?: { gst: number; service: number } };
      s.posted.push(body);
      const mode = s.next;
      s.next = "ok";
      if (mode === "drop") return unreachable();
      if (mode === "slow") {
        // still in flight: the browser gave up waiting, and the request reaches the server later
        s.late.push(() => {
          if (s.submissions.has(clientRequestId) || rows.some((r) => s.consumed.has(r.id) || !s.rows.some((x) => x.id === r.id))) {
            s.lateRefused++;
            return;
          }
          rows.forEach((r) => s.consumed.add(r.id));
          s.submissions.set(clientRequestId, { rows: rows.map((r) => r.id), status: "accepted" });
          s.committed++;
        });
        return unreachable();
      }
      const seen = s.submissions.get(clientRequestId);
      if (seen) return answer({ replayed: true, undoSeconds: 10 });
      if (rows.some((r) => !s.rows.some((x) => x.id === r.id))) return refused("list_changed");
      if (rows.some((r) => s.consumed.has(r.id))) return refused("already_sent");
      if (rows.some((r) => s.rows.find((x) => x.id === r.id)!.version !== r.version)) return refused("list_changed");
      // what the guest was shown is held to what the send is billed at now (audit F06)
      if (rows.some((r) => typeof r.unitPrice === "number" && r.unitPrice !== s.rows.find((x) => x.id === r.id)!.unitPrice)) return refused("price_changed");
      if (rates && (rates.gst !== s.rates.gst || rates.service !== s.rates.service)) return refused("price_changed");
      rows.forEach((r) => s.consumed.add(r.id));
      s.submissions.set(clientRequestId, { rows: rows.map((r) => r.id), status: s.holdSends ? "held" : "accepted" });
      s.committed++;
      if (mode === "lose") return unreachable();
      if (mode === "gateway") return { ok: false, status: 502, reason: "unavailable" } as ApiResult;
      return answer(s.holdSends ? { replayed: false, requestId: "r1" } : { replayed: false, undoSeconds: 10 });
    }
    throw new Error(`unexpected call ${method} ${path}`);
  };
  const arrive = () => {
    for (const run of s.late.splice(0)) run();
  };
  return Object.assign(s, { api, open, arrive });
}

function memoryStorage(): SendStorage & { value: string | null } {
  const box = { value: null as string | null };
  return Object.assign(box, {
    read: () => box.value,
    write: (v: string) => void (box.value = v),
    clear: () => void (box.value = null),
  });
}

const row = (id: string, over: Partial<Row> = {}): Row => ({ id, version: 1, quantity: 1, note: null, available: true, ...over });
const seen = (...rows: Row[]) => rows.map(({ id, quantity, note }) => ({ id, quantity, note }));

let server: ReturnType<typeof pretendServer>;
let storage: ReturnType<typeof memoryStorage>;
let n = 0;
const makeKey = () => `key-${String(++n).padStart(6, "0")}`;
const press = (reviewed: ReturnType<typeof seen>, skipUnavailable = false) =>
  runSend({ api: server.api, storage, reviewed, skipUnavailable, makeKey });

beforeEach(() => {
  server = pretendServer();
  storage = memoryStorage();
  n = 0;
});

describe("sending what the guest reviewed (F05)", () => {
  it("sends exactly the rows that were reviewed, with the versions the server holds", async () => {
    server.rows = [row("a", { version: 3 }), row("b", { version: 7, quantity: 2 })];
    expect(await press(seen(...server.rows))).toMatchObject({ kind: "sent", recovered: false, replayed: false, undoSeconds: 10, leftOut: 0 });
    expect(server.submissions.get("key-000001")?.rows).toEqual(["a", "b"]);
    expect(server.open()).toEqual([]);
    expect(storage.value).toBeNull(); // answered: nothing is kept
  });

  it("does not send a dish another guest added while the sender was looking: the difference is told instead", async () => {
    server.rows = [row("a")];
    const reviewed = seen(row("a"));
    server.rows.push(row("b")); // another guest adds one during the review
    const outcome = await press(reviewed);
    expect(outcome).toMatchObject({ kind: "changed", added: 1, removed: 0, changed: 0 });
    expect(outcome.kind === "changed" && outcome.message).toMatch(/1 dish added/);
    expect(server.committed).toBe(0);
    expect(server.open()).toHaveLength(2); // nothing taken
    expect(storage.value).toBeNull();
    // looking again (the list now shows both) and pressing Send sends both
    expect(await press(seen(...server.open()))).toMatchObject({ kind: "sent" });
    expect(server.submissions.get("key-000001")?.rows).toEqual(["a", "b"]);
  });

  it("does not send a dish another guest changed or removed, and counts each", async () => {
    server.rows = [row("a"), row("b"), row("c")];
    const reviewed = seen(...server.rows);
    server.rows[0] = row("a", { version: 2, quantity: 3 }); // quantity changed
    server.rows[1] = row("b", { version: 2, note: "no chilli" }); // note changed
    server.rows.splice(2, 1); // removed
    const outcome = await press(reviewed);
    expect(outcome).toMatchObject({ kind: "changed", added: 0, removed: 1, changed: 2 });
    expect(outcome.kind === "changed" && outcome.message).toBe("The list changed while you were looking (1 removed, 2 changed). Please check it and send again.");
    expect(server.committed).toBe(0);
  });

  it("the guest's own changes are not 'someone else changed it'", async () => {
    server.rows = [row("a", { version: 2, quantity: 3 })]; // the phone's own +2 has gone through
    expect(await press(seen(row("a", { quantity: 3 })))).toMatchObject({ kind: "sent" });
  });

  it("a change that slips in after the check but before the send is refused by the server's version check, with nothing taken", async () => {
    server.rows = [row("a")];
    const slow = server.api;
    let first = true;
    server.api = async (path, method, body) => {
      const result = await slow(path, method, body);
      if (first && method === "GET" && path === "/api/table-session") {
        first = false;
        server.rows[0] = row("a", { version: 2, quantity: 2 }); // another guest edits right after the list was read
      }
      return result;
    };
    const outcome = await runSend({ api: server.api, storage, reviewed: seen(row("a")), skipUnavailable: false, makeKey });
    expect(outcome).toMatchObject({ kind: "error", unsure: false, message: expect.stringMatching(/list changed/i) });
    expect(server.committed).toBe(0);
    expect(storage.value).toBeNull();
  });

  it("nothing on the list is told as nothing to send", async () => {
    expect(await press([])).toMatchObject({ kind: "error", unsure: false, message: expect.stringMatching(/nothing to send/i) });
    expect(server.committed).toBe(0);
  });
});

describe("a dish that cannot be ordered any more (F05)", () => {
  it("is never dropped silently: the guest is asked first, with counts, and nothing is sent yet", async () => {
    server.rows = [row("a"), row("b", { available: false }), row("c")];
    expect(await press(seen(...server.rows))).toEqual({ kind: "choose", sendable: 2, unavailable: 1 });
    expect(server.committed).toBe(0);
    expect(storage.value).toBeNull();
  });

  it("'send the others' sends the available ones and says how many stayed on the list", async () => {
    server.rows = [row("a"), row("b", { available: false }), row("c", { available: false })];
    const outcome = await press(seen(...server.rows), true);
    expect(outcome).toMatchObject({ kind: "sent", leftOut: 2 });
    expect(server.submissions.get("key-000001")?.rows).toEqual(["a"]);
    expect(server.open().map((r) => r.id)).toEqual(["b", "c"]); // they stay on the list
  });

  it("with nothing that can be ordered, there is nothing to choose", async () => {
    server.rows = [row("a", { available: false })];
    expect(await press(seen(...server.rows), true)).toMatchObject({ kind: "error", message: expect.stringMatching(/None of these dishes/) });
    expect(server.committed).toBe(0);
  });
});

describe("a send whose answer is lost (F05b)", () => {
  it("remembers the key before it sends, and an answer that never comes leaves it for the next press", async () => {
    server.rows = [row("a")];
    server.next = "lose"; // the server took it; the answer never arrived
    const outcome = await press(seen(row("a")));
    expect(outcome).toEqual({ kind: "error", message: UNSURE_WORDS, unsure: true });
    expect(server.committed).toBe(1);
    expect(storage.value).toBe("key-000001");
    expect(hasUnsettledSend(storage)).toBe(true);
  });

  it("the next press says the order went through, instead of 'nothing to send' or a second round", async () => {
    server.rows = [row("a")];
    server.next = "lose";
    await press(seen(row("a")));
    // the basket is empty now (its rows were taken): the old client said "There is nothing to send yet"
    expect(server.open()).toEqual([]);
    const outcome = await press([]);
    expect(outcome).toMatchObject({ kind: "sent", recovered: true, replayed: true, undoSeconds: 10 });
    expect(server.committed).toBe(1);
    expect(storage.value).toBeNull();
  });

  it("even when another guest added a dish meanwhile, the original send is settled first and the new dish is not sent with it", async () => {
    server.rows = [row("a")];
    server.next = "lose";
    await press(seen(row("a")));
    server.rows.push(row("b")); // someone adds a dish before the guest presses again
    const outcome = await press(seen(row("b")));
    expect(outcome).toMatchObject({ kind: "sent", recovered: true });
    expect(server.committed).toBe(1); // no second round
    expect(server.open().map((r) => r.id)).toEqual(["b"]); // the new dish waits for its own send
    // and only then does a new send go, under a new key
    expect(await press(seen(row("b")))).toMatchObject({ kind: "sent", recovered: false });
    expect(server.committed).toBe(2);
    expect(server.submissions.get("key-000002")?.rows).toEqual(["b"]);
  });

  it("a gateway failure after the server committed is treated the same way", async () => {
    server.rows = [row("a")];
    server.next = "gateway";
    expect(await press(seen(row("a")))).toMatchObject({ kind: "error", unsure: true });
    expect(await settleEarlierSend(server.api, storage)).toMatchObject({ kind: "sent", recovered: true });
    expect(server.committed).toBe(1);
  });

  it("opening the page again settles it without a press (the key survives a reload)", async () => {
    server.rows = [row("a")];
    server.next = "lose";
    await press(seen(row("a")));
    const afterReload = await settleEarlierSend(server.api, storage); // a new page, the same storage
    expect(afterReload).toMatchObject({ kind: "sent", recovered: true });
    expect(storage.value).toBeNull();
    expect(await settleEarlierSend(server.api, storage)).toBeNull(); // nothing left to settle
  });

  it("a send that never reached the server is told so, its dishes are still on the list, and the press goes on", async () => {
    server.rows = [row("a")];
    server.next = "drop";
    expect(await press(seen(row("a")))).toMatchObject({ kind: "error", unsure: true });
    expect(server.committed).toBe(0);
    const outcome = await press(seen(row("a")));
    expect(outcome).toMatchObject({ kind: "sent", recovered: false });
    expect(server.committed).toBe(1);
    expect(server.submissions.get("key-000002")?.rows).toEqual(["a"]); // a new key, because the server had never seen the first
  });

  it("while the server cannot be reached, nothing new is sent and the key is kept", async () => {
    server.rows = [row("a")];
    server.next = "lose";
    await press(seen(row("a")));
    server.down = true;
    expect(await press([])).toEqual({ kind: "error", message: UNSURE_WORDS, unsure: true });
    expect(storage.value).toBe("key-000001~1"); // the key is kept, with the one failed check counted
    server.down = false;
    expect(await press([])).toMatchObject({ kind: "sent", recovered: true });
  });

  it("an order held for the owner is told as waiting, not as sent to the kitchen", async () => {
    server.rows = [row("a")];
    server.holdSends = true;
    server.next = "lose";
    await press(seen(row("a")));
    expect(await press([])).toMatchObject({ kind: "sent", recovered: true, waiting: true, undoSeconds: null });
  });

  it("an earlier send that was taken back lets the next press go on, and says so", async () => {
    server.rows = [row("a")];
    server.next = "lose";
    await press(seen(row("a")));
    server.submissions.get("key-000001")!.status = "cancelled"; // undone or declined
    server.consumed.clear(); // its rows are back on the list
    const outcome = await press(seen(row("a")));
    expect(outcome).toMatchObject({ kind: "sent", recovered: false });
    expect(server.committed).toBe(2);
  });

  // Review of #111 (note 2): a check that keeps failing must not block every send from this tab.
  it("lets the guest through once the check of an unanswered send has failed MAX_FAILED_CHECKS times, and says so", async () => {
    server.rows = [row("a")];
    server.next = "drop"; // the send never reached the server
    await press(seen(row("a")));
    server.statusDown = true;
    for (let i = 1; i < MAX_FAILED_CHECKS; i++) {
      expect(await press(seen(row("a")))).toEqual({ kind: "error", message: UNSURE_WORDS, unsure: true });
      expect(storage.value).toBe(`key-000001~${i}`); // the key stays, with the number of failed checks
    }
    const outcome = await press(seen(row("a"))); // this check fails too: stop waiting for it
    expect(outcome).toMatchObject({ kind: "sent", recovered: false, note: GAVE_UP_WORDS });
    expect(server.submissions.get("key-000002")?.rows).toEqual(["a"]); // sent under a new key
    expect(storage.value).toBeNull();
  });

  it("going on after a check that kept failing never sends dishes twice: if the first send did go through, they are not offered again", async () => {
    server.rows = [row("a")];
    server.next = "lose"; // it went through; nobody saw the answer
    await press(seen(row("a")));
    server.statusDown = true;
    for (let i = 1; i < MAX_FAILED_CHECKS; i++) await press(seen(row("a")));
    const outcome = await press(seen(row("a"))); // the guest still sees the list as it was
    expect(outcome).toMatchObject({ kind: "changed", removed: 1 }); // the rows are gone from the list on the server: nothing is sent again
    expect(server.committed).toBe(1);
    expect(storage.value).toBeNull();
    // looking at the list again and pressing Send finds nothing left to send
    expect(await press([])).toMatchObject({ kind: "error", message: expect.stringMatching(/nothing to send/i) });
    expect(server.committed).toBe(1);
  });

  it("after giving up on the check, a bare 'nothing to send' is never all the guest hears: the note comes with it", async () => {
    server.rows = [row("a")];
    server.next = "lose"; // it went through
    await press(seen(row("a")));
    server.statusDown = true;
    for (let i = 1; i < MAX_FAILED_CHECKS; i++) await press([]);
    const outcome = await press([]); // the list is empty now, and the check failed for the last time
    expect(outcome).toMatchObject({ kind: "error", unsure: false });
    expect(outcome.kind === "error" && outcome.message).toBe(`${GAVE_UP_WORDS} There is nothing to send yet. Please add a dish.`);
    expect(server.committed).toBe(1);
  });

  it("a check that fails once and then works is not held against the guest", async () => {
    server.rows = [row("a")];
    server.next = "lose";
    await press(seen(row("a")));
    server.statusDown = true;
    await press([]);
    server.statusDown = false;
    expect(await press([])).toMatchObject({ kind: "sent", recovered: true, note: null });
    expect(storage.value).toBeNull();
  });

  // Review of #111 (note 3): the first send is slow and still on its way when the check says "not received".
  it("a send that is still on its way when the check says 'not received' cannot become a second round", async () => {
    server.rows = [row("a")];
    server.next = "slow";
    expect(await press(seen(row("a")))).toMatchObject({ kind: "error", unsure: true }); // the browser stopped waiting
    expect(server.committed).toBe(0); // the server has not seen it yet
    const second = await press(seen(row("a"))); // the check says not received, so this press sends under a new key
    expect(second).toMatchObject({ kind: "sent", recovered: false });
    expect(server.committed).toBe(1);
    server.arrive(); // the first request now reaches the server
    expect(server.lateRefused).toBe(1); // its rows were already taken by the second send: refused, nothing placed
    expect(server.committed).toBe(1);
    expect([...server.submissions.keys()]).toEqual(["key-000002"]);
  });

  it("a plain refusal clears the key (nothing was sent under it) and says why", async () => {
    server.rows = [row("a")];
    // another device takes the row just before this send arrives
    const real = server.api;
    server.api = async (path, method, body) => {
      if (method === "POST") server.consumed.add("a");
      return real(path, method, body);
    };
    const refused = await runSend({ api: server.api, storage, reviewed: seen(row("a")), skipUnavailable: false, makeKey });
    expect(refused).toMatchObject({ kind: "error", unsure: false, message: expect.stringMatching(/already sent/i) });
    expect(storage.value).toBeNull();
  });
});

describe("sending only what the guest saw priced (F06)", () => {
  const priced = (...rows: Row[]) => rows.map(({ id, quantity, note, unitPrice }) => ({ id, quantity, note, unitPrice }));
  const rates = { gst: 5, service: 10 };
  const pressWith = (reviewed: ReturnType<typeof priced>, shown = rates) => runSend({ api: server.api, storage, reviewed, rates: shown, skipUnavailable: false, makeKey });

  it("sends the prices and rates the guest saw along with the list", async () => {
    server.rows = [row("a", { unitPrice: 40, quantity: 2 }), row("b", { unitPrice: 100 })];
    expect(await pressWith(priced(...server.rows))).toMatchObject({ kind: "sent" });
    expect(server.posted[0]).toMatchObject({ rows: [{ id: "a", unitPrice: 40 }, { id: "b", unitPrice: 100 }], rates });
  });

  it("a price that changed since the guest looked: nothing is sent and the change is said", async () => {
    server.rows = [row("a", { unitPrice: 40 })];
    const reviewed = priced(...server.rows);
    server.rows[0].unitPrice = 55;
    const outcome = await pressWith(reviewed);
    expect(outcome).toMatchObject({ kind: "changed", repriced: 1, added: 0, removed: 0, changed: 0 });
    expect(outcome.kind === "changed" && outcome.message).toMatch(/1 price changed/);
    expect(server.committed).toBe(0);
    expect(server.posted).toEqual([]); // not even asked: the phone saw it first
    // looking again and pressing Send goes through
    expect(await pressWith(priced(...server.open()))).toMatchObject({ kind: "sent" });
  });

  it("one price up and another down by the same amount is still a change", async () => {
    server.rows = [row("a", { unitPrice: 40 }), row("b", { unitPrice: 100 })];
    const reviewed = priced(...server.rows);
    server.rows[0].unitPrice = 50;
    server.rows[1].unitPrice = 90;
    expect(await pressWith(reviewed)).toMatchObject({ kind: "changed", repriced: 2 });
  });

  it("the tax or service charge changed: nothing is sent and it is said", async () => {
    server.rows = [row("a", { unitPrice: 40 })];
    const reviewed = priced(...server.rows);
    server.rates = { gst: 0, service: 0 };
    const outcome = await pressWith(reviewed);
    expect(outcome).toMatchObject({ kind: "changed", ratesChanged: true });
    expect(outcome.kind === "changed" && outcome.message).toMatch(/tax or service charge changed/);
    expect(server.committed).toBe(0);
  });

  it("a price that moves AFTER the phone looked but before the send arrives is refused by the server, and the key is not kept", async () => {
    server.rows = [row("a", { unitPrice: 40 })];
    const reviewed = priced(...server.rows);
    const real = server.api;
    // the list read at press time still shows 40; by the time the send arrives the price is 55
    const racing: typeof real = async (path, method, body) => {
      const answer = JSON.parse(JSON.stringify(await real(path, method, body))); // what was read, as it was then
      if (method === "GET" && path === "/api/table-session") server.rows[0].unitPrice = 55;
      return answer;
    };
    const outcome = await runSend({ api: racing, storage, reviewed, rates, skipUnavailable: false, makeKey });
    expect(outcome).toMatchObject({ kind: "error", unsure: false });
    expect(outcome.kind === "error" && outcome.message).toMatch(/price changed/i);
    expect(server.committed).toBe(0);
    expect(storage.value).toBeNull(); // a clear refusal: nothing was sent under this key
  });

  it("a guest whose list has no prices (older screen) is not held to them", async () => {
    server.rows = [row("a", { unitPrice: 40 })];
    server.rows[0].unitPrice = 99;
    expect(await press(seen(row("a")))).toMatchObject({ kind: "sent" });
    expect(server.posted[0]).toMatchObject({ rows: [{ id: "a" }] });
    expect((server.posted[0] as { rows: Array<Record<string, unknown>> }).rows[0]).not.toHaveProperty("unitPrice");
  });

  it("words and differences: prices and rates are told after the dishes", () => {
    expect(changedWords({ added: 0, removed: 0, changed: 0, repriced: 2, ratesChanged: true })).toBe(
      "The list changed while you were looking (2 prices changed, the tax or service charge changed). Please check it and send again.",
    );
    expect(differenceOf([{ id: "a", quantity: 1, note: null, unitPrice: 40 }], [{ id: "a", quantity: 1, note: null, unitPrice: 40 }], { reviewed: rates, now: rates })).toBeNull();
    expect(differenceOf([{ id: "a", quantity: 1, note: null, unitPrice: 40 }], [{ id: "a", quantity: 1, note: null, unitPrice: 40.004 }])).toBeNull(); // below a chhertum
  });
});

describe("words and differences", () => {
  it("says what changed, in the order added, removed, changed", () => {
    expect(changedWords({ added: 2, removed: 0, changed: 0 })).toBe("The list changed while you were looking (2 dishes added). Please check it and send again.");
    expect(changedWords({ added: 1, removed: 1, changed: 1 })).toBe("The list changed while you were looking (1 dish added, 1 removed, 1 changed). Please check it and send again.");
  });

  it("sees no difference in the same list, whatever the order, and treats an empty note like none", () => {
    expect(differenceOf([{ id: "a", quantity: 1, note: null }, { id: "b", quantity: 2, note: "x" }], [{ id: "b", quantity: 2, note: "x" }, { id: "a", quantity: 1, note: null }])).toBeNull();
    expect(differenceOf([{ id: "a", quantity: 1, note: null }], [{ id: "a", quantity: 1, note: null }])).toBeNull();
  });
});
