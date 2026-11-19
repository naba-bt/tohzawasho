// Words for the prep list (plan 13), kept apart from the screen so they can be tested without a browser.
import type { PrepBatch, PrepGroup } from "@/lib/orders/batches";

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// "12:10 to 12:15" for a closed batch; "Collecting orders, 3 min left" while it is open.
export function batchTitle(batch: Pick<PrepBatch, "status" | "opened_at" | "closes_at" | "closed_at">, now: number): string {
  if (batch.status === "open") {
    const left = new Date(batch.closes_at).getTime() - now;
    if (left <= 0) return "Collecting orders, about to be sent";
    return `Collecting orders, ${Math.ceil(left / 60_000)} min left`;
  }
  return `${clock(batch.opened_at)} to ${clock(batch.closed_at ?? batch.closes_at)}`;
}

// "T4" for a table numbered 4 or T4; a name ("Garden 3") is shown as it is.
export const tableLabel = (tableNumber: string) =>
  /^t?\d+$/i.test(tableNumber) ? `T${tableNumber.replace(/^t/i, "")}` : tableNumber;

export const dishName = (group: Pick<PrepGroup, "item_name" | "size_name">) =>
  group.size_name === "Regular" ? group.item_name : `${group.item_name} (${group.size_name})`;
