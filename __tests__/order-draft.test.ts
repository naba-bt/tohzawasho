import { describe, expect, it } from "vitest";
import {
  DRAFT_MAX_AGE_MS,
  clearOrderDraft,
  loadOrderDraft,
  saveOrderDraft,
  type DraftItem,
  type DraftStorage,
} from "@/lib/client/order-draft";

// The owner's unsent order (issue #98): saved as the cart changes, given back when the panel is opened again
// for the same table, and never trusted blindly (it may be old, damaged or not ours).

function memory(): DraftStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const item = (over: Partial<DraftItem> = {}): DraftItem => ({
  line_id: "new-1",
  menu_item_id: "ema",
  size_id: "reg",
  item_name: "Ema Datshi",
  size_name: "Regular",
  unit_price: 200,
  quantity: 2,
  status: "pending",
  ...over,
});

const T4 = "table-4";
const NOW = Date.parse("2026-11-25T12:00:00Z");

describe("saving and giving back an unsent order", () => {
  it("gives back exactly what was saved, for the same table", () => {
    const storage = memory();
    saveOrderDraft(storage, T4, { items: [item(), item({ line_id: "new-2", menu_item_id: "suja", item_name: "Suja", quantity: 1 })], note: "No chilli" }, NOW);
    expect(loadOrderDraft(storage, T4, NOW + 60_000)).toEqual({
      items: [item(), item({ line_id: "new-2", menu_item_id: "suja", item_name: "Suja", quantity: 1 })],
      note: "No chilli",
    });
  });

  it("keeps each table's draft apart", () => {
    const storage = memory();
    saveOrderDraft(storage, T4, { items: [item()], note: "" }, NOW);
    expect(loadOrderDraft(storage, "table-5", NOW)).toBeNull();
    expect(loadOrderDraft(storage, T4, NOW)).not.toBeNull();
  });

  it("a note alone is worth keeping, and an empty cart with no note is forgotten", () => {
    const storage = memory();
    saveOrderDraft(storage, T4, { items: [], note: "Birthday" }, NOW);
    expect(loadOrderDraft(storage, T4, NOW)).toEqual({ items: [], note: "Birthday" });
    saveOrderDraft(storage, T4, { items: [], note: "  " }, NOW);
    expect(storage.data.size).toBe(0);
  });

  it("is forgotten when cleared (the order was sent, or the cart was discarded)", () => {
    const storage = memory();
    saveOrderDraft(storage, T4, { items: [item()], note: "" }, NOW);
    clearOrderDraft(storage, T4);
    expect(loadOrderDraft(storage, T4, NOW)).toBeNull();
  });
});

describe("not trusting what is in storage", () => {
  it("does not offer a draft that is too old, and forgets it", () => {
    const storage = memory();
    saveOrderDraft(storage, T4, { items: [item()], note: "" }, NOW);
    expect(loadOrderDraft(storage, T4, NOW + DRAFT_MAX_AGE_MS)).not.toBeNull();
    expect(loadOrderDraft(storage, T4, NOW + DRAFT_MAX_AGE_MS + 1)).toBeNull();
    expect(storage.data.size).toBe(0);
  });

  it("ignores and removes anything that is not a draft this code wrote", () => {
    const bad = [
      "not json",
      "null",
      JSON.stringify({ v: 2, savedAt: NOW, items: [item()], note: "" }),
      JSON.stringify({ v: 1, savedAt: "yesterday", items: [item()], note: "" }),
      JSON.stringify({ v: 1, savedAt: NOW, items: "x", note: "" }),
      JSON.stringify({ v: 1, savedAt: NOW, items: [item({ quantity: 0 })], note: "" }),
      JSON.stringify({ v: 1, savedAt: NOW, items: [item({ quantity: 1.5 })], note: "" }),
      JSON.stringify({ v: 1, savedAt: NOW, items: [item({ unit_price: -1 })], note: "" }),
      JSON.stringify({ v: 1, savedAt: NOW, items: [{ ...item(), status: "served" }], note: "" }),
      JSON.stringify({ v: 1, savedAt: NOW, items: [{ ...item(), item_name: "" }], note: "" }),
      JSON.stringify({ v: 1, savedAt: NOW, items: [item()], note: 5 }),
      JSON.stringify({ v: 1, savedAt: NOW + 10 * DRAFT_MAX_AGE_MS, items: [item()], note: "" }), // from the future
      JSON.stringify({ v: 1, savedAt: NOW, items: [], note: "" }),
    ];
    for (const raw of bad) {
      const storage = memory();
      storage.data.set(`tzs_order_draft_${T4}`, raw);
      expect(loadOrderDraft(storage, T4, NOW), raw).toBeNull();
      expect(storage.data.size, raw).toBe(0);
    }
  });

  it("limits what it will take back (too many lines, a note that is too long)", () => {
    const storage = memory();
    storage.data.set(`tzs_order_draft_${T4}`, JSON.stringify({ v: 1, savedAt: NOW, items: Array.from({ length: 101 }, (_, i) => item({ line_id: `n-${i}` })), note: "" }));
    expect(loadOrderDraft(storage, T4, NOW)).toBeNull();
    storage.data.set(`tzs_order_draft_${T4}`, JSON.stringify({ v: 1, savedAt: NOW, items: [item()], note: "x".repeat(501) }));
    expect(loadOrderDraft(storage, T4, NOW)).toBeNull();
  });
});

describe("a browser that refuses storage", () => {
  const refusing: DraftStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };

  it("never throws: saving is skipped, loading finds nothing, clearing is harmless", () => {
    expect(() => saveOrderDraft(refusing, T4, { items: [item()], note: "" }, NOW)).not.toThrow();
    expect(loadOrderDraft(refusing, T4, NOW)).toBeNull();
    expect(() => clearOrderDraft(refusing, T4)).not.toThrow();
  });

  it("and with no storage at all", () => {
    expect(() => saveOrderDraft(null, T4, { items: [item()], note: "" })).not.toThrow();
    expect(loadOrderDraft(null, T4)).toBeNull();
    expect(() => clearOrderDraft(null, T4)).not.toThrow();
  });
});
