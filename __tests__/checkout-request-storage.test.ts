import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STALE_AFTER_MS,
  clearStoredCheckout,
  readStoredCheckout,
  writeStoredCheckout,
} from "@/lib/client/checkout-request";

// The unresolved checkout request id kept in the browser (billing 3/5, issue #157): only the id, the order and the quote's
// fingerprint, never payer details; and it still works when storage is blocked.

class FakeStorage {
  private map = new Map<string, string>();
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

const entry = (orderId: string, startedAt: number) => ({ requestId: `req-${orderId}-00000000`, orderId, quoteFingerprint: "f".repeat(64), startedAt });

describe("the saved checkout request id", () => {
  let storage: FakeStorage;
  beforeEach(() => {
    storage = new FakeStorage();
    vi.stubGlobal("window", { localStorage: storage });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the id, the order and the quote fingerprint per user and order, and nothing about the payers", () => {
    writeStoredCheckout("user-1", entry("order-1", 1000));
    expect(readStoredCheckout("user-1", "order-1")).toEqual(entry("order-1", 1000));
    expect(readStoredCheckout("user-2", "order-1")).toBeNull();
    expect(readStoredCheckout("user-1", "order-2")).toBeNull();
    const raw = JSON.parse(storage.getItem("tzs-checkout:user-1:order-1")!);
    expect(Object.keys(raw).sort()).toEqual(["orderId", "quoteFingerprint", "requestId", "startedAt"]);
  });

  it("clears an entry once its outcome is known", () => {
    writeStoredCheckout("user-1", entry("order-1", 1000));
    clearStoredCheckout("user-1", "order-1");
    expect(readStoredCheckout("user-1", "order-1")).toBeNull();
  });

  it("drops ids nobody resolved for a week when a new attempt is saved, and keeps recent ones and other keys", () => {
    const now = 10 * STALE_AFTER_MS;
    writeStoredCheckout("user-1", entry("old", now - STALE_AFTER_MS - 1));
    writeStoredCheckout("user-1", entry("recent", now - 1000));
    storage.setItem("something-else", "kept");
    writeStoredCheckout("user-1", entry("new", now));
    expect(readStoredCheckout("user-1", "old")).toBeNull();
    expect(readStoredCheckout("user-1", "recent")).not.toBeNull();
    expect(readStoredCheckout("user-1", "new")).not.toBeNull();
    expect(storage.getItem("something-else")).toBe("kept");
  });

  it("ignores a damaged entry", () => {
    storage.setItem("tzs-checkout:user-1:order-1", "{not json");
    expect(readStoredCheckout("user-1", "order-1")).toBeNull();
    storage.setItem("tzs-checkout:user-1:order-2", JSON.stringify({ requestId: 5 }));
    expect(readStoredCheckout("user-1", "order-2")).toBeNull();
  });

  it("does nothing, without throwing, when storage is blocked or there is no window", () => {
    vi.stubGlobal("window", { get localStorage(): Storage { throw new Error("blocked"); } });
    expect(() => writeStoredCheckout("user-1", entry("order-1", 1))).not.toThrow();
    expect(readStoredCheckout("user-1", "order-1")).toBeNull();
    expect(() => clearStoredCheckout("user-1", "order-1")).not.toThrow();
    vi.unstubAllGlobals();
    expect(readStoredCheckout("user-1", "order-1")).toBeNull();
  });
});
