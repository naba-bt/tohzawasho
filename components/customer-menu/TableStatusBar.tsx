// components/customer-menu/TableStatusBar.tsx
// The strip at the top of the menu for what needs this phone's attention at the table: the captain's
// "Pema wants to join. Allow / No", and a guest who is still waiting to be let in (plan 8.1).
"use client";

import { shortName } from "./tableSessionApi";
import type { SharedOrder } from "./useSharedOrder";

const barClass =
  "font-menu fixed inset-x-0 top-0 z-40 border-b border-copper-200 bg-copper-50 px-4 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] text-copper-900";

export function TableStatusBar({ order }: { order: SharedOrder }) {
  const view = order.snapshot?.view;
  // Staff moved this phone's party to another table: say so, and open that table's menu, where the same order,
  // list and bill are waiting.
  if (view?.state === "moved") {
    return (
      <div className={barClass} role="status">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
          <span className="min-w-0 text-sm font-semibold">Your party moved to Table {view.tableNumber}</span>
          <a
            href={`/t/${view.tableToken}`}
            className="h-9 shrink-0 rounded-full bg-copper-700 px-4 text-sm font-bold leading-9 text-white hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
          >
            Open Table {view.tableNumber}
          </a>
        </div>
      </div>
    );
  }
  // Join requests are for the table on screen: another table's are not shown over this menu.
  if (order.access === "member" && view?.state === "member" && view.joinRequests.length > 0) {
    return (
      <div className={barClass} role="status">
        <ul className="mx-auto flex max-w-2xl flex-col gap-2">
          {view.joinRequests.map((request) => (
            <li key={request.requestId} className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate text-sm font-semibold">
                {shortName(request)} wants to join
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void order.respondToJoin(request.requestId, "decline")}
                  className="h-9 rounded-full px-3.5 text-sm font-semibold text-copper-900 hover:bg-copper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                >
                  No
                </button>
                <button
                  type="button"
                  onClick={() => void order.respondToJoin(request.requestId, "allow")}
                  className="h-9 rounded-full bg-copper-700 px-4 text-sm font-bold text-white hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
                >
                  Allow
                </button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (order.access === "waiting" && order.gate === null) {
    return (
      <div className={barClass} role="status">
        <button
          type="button"
          onClick={order.reopenWaiting}
          className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3 text-left text-sm font-semibold focus-visible:outline-none"
        >
          <span>Waiting to be let in</span>
          <span className="text-copper-800 underline">Details</span>
        </button>
      </div>
    );
  }
  return null;
}
