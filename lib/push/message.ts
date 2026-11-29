// What a notification says. Made when it is sent, from the outbox row's kind, station and ids, never from anything a
// guest typed: no dish and no name, because a locked screen is public (plan 14.8). A request names its table, which
// the owner needs to act on it (plan "staff notifications", 5.3); a new order for a station does not. The words are
// the screens' words (plan 9.5 rule 7): a request reads like its card on the Requests tab.
import type { OutboxRow } from "@/lib/jobs/outbox";

export type PushMessage = {
  title: string;
  body: string;
  /** Same tag, same notification: a repeat of an announcement replaces the first instead of stacking. */
  tag: string;
  /** Where a tap goes. */
  url: string;
  /** Needs someone to answer: stays on screen until tapped or closed, instead of fading after a few seconds. */
  urgent?: boolean;
};

/** What the sender looked up for the row, when it is sent. */
export type MessageContext = { tableNumber?: string | null };

const SCREEN = "/owner-dashboard/order";
/** A request opens the Requests tab (the Orders page reads ?view=requests; public/staff/sw.js allows only this query). */
const REQUESTS = "/owner-dashboard/order?view=requests";
const stationWord = (station: OutboxRow["station"]) => (station === "bar" ? "the bar" : "the kitchen");

// The Requests tab's card tags (components/requests/TableRequests.tsx).
const REQUEST_TAGS: Record<string, string> = {
  first_order: "First order",
  large_order: "Large order",
  resume: "Continue the tab",
};

/** The notification for an outbox row, or null for a kind that is not pushed (the screens still hear it). */
export function messageFor(
  row: Pick<OutboxRow, "kind" | "station" | "dedupe_key"> & { payload?: OutboxRow["payload"] },
  context: MessageContext = {},
): PushMessage | null {
  switch (row.kind) {
    case "new_lines":
      return { title: "New order", body: `A new order for ${stationWord(row.station)}.`, tag: row.dedupe_key, url: SCREEN };
    case "waiter_call": {
      const table = context.tableNumber ? `Table ${context.tableNumber}` : "A table";
      return { title: `${table}: Calling a waiter`, body: "Someone at the table needs you.", tag: row.dedupe_key, url: SCREEN, urgent: true };
    }
    case "request": {
      const tag = REQUEST_TAGS[String(row.payload?.request_kind)];
      if (!tag) return null;
      const table = context.tableNumber ? `Table ${context.tableNumber}` : "A table";
      return { title: `${table}: ${tag}`, body: "Waiting for your answer.", tag: row.dedupe_key, url: REQUESTS, urgent: true };
    }
    default:
      return null;
  }
}

export const TEST_MESSAGE: PushMessage = {
  title: "Notifications are on",
  body: "This is a test. New orders will arrive like this when the screen is closed.",
  tag: "push-test",
  url: SCREEN,
};
