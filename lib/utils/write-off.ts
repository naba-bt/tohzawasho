// The owner's "Cancel order" on Requests (once "Cancel and write off unpaid bill", the old Reset) and "Write off this
// bill" on Orders -> Tables: what they ask for and how they describe the bill.
// Kept apart from the screen and the action so both use the same rules and they can be tested without a browser.

export const WRITE_OFF_NOTE_MIN = 3;
export const WRITE_OFF_NOTE_MAX = 200;

// The reason the owner typed, tidied (trimmed, runs of spaces and line breaks made one space), or null when it is
// missing, too short to say anything, or too long. A write-off with no reason is not allowed.
export function cleanWriteOffNote(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const note = value.replace(/\s+/g, " ").trim();
  return note.length >= WRITE_OFF_NOTE_MIN && note.length <= WRITE_OFF_NOTE_MAX ? note : null;
}

// Dishes on a table's open bill, by where they are (counted in portions, not lines).
export type TabLines = { waiting: number; preparing: number; ready: number; served: number };

export const money = (n: number) => `Nu. ${n.toFixed(2)}`;

// "2 served, 1 being prepared, 1 ready, 3 waiting for the kitchen": only the parts that are not zero, in the order
// the food moves. Empty when nothing is on the bill.
export function foodSummary(lines: TabLines): string {
  const parts: string[] = [];
  if (lines.served > 0) parts.push(`${lines.served} served`);
  if (lines.ready > 0) parts.push(`${lines.ready} ready`);
  if (lines.preparing > 0) parts.push(`${lines.preparing} being prepared`);
  if (lines.waiting > 0) parts.push(`${lines.waiting} not started`);
  return parts.join(", ");
}

// True when food has already been cooked or is being cooked: the write-off throws away real work and, for a
// served dish, food the guests have eaten.
export const foodAlreadyMade = (lines: TabLines) => lines.served + lines.ready + lines.preparing > 0;
