// A staff screen's refresh, over plain fetch instead of a Server Action (audit F14/#128).
//
// Next sends the Server Actions of one page one at a time: while one has not answered, every later action of that page
// waits behind it, and an action cannot be given a time limit. A refresh that hangs on a weak connection then freezes
// the Start, Ready and Undo taps with no word. A plain fetch is not queued and can be given up on, so the polls use this
// and only the taps stay Server Actions. It also has no action id, so a page that is out of date after a deploy keeps
// refreshing (the update banner says it needs a reload for the taps).
//
// The routes behind it (app/api/staff/*) run the same server functions the screens called before, so the answer, and the
// check of who is asking, are the same.

/** How long a refresh may wait for its answer. The screens refresh every 10 to 30 seconds. */
export const STAFF_READ_TIMEOUT_MS = 15_000;

/** `refusal`: what the server said with it, when it answered but refused (signed out, or not in the plan any more). */
export type StaffRead<T> = { ok: true; value: T } | { ok: false; reason: "timeout" | "unavailable"; refusal?: Partial<T> };

export async function readStaff<T>(path: string, timeoutMs: number = STAFF_READ_TIMEOUT_MS): Promise<StaffRead<T>> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced against the clock, so the wait ends even if the browser's abort does not reach a body that is still arriving.
  const clock = new Promise<StaffRead<T>>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ ok: false, reason: "timeout" });
    }, timeoutMs);
  });
  const request = async (): Promise<StaffRead<T>> => {
    try {
      const response = await fetch(path, { cache: "no-store", signal: controller.signal });
      if (response.status === 403) return { ok: false, reason: "unavailable", refusal: (await response.json()) as Partial<T> };
      if (!response.ok) return { ok: false, reason: "unavailable" };
      return { ok: true, value: (await response.json()) as T };
    } catch {
      // Offline, an abort by the clock (answered by the clock), or an answer that is not JSON.
      return { ok: false, reason: "unavailable" };
    }
  };
  try {
    return await Promise.race([request(), clock]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Which refresh answers may change the screen. The refreshes are not queued, so an older answer can arrive after a newer
 * one and must not bring old data back. But a refresh that never answered must still be able to say so: a newer refresh
 * that is also stuck must not hide it (each poll is started before the last one gives up). So an answer, or a failure,
 * is dropped only when a NEWER request's answer has already been shown.
 */
export function answerOrder() {
  let issued = 0;
  let shown = 0;
  return {
    /** Call when a refresh starts. */
    issue: (): number => ++issued,
    /** Call when it ends. `showing`: it has data to show (a failure only says it could not be reached). Returns whether to act on it. */
    settle: (mine: number, showing: boolean): boolean => {
      if (mine < shown) return false;
      if (showing) shown = mine;
      return true;
    },
  };
}

/**
 * What a refresh that failed means for a page that is already showing data. Only a page that has NEVER loaded may be
 * replaced by an error: once data is on screen, a refresh that times out or fails is a warning beside it, because
 * replacing the page would throw away what the staff are in the middle of (a payment's details, an order being edited,
 * which live in the components below it) for a read that only failed.
 */
export type RefreshState = { loaded: boolean; fatal: string | null; warning: string | null };

export const nextRefreshState = (state: RefreshState, outcome: { ok: true } | { ok: false; message: string }): RefreshState =>
  outcome.ok
    ? { loaded: true, fatal: null, warning: null }
    : state.loaded
      ? { ...state, warning: outcome.message }
      : { ...state, fatal: outcome.message };
