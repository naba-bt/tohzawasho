"use client";

import toast from "react-hot-toast";
import { serveTable, undoServe } from "@/lib/actions/station/actions";
import { attempt } from "@/lib/client/stale-build";
import { UNDO_MS } from "@/lib/utils/undo-window";
import { cn } from "@/lib/utils";

/**
 * "Serve all ready": every ready dish of one table, both stations, in one tap, with an Undo. Shared by the table's
 * own panel and the Ready to serve list, so both behave the same. Returns true when the server served them.
 */
export async function serveReadyDishes(orderId: string): Promise<boolean> {
  const called = await attempt(() => serveTable({ order_id: orderId }));
  // An old build is told by the update banner; otherwise the server could not be reached and nothing was confirmed.
  if (!called.ok) {
    if (!called.stale) toast.error("We could not confirm that. Look at the table before you tap again.");
    return false;
  }
  const result = called.value;
  if (!result.success) {
    toast.error(result.error);
    return false;
  }
  toast.custom(
    (t) => (
      <div
        className={cn(
          "flex items-center gap-3 rounded-full bg-gray-900 py-2 pl-4 pr-2 text-sm text-white shadow-lg",
          t.visible ? "animate-in fade-in" : "opacity-0",
        )}
      >
        <span>{result.movedLineIds.length === 1 ? "1 dish served" : `${result.movedLineIds.length} dishes served`}</span>
        <button
          onClick={async () => {
            toast.dismiss(t.id);
            const undone = await undoServe({ order_id: orderId, line_ids: result.movedLineIds, at: result.at });
            if (!undone.success) toast.error(undone.error);
          }}
          className="rounded-full bg-white px-4 py-1 font-semibold text-gray-900"
        >
          Undo
        </button>
      </div>
    ),
    { duration: UNDO_MS },
  );
  return true;
}
