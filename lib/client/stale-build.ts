// A staff page that was open when a new version was deployed (audit F01, issue #98).
//
// Next gives every Server Action a new id with every build, so after a deploy an open page calls ids the new
// server has never heard of: the server answers 409 and the call throws an UnrecognizedActionError in the
// browser. Left alone, a kitchen screen then freezes on its last data without a word, and an unsent order is
// lost when Next swaps the whole page for its generic "This page couldn't load".
//
// This file is the one place that recognises that error and remembers that the page is out of date, so the
// screens can say so ("An update is ready") instead of failing silently. No React in here, so it is tested
// in node; components/staff/UpdateNotice.tsx shows it.

export const UPDATE_READY_TITLE = "An update is ready";
export const UPDATE_READY_BODY = "This screen is out of date and some buttons will not work until you reload it. Anything you were typing is kept.";
/** For a screen that polls: the server could not be reached, so what is shown may be old. */
export const CANT_REFRESH = "Can't reach the server. What you see may be out of date. Trying again…";

/** The error Next throws when the server does not recognise an action id (a page from an older or newer build). */
export function isStaleActionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === "UnrecognizedActionError") return true;
  // Minified or wrapped copies keep the text.
  return typeof message === "string" && /Server Action\b.*\bwas not found on the server/i.test(message);
}

let stale = false;
const listeners = new Set<() => void>();

export const isStaleBuild = (): boolean => stale;

export function subscribeStaleBuild(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** This page is from an older build. Stays true until the page is reloaded. */
export function markStaleBuild(): void {
  if (stale) return;
  stale = true;
  for (const listener of [...listeners]) listener();
}

/** If `error` is the old-build error, remember it and say so; the caller then stops (the banner explains). */
export function noteIfStale(error: unknown): boolean {
  if (!isStaleActionError(error)) return false;
  markStaleBuild();
  return true;
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; stale: boolean; error: unknown };

/** How long a tap's Server Action is waited for (audit F14/#128). */
export const ACTION_WAIT_MS = 20_000;

/**
 * Runs a Server Action call and turns a thrown error into a result, so a screen never loses its state to it:
 * `stale` means this page is from an older build (already remembered), anything else is a failure to reach the server.
 *
 * `withinMs`: stop waiting after that long and answer "not reached" (a Server Action cannot be aborted, so the call may
 * still finish later; the caller says so and looks again). Without it the call is waited for as long as it takes.
 */
export async function attempt<T>(call: () => Promise<T>, withinMs?: number): Promise<Attempt<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const running = call();
    const value = withinMs === undefined
      ? await running
      : await Promise.race([
          running,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("The server took too long to answer.")), withinMs);
          }),
        ]);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, stale: noteIfStale(error), error };
  } finally {
    clearTimeout(timer);
  }
}

/** Tests only. */
export function resetStaleBuildForTests(): void {
  stale = false;
  listeners.clear();
}
