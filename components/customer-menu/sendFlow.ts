// components/customer-menu/sendFlow.ts
// What pressing Send does, apart from React so it can be tested against a pretend server (audit F05 and F05b).
//
// 1. The guest sends what they REVIEWED, not whatever the table's list holds a moment later. The list the guest
//    saw (with their own changes) is compared with the server's list: if another guest added, removed or changed
//    a dish in between, nothing is sent; the difference is said and the guest looks again. The server still
//    checks every row's version when the send arrives, for a change that comes between the check and the send.
// 2. A dish that cannot be ordered any more is never dropped silently: the guest is asked first, with counts,
//    whether to send the others.
// 3. A send is remembered (its key) from before it is made until its answer is known. If the answer never
//    comes back (a dropped connection, a gateway timeout), the next press, or opening the page, first asks the
//    server what became of that key, says so, and only then lets a new send go. A key is never made up again
//    for rows the server may already have, so a lost answer cannot become a second round.

import { sendWords, type ApiResult } from "./tableSessionApi";

export type Api = (path: string, method: "GET" | "POST", body?: unknown) => Promise<ApiResult>;

/** Where the key of an unanswered send is kept (the browser tab's session storage; a fake in tests). */
export type SendStorage = { read: () => string | null; write: (value: string) => void; clear: () => void };

/** A row as the guest saw it on screen. `unitPrice`: the price shown for one portion (audit F06). */
export type ReviewedRow = { id: string; quantity: number; note: string | null; unitPrice?: number };

/** The tax and service rates (in percent) the guest was shown. */
export type Quote = { gst: number; service: number };

type ServerRow = { id: string; version: number; quantity: number; note: string | null; available: boolean; unitPrice?: number };

const cents = (value: number) => Math.round(value * 100);

/** The browser tab's session storage for one table: it survives a reload, and falls back to memory where storage is refused. */
export function browserSendStorage(tableId: string): SendStorage {
  const name = `tzs_unsettled_send_${tableId}`;
  let memory: string | null = null;
  const store = (): Storage | null => {
    try {
      return typeof window === "undefined" ? null : window.sessionStorage;
    } catch {
      return null;
    }
  };
  return {
    read: () => {
      try {
        return store()?.getItem(name) ?? memory;
      } catch {
        return memory;
      }
    },
    write: (value) => {
      memory = value;
      try {
        store()?.setItem(name, value);
      } catch {}
    },
    clear: () => {
      memory = null;
      try {
        store()?.removeItem(name);
      } catch {}
    },
  };
}

/** `repriced` and `ratesChanged` are set only when they happen (audit F06: the guest agrees to the price, not just the dishes). */
export type Difference = { added: number; removed: number; changed: number; repriced?: number; ratesChanged?: boolean };

export type SendOutcome =
  /** The send is on the table (or waiting for the owner). `recovered`: it was an earlier send whose answer was lost. */
  | { kind: "sent"; recovered: boolean; replayed: boolean; waiting: boolean; undoSeconds: number | null; leftOut: number; note: string | null }
  /** Some dishes cannot be ordered: ask before sending the rest. */
  | { kind: "choose"; sendable: number; unavailable: number }
  /** The list is not what the guest reviewed. Nothing was sent. */
  | ({ kind: "changed"; message: string } & Difference)
  /** Nothing was sent, and why. `unsure`: the answer is not known, so the next press asks the server first. */
  | { kind: "error"; message: string; unsure: boolean }
  /** An earlier unanswered send turned out not to have reached the server, or was taken back. Nothing is pending now. */
  | { kind: "settled"; message: string | null };

export const UNSURE_WORDS =
  "We could not confirm that your order was sent. Tap the button again and we will check first, so nothing is sent twice.";

// A dropped connection, or a server or gateway that failed on the way: the send may or may not have happened.
const unknownAnswer = (r: ApiResult) => r.status === 0 || r.status >= 500;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "The list changed while you were looking (1 dish added, 2 changed)." in words a guest can act on. */
export function changedWords(d: Difference): string {
  const parts = [
    d.added > 0 ? `${plural(d.added, "dish", "dishes")} added` : "",
    d.removed > 0 ? `${d.removed} removed` : "",
    d.changed > 0 ? `${d.changed} changed` : "",
    d.repriced ? `${plural(d.repriced, "price", "prices")} changed` : "",
    d.ratesChanged ? "the tax or service charge changed" : "",
  ].filter(Boolean);
  return `The list changed while you were looking${parts.length ? ` (${parts.join(", ")})` : ""}. Please check it and send again.`;
}

/** What differs between the list the guest reviewed and the server's list now; null when it is the same. */
export function differenceOf(
  reviewed: ReviewedRow[],
  server: Array<{ id: string; quantity: number; note: string | null; unitPrice?: number }>,
  rates?: { reviewed?: Quote; now?: Quote },
): Difference | null {
  const seen = new Map(reviewed.map((r) => [r.id, r]));
  const now = new Map(server.map((r) => [r.id, r]));
  let added = 0;
  let removed = 0;
  let changed = 0;
  let repriced = 0;
  for (const row of server) {
    const was = seen.get(row.id);
    if (!was) added++;
    else {
      if (was.quantity !== row.quantity || (was.note ?? null) !== (row.note ?? null)) changed++;
      // Every price is compared, not just the total: one change can offset another.
      if (typeof was.unitPrice === "number" && typeof row.unitPrice === "number" && cents(was.unitPrice) !== cents(row.unitPrice)) repriced++;
    }
  }
  for (const row of reviewed) if (!now.has(row.id)) removed++;
  const was = rates?.reviewed;
  const nowRates = rates?.now;
  const ratesChanged = !!was && !!nowRates && (cents(was.gst) !== cents(nowRates.gst) || cents(was.service) !== cents(nowRates.service));
  if (added + removed + changed + repriced === 0 && !ratesChanged) return null;
  return { added, removed, changed, ...(repriced > 0 ? { repriced } : {}), ...(ratesChanged ? { ratesChanged: true } : {}) };
}

const newKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

// After this many failed checks of an unanswered send, the guest is let through. The server already refuses to take the
// same rows twice (a row is taken by one send), so going on cannot make a second round of the same dishes; waiting
// for a check that keeps failing would only block every send from this tab.
export const MAX_FAILED_CHECKS = 3;

export const GAVE_UP_WORDS =
  "We could not check your earlier send, so we are going on without it. If it went through it shows under Sent, and the same dishes are not sent twice.";

// What is stored: the key, and after a failed check "~" and how many have failed ("key~2").
function readSaved(storage: SendStorage): { key: string; failed: number } | null {
  try {
    const value = storage.read();
    if (!value) return null;
    const [key, count] = value.split("~");
    if (key.length < 8 || key.length > 64) return null;
    const failed = Number(count ?? 0);
    return { key, failed: Number.isInteger(failed) && failed >= 0 ? failed : 0 };
  } catch {
    return null;
  }
}

/** True while a send was started and its answer is not known. */
export const hasUnsettledSend = (storage: SendStorage): boolean => readSaved(storage) !== null;

type StatusAnswer = { state: "placed" | "waiting" | "withdrawn" | "not_received"; undoSeconds: number | null };

const sentOutcome = (over: Partial<Extract<SendOutcome, { kind: "sent" }>>): SendOutcome => ({
  kind: "sent",
  recovered: false,
  replayed: false,
  waiting: false,
  undoSeconds: null,
  leftOut: 0,
  note: null,
  ...over,
});

/**
 * Settles an earlier send whose answer was never seen, by asking the server what became of its key (it only
 * reads). Returns null when nothing is pending. `sent`: it went through, say so. `settled`: it did not (never
 * arrived, or was taken back), and a new send may go. `error` (unsure): the server could not be asked; try later.
 */
export async function settleEarlierSend(api: Api, storage: SendStorage): Promise<SendOutcome | null> {
  const saved = readSaved(storage);
  if (!saved) {
    try {
      storage.clear();
    } catch {}
    return null;
  }
  const { key } = saved;
  const answer = await api(`/api/table-session/send?clientRequestId=${encodeURIComponent(key)}`, "GET");
  if (!answer.ok) {
    if (unknownAnswer(answer)) {
      const failed = saved.failed + 1;
      if (failed >= MAX_FAILED_CHECKS) {
        // The check keeps failing: stop waiting for it (see MAX_FAILED_CHECKS).
        storage.clear();
        return { kind: "settled", message: GAVE_UP_WORDS };
      }
      storage.write(`${key}~${failed}`);
      return { kind: "error", message: UNSURE_WORDS, unsure: true };
    }
    // The browser is no longer at the table (or the key is not one the server accepts): nothing to settle.
    storage.clear();
    return { kind: "settled", message: null };
  }
  const status = answer as unknown as StatusAnswer;
  storage.clear();
  if (status.state === "placed") return sentOutcome({ recovered: true, replayed: true, undoSeconds: status.undoSeconds });
  if (status.state === "waiting") return sentOutcome({ recovered: true, replayed: true, waiting: true });
  if (status.state === "withdrawn") return { kind: "settled", message: "Your earlier order was taken back. Its dishes are on the list again." };
  return { kind: "settled", message: "Your earlier send did not reach us. Your dishes are still on the list." };
}

/**
 * Press Send. `reviewed` is the list as the guest saw it (their own changes included, ids already the server's).
 * `skipUnavailable` is the guest's answer to "send the others?".
 */
export async function runSend(input: {
  api: Api;
  storage: SendStorage;
  reviewed: ReviewedRow[];
  /** The tax and service rates the screen showed. Sent with the list, so a change is refused. */
  rates?: Quote;
  skipUnavailable: boolean;
  makeKey?: () => string;
}): Promise<SendOutcome> {
  const { api, storage } = input;

  // An earlier send comes first: its result is told before anything new goes.
  const earlier = await settleEarlierSend(api, storage);
  if (earlier && earlier.kind !== "settled") return earlier;
  // A settled one (never arrived, taken back, or a check that kept failing) lets this press go on. What it said is told
  // with the result of this press, whatever that is: after "we could not check your earlier send", a bare "nothing to
  // send" would be the very message that misled guests before.
  const note = earlier?.kind === "settled" ? earlier.message : null;
  const outcome = await sendNow(input);
  if (!note) return outcome;
  return outcome.kind === "error" || outcome.kind === "changed" ? { ...outcome, message: `${note} ${outcome.message}` } : outcome.kind === "sent" ? { ...outcome, note } : outcome;
}

// The press itself, once any earlier send is settled.
async function sendNow(input: { api: Api; storage: SendStorage; reviewed: ReviewedRow[]; rates?: Quote; skipUnavailable: boolean; makeKey?: () => string }): Promise<SendOutcome> {
  const { api, storage } = input;
  const got = await api("/api/table-session", "GET");
  if (!got.ok) return { kind: "error", message: sendWords(got.reason), unsure: false };
  const basketNow = got.basket as { rows?: ServerRow[]; rates?: Quote } | undefined;
  const server = (basketNow?.rows ?? []) as ServerRow[];

  const difference = differenceOf(input.reviewed, server, { reviewed: input.rates, now: basketNow?.rates });
  if (difference) return { kind: "changed", ...difference, message: changedWords(difference) };

  const available = server.filter((r) => r.available);
  const unavailable = server.length - available.length;
  if (available.length === 0) {
    return {
      kind: "error",
      message: unavailable > 0 ? "None of these dishes can be ordered right now. Please remove them." : sendWords("nothing_to_send"),
      unsure: false,
    };
  }
  if (unavailable > 0 && !input.skipUnavailable) return { kind: "choose", sendable: available.length, unavailable };

  // The key is kept before the request goes, so a send whose answer is lost can be asked about.
  const key = (input.makeKey ?? newKey)();
  storage.write(key);
  // The prices and rates the guest was shown go with the list: the server refuses the send if any of them is different by then.
  const shown = new Map(input.reviewed.map((r) => [r.id, r.unitPrice]));
  const rows = available.map((r) => {
    const unitPrice = shown.get(r.id);
    return typeof unitPrice === "number" ? { id: r.id, version: r.version, unitPrice } : { id: r.id, version: r.version };
  });
  const result = await api("/api/table-session/send", "POST", { rows, clientRequestId: key, ...(input.rates ? { rates: input.rates } : {}) });
  if (result.ok) {
    storage.clear();
    return sentOutcome({
      replayed: result.replayed === true,
      // (the HTTP status replaces the body's own "status" field in ApiResult, so a held send is told by having no undo time)
      waiting: typeof result.undoSeconds !== "number",
      undoSeconds: typeof result.undoSeconds === "number" ? result.undoSeconds : null,
      leftOut: unavailable,
    });
  }
  // Unknown: the key stays, and the next press asks what became of it first.
  if (unknownAnswer(result)) return { kind: "error", message: UNSURE_WORDS, unsure: true };
  // A clear refusal: nothing was sent under this key.
  storage.clear();
  return { kind: "error", message: sendWords(result.reason), unsure: false };
}
