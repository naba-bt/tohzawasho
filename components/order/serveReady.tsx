"use client";

import toast from "react-hot-toast";
import { serveTable, undoServe } from "@/lib/actions/station/actions";
import { attempt } from "@/lib/client/stale-build";
import { UNDO_MS } from "@/lib/utils/undo-window";
import { cn } from "@/lib/utils";

/** A ready line as the screen showed it when Serve was tapped. */
export type ShownLine = { line_id: string; quantity: number };

const dishes = (n: number) => (n === 1 ? "1 dish" : `${n} dishes`);

// The button counted portions (2 × Momo is 2), so the message counts them the same way. The server serves every dish
// that is ready when the tap arrives, including any that became ready after the screen last updated: those are named
// apart, so the number the waiter tapped still matches. The server sends only their line ids, so they are counted as
// lines. A caller that does not say what it showed gets the plain count of lines.
function servedMessage(movedLineIds: string[], shown?: ShownLine[]): string {
  if (!shown) return `${dishes(movedLineIds.length)} served`;
  const quantity = new Map(shown.map((line) => [line.line_id, line.quantity]));
  let portions = 0;
  let unseen = 0;
  for (const id of movedLineIds) {
    const q = quantity.get(id);
    if (q === undefined) unseen += 1;
    else portions += q;
  }
  if (unseen === 0) return `${dishes(portions)} served`;
  if (portions === 0) return `Served ${dishes(unseen)} that had just become ready`;
  return `${dishes(portions)} served, and ${unseen} more that had just become ready`;
}

/**
 * "Serve all ready": every ready dish of one table, both stations, in one tap, with an Undo. Shared by the table's
 * own panel and the Ready to serve list, so both behave the same. `shown` is the ready lines the screen showed, so the
 * message counts what the waiter saw. Returns the ids of the lines the server served, or null when it served none.
 */
export async function serveReadyDishes(orderId: string, shown?: ShownLine[]): Promise<string[] | null> {
  const called = await attempt(() => serveTable({ order_id: orderId }));
  // An old build is told by the update banner; otherwise the server could not be reached and nothing was confirmed.
  if (!called.ok) {
    if (!called.stale) toast.error("We could not confirm that. Look at the table before you tap again.");
    return null;
  }
  const result = called.value;
  if (!result.success) {
    toast.error(result.error);
    return null;
  }
  toast.custom(
    (t) => (
      <div
        className={cn(
          "flex items-center gap-3 rounded-full bg-gray-900 py-2 pl-4 pr-2 text-sm text-white shadow-lg",
          t.visible ? "animate-in fade-in" : "opacity-0",
        )}
      >
        <span>{servedMessage(result.movedLineIds, shown)}</span>
        <button
          type="button"
          onClick={async () => {
            toast.dismiss(t.id);
            // Like the serve itself: a dropped network or a deploy must not throw out of the click and lose the screen.
            const undone = await attempt(() =>
              undoServe({ order_id: orderId, line_ids: result.movedLineIds, at: result.at }),
            );
            if (!undone.ok) {
              if (!undone.stale) toast.error("We could not confirm the Undo. Look at the table before you tap again.");
              return;
            }
            if (!undone.value.success) toast.error(undone.value.error);
          }}
          className="min-h-9 rounded-full bg-white px-4 py-1 font-semibold text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Undo
        </button>
      </div>
    ),
    // At the bottom, as an undo bar: the top right holds the page's buttons and the alerts bell.
    { duration: UNDO_MS, position: "bottom-center" },
  );
  return result.movedLineIds;
}
