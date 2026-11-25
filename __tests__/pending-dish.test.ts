import { describe, expect, it } from "vitest";
import { PENDING_DISH_MS, clearPending, dishFate, loadPending, savePending, settleAfterAdd, type DishAnswer, type DishStore, type PendingDish } from "@/components/customer-menu/pendingDish";
import { addDish, type AddBody } from "@/components/customer-menu/addFlow";
import type { ApiResult } from "@/components/customer-menu/tableSessionApi";

// A dish tapped before the guest is let in (audit F12, issue #121): kept per table, for a short while, in this tab's
// session storage, so a reload while the owner answers does not lose it.

const memoryStore = (): DishStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
};
const NOW = 1_800_000_000_000;
const dish = (over: Partial<PendingDish> = {}): PendingDish => ({ itemId: "momo", size: "Regular", qty: 2, note: null, key: "key-1", at: NOW, ...over });

describe("a dish kept until the guest is let in", () => {
  it("comes back after a reload, with the same key, so a repeat of the add cannot double it", () => {
    const store = memoryStore();
    savePending(store, "T1", dish({ note: "no chilli" }));
    expect(loadPending(store, "T1", NOW + 60_000)).toEqual(dish({ note: "no chilli" }));
  });

  it("belongs to its own table only", () => {
    const store = memoryStore();
    savePending(store, "T1", dish());
    expect(loadPending(store, "T2", NOW)).toBeNull();
  });

  it("is forgotten when cleared, and after half an hour", () => {
    const store = memoryStore();
    savePending(store, "T1", dish());
    expect(loadPending(store, "T1", NOW + PENDING_DISH_MS)).not.toBeNull();
    expect(loadPending(store, "T1", NOW + PENDING_DISH_MS + 1)).toBeNull();
    expect(store.data.size).toBe(0); // an old one is removed, not left behind
    savePending(store, "T1", dish());
    clearPending(store, "T1");
    expect(loadPending(store, "T1", NOW)).toBeNull();
  });

  it("ignores, and removes, what is stored but is not a dish", () => {
    const store = memoryStore();
    for (const junk of ["not json", "null", "42", JSON.stringify({ itemId: 5 }), JSON.stringify({ ...dish(), qty: "2" }), JSON.stringify({ ...dish(), at: NOW + 10 * 60_000 })]) {
      store.setItem("tzs_pending_dish_T1", junk);
      expect(loadPending(store, "T1", NOW)).toBeNull();
      expect(store.data.size).toBe(0);
    }
  });

  it("works with no storage at all (a private window), and when storage throws", () => {
    expect(() => savePending(null, "T1", dish())).not.toThrow();
    expect(loadPending(null, "T1", NOW)).toBeNull();
    expect(() => clearPending(null, "T1")).not.toThrow();
    const broken: DishStore = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("full"); },
      removeItem: () => { throw new Error("blocked"); },
    };
    expect(() => savePending(broken, "T1", dish())).not.toThrow();
    expect(loadPending(broken, "T1", NOW)).toBeNull();
    expect(() => clearPending(broken, "T1")).not.toThrow();
  });
});

describe("what becomes of a kept dish when the server answers", () => {
  const member: DishAnswer = { view: { state: "member", tableId: "T1" } };
  const none: DishAnswer = { view: { state: "none" }, resume: { state: "none" } };
  const joining: DishAnswer = { view: { state: "visitor", waiting: true } };
  const declined: DishAnswer = { view: { state: "visitor", waiting: false } };
  const resuming = (tableId: string): DishAnswer => ({ view: { state: "none" }, resume: { state: "waiting", tableId } });

  it("is added as soon as the guest is at this table, also when the page opened after they were let in", () => {
    expect(dishFate(member, "T1", false)).toBe("add");
    expect(dishFate(member, "T1", true)).toBe("add");
    expect(dishFate({ view: { state: "member", tableId: "T2" } }, "T1", false)).toBe("keep"); // a member of another table is not at this one
  });

  it("is kept while the guest waits to be let in, also after a reload", () => {
    expect(dishFate(joining, "T1", false)).toBe("keep");
    expect(dishFate(joining, "T1", true)).toBe("keep");
  });

  it("is kept while a request to resume this table's closed order waits for the owner, also after a reload", () => {
    // what GET /api/table-session answers then: no table, with a resume offer that is waiting
    expect(dishFate(resuming("T1"), "T1", true)).toBe("keep");
    expect(dishFate(resuming("T1"), "T1", false)).toBe("keep");
    // a resume request for another table says nothing about this one
    expect(dishFate(resuming("T2"), "T1", true)).toBe("forget");
    // there is something to resume but nobody has asked yet
    expect(dishFate({ view: { state: "none" }, resume: { state: "can_resume", tableId: "T1" } }, "T1", true)).toBe("forget");
  });

  it("is forgotten after a reload when the guest is neither in nor waiting (told no, table closed, never asked)", () => {
    expect(dishFate(none, "T1", true)).toBe("forget");
    expect(dishFate(declined, "T1", true)).toBe("forget");
  });

  it("is kept on a later answer that is neither, since the name question may still be open on screen", () => {
    expect(dishFate(none, "T1", false)).toBe("keep");
    expect(dishFate(declined, "T1", false)).toBe("keep");
  });
});

// The whole story of a kept dish, with a fake server that makes a row once per request key (as the real one does).
describe("a kept dish added after admission, when answers get lost", () => {
  const server = () => {
    const rows = new Map<string, number>();
    let calls = 0;
    // `commit`: whether the server makes the row; `answer`: whether the answer gets back.
    const post = (behaviour: (call: number) => { commit: boolean; answer: boolean }) => async (body: AddBody & { requestKey: string }): Promise<ApiResult> => {
      const { commit, answer } = behaviour(++calls);
      if (commit && !rows.has(body.requestKey)) rows.set(body.requestKey, body.quantity);
      return answer ? { ok: true, status: 200, rowId: body.requestKey } : { ok: false, status: 0, reason: "unavailable" };
    };
    return { rows, post, calls: () => calls };
  };
  const body: AddBody = { menuItemId: "momo", sizeId: "r", quantity: 2, note: null };
  const wait = async () => {};
  // What the hook does: hand the dish over, add it, and settle the kept record by the answer.
  const handOff = async (store: DishStore, post: (b: AddBody & { requestKey: string }) => Promise<ApiResult>) => {
    const kept = loadPending(store, "T1", NOW)!;
    const result = await addDish({ post, wait, body, requestKey: kept.key });
    settleAfterAdd(store, "T1", kept.key, result, NOW);
    return result;
  };

  it("drops before the server commits, on both tries: the dish stays kept, and a reload adds it exactly once", async () => {
    const store = memoryStore();
    const fake = server();
    savePending(store, "T1", dish());
    const first = await handOff(store, fake.post(() => ({ commit: false, answer: false })));
    expect(first.ok).toBe(false);
    expect(fake.calls()).toBe(2); // two tries, no answer
    expect(fake.rows.size).toBe(0);
    expect(loadPending(store, "T1", NOW)?.key).toBe("key-1"); // still kept: its outcome is not known
    // reload: the kept dish is restored with its key and added again
    const second = await handOff(store, fake.post(() => ({ commit: true, answer: true })));
    expect(second.ok).toBe(true);
    expect([...fake.rows.keys()]).toEqual(["key-1"]); // exactly one dish
    expect(loadPending(store, "T1", NOW)).toBeNull(); // known now, so forgotten
  });

  it("commits but the answer is lost every time: a reload repeats the same key and there is still one dish", async () => {
    const store = memoryStore();
    const fake = server();
    savePending(store, "T1", dish());
    await handOff(store, fake.post(() => ({ commit: true, answer: false })));
    expect(fake.rows.size).toBe(1);
    expect(loadPending(store, "T1", NOW)).not.toBeNull();
    const again = await handOff(store, fake.post(() => ({ commit: true, answer: true })));
    expect(again.ok).toBe(true);
    expect(fake.rows.size).toBe(1);
    expect(loadPending(store, "T1", NOW)).toBeNull();
  });

  it("two unknown outcomes with no reload leave the kept dish in place and add nothing twice", async () => {
    const store = memoryStore();
    const fake = server();
    savePending(store, "T1", dish());
    await handOff(store, fake.post(() => ({ commit: true, answer: false })));
    expect(loadPending(store, "T1", NOW)).not.toBeNull();
    expect(fake.rows.size).toBe(1);
  });

  it("an answer that arrives clears it, a refusal ends it too, and a failing server is not an answer", async () => {
    const store = memoryStore();
    savePending(store, "T1", dish());
    expect((await handOff(store, server().post(() => ({ commit: true, answer: true })))).ok).toBe(true);
    expect(loadPending(store, "T1", NOW)).toBeNull();

    savePending(store, "T1", dish());
    settleAfterAdd(store, "T1", "key-1", { ok: false, status: 409, reason: "dish_unavailable" }, NOW);
    expect(loadPending(store, "T1", NOW)).toBeNull();

    savePending(store, "T1", dish());
    settleAfterAdd(store, "T1", "key-1", { ok: false, status: 503, reason: "unavailable" }, NOW);
    expect(loadPending(store, "T1", NOW)).not.toBeNull();
  });

  it("never clears a different dish that was kept in the meantime", () => {
    const store = memoryStore();
    savePending(store, "T1", dish({ key: "key-2" }));
    settleAfterAdd(store, "T1", "key-1", { ok: true, status: 200 }, NOW);
    expect(loadPending(store, "T1", NOW)?.key).toBe("key-2");
  });
});
