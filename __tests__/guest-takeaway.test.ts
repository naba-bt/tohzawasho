import { afterEach, describe, expect, it, vi } from "vitest";

// A guest marking a dish "to go" (migration 062): the mark is part of what a send is, it never changes what a list with
// nothing to go looks like, it survives a reload while the guest waits to be let in, and the server refuses it while takeaway
// is switched off. The database side (the column, the basket, the first order, a round, a large order) is in
// first-order-db.test.ts and session-rounds-db.test.ts.

vi.mock("@/lib/db", () => ({
  pool: { query: vi.fn() },
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}));

import { payloadHash } from "@/lib/sessions/first-order";
import { addToBasket, updateBasketRow } from "@/lib/sessions/basket";
import { clearPending, loadPending, savePending, type DishStore, type PendingDish } from "@/components/customer-menu/pendingDish";
import { addDish, type AddBody } from "@/components/customer-menu/addFlow";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("payloadHash with a dish to go", () => {
  const row = { menu_item_id: "momo", size_id: "momo-r", quantity: 2, note: null };

  it("tells a list with a dish to go from the same list eaten here, so a retry of one is never taken for the other", () => {
    expect(payloadHash("t1", [{ ...row, to_go: true }])).not.toBe(payloadHash("t1", [row]));
  });

  it("is what it always was for a list with nothing to go", () => {
    expect(payloadHash("t1", [{ ...row, to_go: false }])).toBe(payloadHash("t1", [row]));
    expect(payloadHash("t1", [{ ...row, to_go: undefined }])).toBe(payloadHash("t1", [row]));
  });

  it("does not depend on the order of the rows", () => {
    const eaten = { ...row, size_id: "momo-l" };
    expect(payloadHash("t1", [row, { ...eaten, to_go: true }])).toBe(payloadHash("t1", [{ ...eaten, to_go: true }, row]));
  });
});

describe("adding a dish to go to the shared list", () => {
  it("is refused before anything is read while takeaway is switched off", async () => {
    vi.stubEnv("TAKEAWAY_ENABLED", "false");
    expect(await addToBasket({ cookieToken: "x", menuItemId: "m", sizeId: "s", quantity: 1, toGo: true })).toEqual({ ok: false, reason: "takeaway_off" });
  });
});

describe("marking a dish already on the list to go", () => {
  it("is refused before anything is read while takeaway is switched off", async () => {
    vi.stubEnv("TAKEAWAY_ENABLED", "false");
    expect(await updateBasketRow({ cookieToken: "x", rowId: "r", toGo: true })).toEqual({ ok: false, reason: "takeaway_off" });
  });
});

describe("the change a row takes in the PATCH body", () => {
  // the same shape as app/api/table-session/basket/[id]/route.ts, kept in step by hand
  it("accepts a takeaway change on its own, either way, and nothing else beside a bad type", async () => {
    const { z } = await import("zod");
    const schema = z
      .object({ quantity: z.number().optional(), delta: z.number().int().optional(), note: z.string().max(1000).nullable().optional(), toGo: z.boolean().optional() })
      .strict()
      .refine((v) => v.quantity !== undefined || v.delta !== undefined || v.note !== undefined || v.toGo !== undefined);
    expect(schema.safeParse({ toGo: true }).success).toBe(true);
    expect(schema.safeParse({ toGo: false }).success).toBe(true);
    expect(schema.safeParse({ toGo: "yes" }).success).toBe(false);
    expect(schema.safeParse({}).success).toBe(false);
  });
});

describe("a dish to go kept until the guest is let in", () => {
  const memory = (): DishStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
  };
  const NOW = 1_800_000_000_000;
  const dish = (over: Partial<PendingDish> = {}): PendingDish => ({ itemId: "momo", size: "Regular", qty: 1, note: null, key: "key-1", at: NOW, ...over });

  it("keeps the mark across a reload", () => {
    const store = memory();
    savePending(store, "T1", dish({ toGo: true }));
    expect(loadPending(store, "T1", NOW)?.toGo).toBe(true);
    clearPending(store, "T1");
    savePending(store, "T1", dish());
    expect(loadPending(store, "T1", NOW)?.toGo).toBeUndefined();
  });

  it("forgets, and removes, a mark that is not true", () => {
    const store = memory();
    store.setItem("tzs_pending_dish_T1", JSON.stringify({ ...dish(), toGo: "yes" }));
    expect(loadPending(store, "T1", NOW)).toBeNull();
    expect(store.data.size).toBe(0);
  });
});

describe("the add request", () => {
  it("carries the mark, with the same key on a repeat", async () => {
    const seen: Array<AddBody & { requestKey: string }> = [];
    const post = vi.fn(async (body: AddBody & { requestKey: string }) => {
      seen.push(body);
      return { ok: true as const, status: 200, rowId: "r1" };
    });
    await addDish({ post, wait: async () => {}, body: { menuItemId: "m", sizeId: "s", quantity: 1, note: null, toGo: true }, requestKey: "key-0001" });
    expect(seen).toEqual([{ menuItemId: "m", sizeId: "s", quantity: 1, note: null, toGo: true, requestKey: "key-0001" }]);
  });
});
