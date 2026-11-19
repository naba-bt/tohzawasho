// components/customer-menu/tableSessionApi.ts
// The customer's side of the table-session endpoints (plan 14.5): one way to call them, the words
// the screens use for each refusal, and how the shared list is grouped by person. No React in here.

export type ApiResult = { ok: boolean; status: number; reason?: string } & Record<string, unknown>;

export async function callApi(path: string, method: "GET" | "POST" | "PATCH" | "DELETE", body?: unknown): Promise<ApiResult> {
  try {
    const response = await fetch(path, {
      method,
      cache: "no-store",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const ok = response.ok && json.ok !== false;
    return { ...json, ok, status: response.status, reason: ok ? undefined : String(json.reason ?? "unavailable") };
  } catch {
    // Offline or the server could not be reached: nothing was decided.
    return { ok: false, status: 0, reason: "unavailable" };
  }
}

// Plain words for every refusal a customer can meet (plan 8.3). Anything not listed gets the last line.
const WORDS: Record<string, string> = {
  bad_name: "Please type a name, up to 20 characters.",
  blocked: "We could not add you to this table. Please ask the owner.",
  too_fast: "That was a little fast. Please wait a moment and try again.",
  too_many_drafts: "That was a little fast. Please wait a moment and try again.",
  too_many_requests: "That was a little fast. Please wait a moment and try again.",
  table_busy: "That was a little fast. Please wait a moment and try again.",
  already_here: "You are already at a table. Please close the other table first.",
  already_waiting: "You already asked to join. Please wait for an answer.",
  wrong_table: "That is a different table from the one you had. Tap Add again to start here.",
  not_a_member: "This order was closed. Tap Add to start again.",
  expired: "This order timed out. Tap Add to start again.",
  session_closed: "This order was closed. Tap Add to start again.",
  list_locked: "The owner is confirming your table. The list opens again after they answer.",
  bad_quantity: "Please pick between 1 and 20.",
  note_too_long: "That note is too long.",
  dish_unavailable: "That dish is not available right now.",
  list_full: "The list is full. Please remove a dish first.",
  not_allowed: "Only the person who added a dish can change it.",
  not_found: "That is already gone from the list.",
  not_available: "Ordering from the phone is turned off right now. Please ask your server.",
  already_answered: "That was already answered.",
  busy: "The table is busy. Please try again.",
  unavailable: "We could not reach the server. Please try again.",
};

export const explain = (reason: string | undefined): string =>
  (reason && WORDS[reason]) || "Something went wrong. Please try again.";

/** The browser's table cookie covers the whole restaurant, not one QR code: a guest admitted at T1 who
 *  scans T2 still has a T1 session. The shared list is only used on the menu of its own table. */
export function isAtTable<V extends { state: string }>(view: V | null | undefined, tableId: string): boolean {
  const member = view as { state: string; tableId?: string } | null | undefined;
  return member?.state === "member" && member.tableId === tableId;
}

/** The resume offer of the cookie's old table, only on that table's own menu (the cookie covers the whole
 *  restaurant). On any other table the offer is ignored and the guest goes through the normal start. */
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

export type Person = { guestNumber: number; nickname: string | null };

/** "You (Karma)" for the reader, the nickname for a friend, "Guest 3" when there is none. */
export function personName(person: Person, youGuestNumber: number): string {
  const name = person.nickname?.trim();
  if (person.guestNumber === youGuestNumber) return name ? `You (${name})` : "You";
  return name || `Guest ${person.guestNumber}`;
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
