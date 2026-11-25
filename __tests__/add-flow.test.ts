import { describe, expect, it } from "vitest";
import { addDish, newRequestKey, RETRY_AFTER_MS, type AddBody } from "@/components/customer-menu/addFlow";
import type { ApiResult } from "@/components/customer-menu/tableSessionApi";

// What pressing Add does when an answer may get lost (audit F04, issue #121), against a small pretend server that
// behaves as the real one does: a key it has seen gets the row it already made, and an answer can be lost AFTER the
// dish was added.

const BODY: AddBody = { menuItemId: "m", sizeId: "s", quantity: 1, note: null };

function pretendServer(script: Array<"ok" | "lose" | "drop" | "gateway">) {
  const s = { rows: [] as string[], byKey: new Map<string, string>(), calls: [] as string[], waits: [] as number[] };
  const post = async (body: AddBody & { requestKey: string }): Promise<ApiResult> => {
    s.calls.push(body.requestKey);
    const step = script.shift() ?? "ok";
    if (step === "drop") return { ok: false, status: 0, reason: "unavailable" }; // never reached the server
    let id = s.byKey.get(body.requestKey);
    const replayed = id !== undefined;
    if (!id) {
      id = `row-${s.rows.length + 1}`;
      s.rows.push(id);
      s.byKey.set(body.requestKey, id);
    }
    if (step === "lose") return { ok: false, status: 0, reason: "unavailable" }; // added, the answer never arrives
    if (step === "gateway") return { ok: false, status: 502, reason: "unavailable" }; // added, the gateway failed
    return { ok: true, status: 200, rowId: id, replayed } as ApiResult;
  };
  const wait = async (ms: number) => void s.waits.push(ms);
  return { s, post, wait };
}

describe("adding a dish when the answer may get lost (audit F04)", () => {
  it("an answer that comes back ends it: one request, no wait", async () => {
    const { s, post, wait } = pretendServer(["ok"]);
    const result = await addDish({ post, wait, body: BODY, requestKey: "press-0000001" });
    expect(result).toMatchObject({ ok: true, rowId: "row-1" });
    expect(s.calls).toHaveLength(1);
    expect(s.waits).toEqual([]);
  });

  it("a lost answer after the dish was added: asked again with the same key, the dish is on the list once", async () => {
    const { s, post, wait } = pretendServer(["lose"]);
    const result = await addDish({ post, wait, body: BODY, requestKey: "press-0000001" });
    expect(result).toMatchObject({ ok: true, rowId: "row-1", replayed: true });
    expect(s.rows).toEqual(["row-1"]);
    expect(s.calls).toEqual(["press-0000001", "press-0000001"]);
    expect(s.waits).toEqual([RETRY_AFTER_MS]);
  });

  it("a request that never arrived is sent again and added once", async () => {
    const { s, post, wait } = pretendServer(["drop"]);
    const result = await addDish({ post, wait, body: BODY, requestKey: "press-0000001" });
    expect(result).toMatchObject({ ok: true, replayed: false });
    expect(s.rows).toEqual(["row-1"]);
  });

  it("a gateway failure after the dish was added is treated the same way", async () => {
    const { s, post, wait } = pretendServer(["gateway"]);
    expect(await addDish({ post, wait, body: BODY, requestKey: "press-0000001" })).toMatchObject({ ok: true, replayed: true });
    expect(s.rows).toHaveLength(1);
  });

  it("two failures in a row: asks twice, no more, and tells the guest", async () => {
    const { s, post, wait } = pretendServer(["drop", "drop", "ok"]);
    const result = await addDish({ post, wait, body: BODY, requestKey: "press-0000001" });
    expect(result).toMatchObject({ ok: false, status: 0 });
    expect(s.calls).toHaveLength(2);
    expect(s.rows).toEqual([]);
  });

  it("a refusal is an answer: it is not asked again", async () => {
    let calls = 0;
    const post = async (): Promise<ApiResult> => (calls++, { ok: false, status: 409, reason: "list_full" });
    const result = await addDish({ post, wait: async () => {}, body: BODY, requestKey: "press-0000001" });
    expect(result).toMatchObject({ ok: false, reason: "list_full" });
    expect(calls).toBe(1);
  });

  it("two presses make two keys, so two portions", async () => {
    const { s, post, wait } = pretendServer(["ok", "ok"]);
    await addDish({ post, wait, body: BODY, requestKey: newRequestKey() });
    await addDish({ post, wait, body: BODY, requestKey: newRequestKey() });
    expect(s.rows).toHaveLength(2);
    expect(newRequestKey()).not.toBe(newRequestKey());
    expect(newRequestKey().length).toBeGreaterThanOrEqual(8);
  });
});
