import { describe, expect, it } from "vitest";
import { PENDING_DISH_MS, clearPending, dishFate, loadPending, savePending, type DishStore, type PendingDish } from "@/components/customer-menu/pendingDish";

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
  it("is added as soon as the guest is at the table", () => {
    expect(dishFate({ atTable: true, firstAnswer: false, waiting: false })).toBe("add");
    expect(dishFate({ atTable: true, firstAnswer: true, waiting: false })).toBe("add"); // let in while the page was closed
  });
  it("is kept while the guest waits to be let in, also after a reload", () => {
    expect(dishFate({ atTable: false, firstAnswer: false, waiting: true })).toBe("keep");
    expect(dishFate({ atTable: false, firstAnswer: true, waiting: true })).toBe("keep");
  });
  it("is forgotten after a reload when the guest is neither in nor waiting (told no, table closed, never asked)", () => {
    expect(dishFate({ atTable: false, firstAnswer: true, waiting: false })).toBe("forget");
  });
  it("is kept on a later answer that is neither (the name question is still open on screen)", () => {
    expect(dishFate({ atTable: false, firstAnswer: false, waiting: false })).toBe("keep");
  });
});
