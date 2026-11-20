// What a notification says. Made when it is sent, from the outbox row's kind and station, and nothing else:
// no dish, no name, no table, because a locked screen is public (plan 14.8: ids only). The words are the
// screens' words (plan 9.5 rule 7).
import type { OutboxRow } from "@/lib/jobs/outbox";

export type PushMessage = {
  title: string;
  body: string;
  /** Same tag, same notification: a repeat of an announcement replaces the first instead of stacking. */
  tag: string;
  /** Where a tap goes. */
  url: string;
};

const SCREEN = "/owner-dashboard/order";
const stationWord = (station: OutboxRow["station"]) => (station === "bar" ? "the bar" : "the kitchen");

/** The notification for an outbox row, or null for a kind that is not pushed (the screens still hear it). */
export function messageFor(row: Pick<OutboxRow, "kind" | "station" | "dedupe_key">): PushMessage | null {
  switch (row.kind) {
    case "new_lines":
      return { title: "New order", body: `A new order for ${stationWord(row.station)}.`, tag: row.dedupe_key, url: SCREEN };
    case "batch_ready":
      return { title: "A batch is ready", body: `A batch is ready to start for ${stationWord(row.station)}.`, tag: row.dedupe_key, url: SCREEN };
    case "bill":
      return { title: "Bill asked for", body: "A table would like the bill.", tag: row.dedupe_key, url: SCREEN };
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
