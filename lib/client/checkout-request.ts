// The unresolved checkout request id, kept in this browser (billing 3/5, issue #157).
//
// Why: a payment answer can be lost (a dropped connection, a reload while the server was working). The id of the attempt
// is kept so that, when the owner comes back, the screen can ask the server what happened to THAT attempt before it lets
// another confirm through. Nothing about the payers is kept here: no phone, journal number or amount, only the id, the
// order and the fingerprint of the quote that was being paid.
//
// Kept per user (an owner has one restaurant) and per order. Storage can be blocked or cleared (a private window, cleared
// site data): every access is wrapped, and a screen without it still works, it just cannot recognise a lost answer after
// a reload. The server stays the one source of truth, so this is only a memory aid. No React in here, so it is tested in node.

const PREFIX = "tzs-checkout:";

export type StoredCheckout = {
  requestId: string;
  orderId: string;
  /** The quote fingerprint the owner reviewed (not payer details). */
  quoteFingerprint: string;
  startedAt: number;
};

const key = (userId: string, orderId: string) => `${PREFIX}${userId}:${orderId}`;

const store = (): Storage | null => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};

/** A new request id for one checkout attempt (8 to 64 characters, letters, digits, - and _). */
export function newRequestId(): string {
  const c = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && "randomUUID" in c) return c.randomUUID();
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export function readStoredCheckout(userId: string, orderId: string): StoredCheckout | null {
  try {
    const raw = store()?.getItem(key(userId, orderId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<StoredCheckout>;
    if (typeof value.requestId !== "string" || typeof value.orderId !== "string" || typeof value.quoteFingerprint !== "string") return null;
    return { requestId: value.requestId, orderId: value.orderId, quoteFingerprint: value.quoteFingerprint, startedAt: Number(value.startedAt) || 0 };
  } catch {
    return null;
  }
}

/** A saved id nobody resolved for this long is dropped: if the payment went through, its order is paid and has no Pay button. */
export const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

function pruneStale(storage: Storage, now: number): void {
  for (let i = storage.length - 1; i >= 0; i--) {
    const name = storage.key(i);
    if (!name || !name.startsWith(PREFIX)) continue;
    let startedAt = 0;
    try {
      startedAt = Number((JSON.parse(storage.getItem(name) ?? "{}") as { startedAt?: unknown }).startedAt) || 0;
    } catch {
      // unreadable: treated as old
    }
    if (now - startedAt > STALE_AFTER_MS) storage.removeItem(name);
  }
}

export function writeStoredCheckout(userId: string, entry: StoredCheckout): void {
  try {
    const storage = store();
    if (storage) pruneStale(storage, entry.startedAt);
    storage?.setItem(key(userId, entry.orderId), JSON.stringify({ requestId: entry.requestId, orderId: entry.orderId, quoteFingerprint: entry.quoteFingerprint, startedAt: entry.startedAt }));
  } catch {
    // blocked or full: the server still answers for the id
  }
}

export function clearStoredCheckout(userId: string, orderId: string): void {
  try {
    store()?.removeItem(key(userId, orderId));
  } catch {
    // nothing to clear
  }
}
