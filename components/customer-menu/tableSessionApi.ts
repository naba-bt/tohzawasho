// components/customer-menu/tableSessionApi.ts
// The customer's side of the table-session endpoints (plan 14.5): one way to call them, the words
// the screens use for each refusal, and how the shared list is grouped by person. No React in here.

import { NAME_NOTICE_HEADER, NAME_NOTICE_VERSION } from "@/lib/sessions/name-notice";

export type ApiResult = { ok: boolean; status: number; reason?: string } & Record<string, unknown>;

/** How long a request may wait for its answer. A request with no answer would hold the guest's later changes behind it. */
export const REQUEST_TIMEOUT_MS = 20_000;

export async function callApi(
  path: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  body?: unknown,
  tableId?: string,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
  /** More headers for this one request (the tab's recorded visit on a read of the table, plan next-party 3.8). */
  extraHeaders?: Record<string, string>,
): Promise<ApiResult> {
  // The answer is waited for only so long (audit F12): a connection that stays open and never answers must not
  // freeze the screen. The caller is told "timeout", which, like a dropped connection, means nothing was decided:
  // the request may still have reached the server, and the calls that matter (add, send) are repeated with the same
  // key, so a repeat cannot do it twice. The wait is raced against the clock, so it ends even if the browser's abort
  // does not reach a body that is still arriving.
  const controller = new AbortController();
  const timedOut: ApiResult = { ok: false, status: 0, reason: "timeout" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clock = new Promise<ApiResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(timedOut);
    }, timeoutMs);
  });
  const request = async (): Promise<ApiResult> => {
    try {
      const response = await fetch(path, {
        method,
        cache: "no-store",
        signal: controller.signal,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(tableId ? { "X-Table-Id": tableId } : {}),
          // the words this page's name screen shows: a name is only shown to the owner if the guest was told (3.7)
          [NAME_NOTICE_HEADER]: String(NAME_NOTICE_VERSION),
          ...(extraHeaders ?? {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const ok = response.ok && json.ok !== false;
      return { ...json, ok, status: response.status, reason: ok ? undefined : String(json.reason ?? "unavailable") };
    } catch {
      // Offline or the server could not be reached: nothing was decided. (An abort by the clock is answered by the clock.)
      return { ok: false, status: 0, reason: "unavailable" };
    }
  };
  try {
    return await Promise.race([request(), clock]);
  } finally {
    clearTimeout(timer);
  }
}

// Plain words for every refusal a customer can meet (plan 8.3). Anything not listed gets the last line.
const WORDS: Record<string, string> = {
  bad_name: "Please type a name, up to 20 characters.",
  blocked: "We could not add you to this table. Please ask the owner.",
  too_fast: "That was a little fast. Please wait a moment and try again.",
  too_many_drafts: "That was a little fast. Please wait a moment and try again.",
  // a table-wide limit (asks not let in, waiting asks or orders): waiting a moment does not help, a few minutes does
  too_many_requests: "This table has had a lot of requests just now. Please wait a few minutes and try again.",
  table_busy: "That was a little fast. Please wait a moment and try again.",
  already_member: "You are already at this table.",
  already_waiting: "You already asked to join. Please wait for an answer.",
  wrong_table: "That is a different table from the one you had. Tap Add again to start here.",
  not_a_member: "This order was closed. Tap Add to start again.",
  expired: "This order timed out. Tap Add to start again.",
  session_closed: "This order was closed. Tap Add to start again.",
  visit_ended: "Your visit at this table has ended.",
  list_locked: "The owner is confirming your table. Please wait for their answer.",
  settling: "Your order is closed. Please ask the staff if you'd like anything else. They add it to your bill.",
  bad_quantity: "Please pick between 1 and 20.",
  note_too_long: "That note is too long.",
  dish_unavailable: "That dish is not available right now.",
  takeaway_off: "Taking food away is not available right now. Please ask your server.",
  list_full: "The list is full. Please remove a dish first.",
  not_allowed: "Only the person who added a dish can change it.",
  not_found: "That is already gone from the list.",
  not_available: "Ordering from the phone is not available right now. Please ask your server.",
  already_answered: "That was already answered.",
  busy: "The table is busy. Please try again.",
  unavailable: "We could not reach the server. Please try again.",
  timeout: "That is taking too long. Please check your connection and try again.",
};

export const explain = (reason: string | undefined): string =>
  (reason && WORDS[reason]) || "Something went wrong. Please try again.";

// Sending and taking back have their own meanings for a few of the same reasons ("already_waiting" is about
// joining above, and about the first order here), so they get their own words, then fall back to the above.
const SEND_WORDS: Record<string, string> = {
  nothing_to_send: "There is nothing to send yet. Please add a dish.",
  too_many_rows: "That is a lot of dishes to send at once. Please remove a few.",
  already_waiting: "Your order is already waiting for staff to confirm.",
  table_open: "This table is already open. Please check the list and send again.",
  not_open: "The owner has not opened this table yet. Please wait for them to confirm.",
  not_captain: "Only the person who started this order can send it.",
  list_changed: "The list changed while you were looking. Please check it and send again.",
  price_changed: "A price changed while you were looking. Please check your list and send again.",
  already_sent: "Those dishes were already sent.",
  bad_lines: "Some dishes are not available any more. Please remove them and send again.",
  key_reused: "Something changed with this send. Please check the list and send again.",
  request_withdrawn: "That order was taken back. Please send again.",
  too_many_sends: "You have sent a lot of orders. Please wait a few minutes.",
  request_pending: "A large order is waiting for the owner. Please wait for them to confirm it.",
  duplicate_rows: "Something went wrong with the list. Please try again.",
  order_conflict: "The table was busy. Please try again.",
};

const TAKE_BACK_WORDS: Record<string, string> = {
  undo_over: "It is too late to take this back.",
  too_late: "The kitchen already started on this, so it cannot be taken back.",
  not_undoable: "This order cannot be taken back. Staff will confirm it in a moment.",
  nothing_to_undo: "That order was already answered.",
  not_allowed: "Only the person who added this, or the person who started the order, can take it back.",
  not_found: "That is already gone.",
  order_conflict: "The table was busy. Please try again.",
};

export const sendWords = (reason: string | undefined): string => (reason && SEND_WORDS[reason]) || explain(reason);
export const takeBackWords = (reason: string | undefined): string =>
  (reason && TAKE_BACK_WORDS[reason]) || explain(reason);

/**
 * Why the table's first order did not go ahead, said on every phone at the table until the next Send (plan next-party
 * 3.5). A decline is the restaurant's choice and the guests can simply send again; they are not sent to the counter.
 */
export function firstOrderNotice(last: "declined" | "expired" | null | undefined): string | null {
  if (last === "declined") return "The restaurant didn't accept this order. Check your list and send it again.";
  if (last === "expired") return "We couldn't confirm your table in time. Send your order again.";
  return null;
}

/**
 * Said under the list to a phone that may not press Send (audit F13): who does, and what happens to its dishes.
 * `firstOrder` is the table's first send (the owner then confirms it); after that it is the restaurant's choice.
 */
export function whoSendsWords(captainName: string | null, firstOrder: boolean): string {
  const who = captainName?.trim() || "The person who started this order";
  return firstOrder
    ? `${who} sends the first order. Add your dishes and they will go with it.`
    : `${who} sends the orders at this table. Add your dishes and they will go with the next one.`;
}

/** What each number on the list is the total of (audit F13): the guest's own, what the next send will send, what the table owes. */
export const SCOPE_WORDS = {
  yours: "Your quantity",
  thisRound: "this round",
  tableBill: "Table bill so far",
} as const;

/** "3 items this round": the count of everything on the shared list, which is what Send sends. */
export const itemsThisRound = (count: number): string => `${count === 1 ? "1 item" : `${count} items`} ${SCOPE_WORDS.thisRound}`;

/** What a sent line is called on the screen (plan 8.1). */
export const STATUS_WORDS = {
  waiting: "Waiting for staff",
  sent: "Sent",
  preparing: "Preparing",
  ready: "Ready",
  served: "Served",
} as const;

/** Defense in depth: only display membership for the table whose menu is on screen. */
export function isAtTable<V extends { state: string }>(view: V | null | undefined, tableId: string): boolean {
  const member = view as { state: string; tableId?: string } | null | undefined;
  return member?.state === "member" && member.tableId === tableId;
}

/** A resume offer belongs only on its own table's menu. */
export function resumeHere<R extends { state: string; tableId?: string }>(
  resume: R | null | undefined,
  tableId: string,
): R | null {
  return resume && resume.state !== "none" && resume.tableId === tableId ? resume : null;
}

/** The line a + or - on the menu steps: the guest's plain one (no note) if there is one, else the newest. */
export function lineToStep<T extends { note: string | null }>(own: T[]): T | undefined {
  return own.find((l) => l.note === null) ?? own.at(-1);
}

/** left: that phone is no longer at the table (it was removed); its dishes stay its own. */
export type Person = { guestNumber: number; nickname: string | null; left?: boolean };

/** "You (Karma)" for the reader, the nickname for a friend, "Guest 3" when there is none, and "Sonam (left the table)"
 * for someone who is no longer at the table, so their dishes are still theirs, not an anonymous guest's. */
export function personName(person: Person, youGuestNumber: number): string {
  const name = person.nickname?.trim();
  if (person.guestNumber === youGuestNumber) return name ? `You (${name})` : "You";
  const who = name || `Guest ${person.guestNumber}`;
  return person.left ? `${who} (left the table)` : who;
}

/** The first word of the name, for sentences like "Remove Pema's Coke?". */
export function shortName(person: Person): string {
  return person.nickname?.trim() || `Guest ${person.guestNumber}`;
}

/** The list grouped by person: the reader first, then the others in the order they joined. */
export function groupByPerson<T extends { addedBy?: Person | null }>(
  lines: T[],
  youGuestNumber: number,
): Array<{ person: Person | null; lines: T[] }> {
  const groups = new Map<number, { person: Person | null; lines: T[] }>();
  for (const line of lines) {
    const key = line.addedBy?.guestNumber ?? 0;
    const group = groups.get(key) ?? { person: line.addedBy ?? null, lines: [] };
    group.lines.push(line);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === youGuestNumber ? -1 : b === youGuestNumber ? 1 : a - b))
    .map(([, group]) => group);
}
