// The kitchen's and the bar's "cancelled by the owner" notices (plan next-party section 10): a cook taps Got it once
// and the notice stays gone, also after the screen is reloaded (for instance by the "An update is ready" banner).
//
// Kept in the browser's local storage, one small entry per business and station: a kitchen tablet is its own device
// and the page may be closed and opened again within the notice's life (the server shows a cancellation for
// CANCELLATION_NOTICE_MINUTES, 15). Nothing in it is personal: a table's notice key and when it was dismissed.
// Entries older than the notice's life are dropped as the list is read or written, so it cannot grow. Storage is passed
// in so this is tested in node, and every read and write is guarded, because a browser may refuse storage altogether
// (then the notices simply come back after a reload, as before).

export type NoticeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** A little longer than the server's 15 minutes, so a dismissed notice never reappears before it is gone for good. */
export const DISMISSED_MAX_AGE_MS = 30 * 60 * 1000;
const MAX_KEYS = 200;

const keyOf = (businessId: string | null, station: string) => `tzs_station_notices_${businessId ?? "none"}_${station}`;

type Stored = Record<string, number>;

function read(storage: NoticeStorage | null, key: string, now: number): Stored {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const kept: Stored = {};
    for (const [k, at] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof at === "number" && Number.isFinite(at) && now - at < DISMISSED_MAX_AGE_MS && now - at > -60_000) kept[k] = at;
    }
    return kept;
  } catch {
    return {};
  }
}

/** The notices this browser has already dismissed (those still within a notice's life). */
export function loadDismissed(storage: NoticeStorage | null, businessId: string | null, station: string, now = Date.now()): Set<string> {
  return new Set(Object.keys(read(storage, keyOf(businessId, station), now)));
}

/** Remember that these notices were dismissed, keeping what was dismissed before (until it is too old to matter). */
export function saveDismissed(
  storage: NoticeStorage | null,
  businessId: string | null,
  station: string,
  noticeKeys: Iterable<string>,
  now = Date.now(),
): void {
  try {
    if (!storage) return;
    const key = keyOf(businessId, station);
    const all = read(storage, key, now);
    for (const k of noticeKeys) all[k] = now;
    // never more than a screenful of tables: keep the newest
    const newest = Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, MAX_KEYS);
    storage.setItem(key, JSON.stringify(Object.fromEntries(newest)));
  } catch {}
}

/** Where the notices are kept, or null when the browser refuses storage. */
export function browserNoticeStorage(): NoticeStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
