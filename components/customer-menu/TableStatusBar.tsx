// components/customer-menu/TableStatusBar.tsx
// The strip at the top of the menu for what needs this phone's attention at the table: the captain's
// "Pema wants to join. Allow / No", and a guest who is still waiting to be let in (plan 8.1).
"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { shortName } from "./tableSessionApi";
import type { SharedOrder } from "./useSharedOrder";

const barClass =
  "font-menu fixed inset-x-0 top-0 z-40 border-b border-copper-200 bg-copper-50 px-4 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] text-copper-900";

type JoinRequest = { requestId: string; guestNumber: number; nickname: string | null; newHere?: boolean };

// A guest asking to join pops up over the menu on the phones already at the table: the strip at the top is easy to
// miss while looking at dishes. It names who is asking and has the same two answers. Closing it (the X or a tap
// outside) only hides the pop-up for that request; the strip stays until someone answers.
function JoinRequestPopup({ order, requests, tableNumber }: { order: SharedOrder; requests: JoinRequest[]; tableNumber: string | null }) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const pending = requests.filter((r) => !hidden.has(r.requestId));
  const first = pending[0];
  const firstId = first?.requestId;
  useEffect(() => {
    // A short buzz where the phone allows it, so the pop-up is noticed even when the screen is in a pocket glance.
    if (firstId) navigator.vibrate?.(200);
  }, [firstId]);
  // The pop-up can open under a thumb that is adding a dish or typing a note. For a moment after it appears (or when the next
  // request replaces this one) the buttons ignore taps, so Allow, which lets a stranger into the table's order, is never
  // pressed by accident.
  const [armedFor, setArmedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!firstId) return;
    const timer = setTimeout(() => setArmedFor(firstId), 700);
    return () => clearTimeout(timer);
  }, [firstId]);
  const armed = !!firstId && armedFor === firstId;
  const hideAll = () => setHidden((prev) => new Set([...prev, ...pending.map((r) => r.requestId)]));
  return (
    <Dialog.Root open={!!first} onOpenChange={(open) => !open && hideAll()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        <Dialog.Content
          // Focus stays on the pop-up itself, not on a button, so a key press that was meant for a note does not answer it.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          className="font-menu fixed inset-x-4 top-1/2 z-[51] mx-auto w-auto max-w-sm -translate-y-1/2 rounded-3xl bg-white p-6 text-center shadow-[0_8px_32px_rgba(4,4,3,0.22)] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95">
          {first && (
            <>
              <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-copper-100 text-copper-800">
                <UserPlus className="size-6" aria-hidden />
              </span>
              <Dialog.Title className="mt-3 text-xl font-extrabold tracking-[-0.02em] text-text">
                {shortName(first)} wants to join
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-stone-600">
                {tableNumber ? `Table ${tableNumber}. ` : ""}
                {/* a phone that said it is not with this group (the list had been left alone for a while) */}
                {first.newHere ? "They say they are new here and not with your group. Let them in to order with your table?" : "Let them in to order with your table?"}
                {pending.length > 1 && ` ${pending.length - 1} more ${pending.length === 2 ? "is" : "are"} waiting.`}
              </Dialog.Description>
              <div className="mt-5 flex gap-2.5">
                <button
                  type="button"
                  disabled={!armed}
                  onClick={() => void order.respondToJoin(first.requestId, "decline")}
                  className="h-12 flex-1 rounded-full border border-stone-300 text-base font-semibold text-text hover:bg-stone-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 disabled:opacity-50"
                >
                  No
                </button>
                <button
                  type="button"
                  disabled={!armed}
                  onClick={() => void order.respondToJoin(first.requestId, "allow")}
                  className="h-12 flex-1 rounded-full bg-copper-700 text-base font-bold text-white hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2 disabled:opacity-50"
                >
                  Allow
                </button>
              </div>
              <Dialog.Close className="mt-3 h-10 rounded-full px-4 text-sm font-medium text-stone-500 underline-offset-2 hover:text-stone-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700">
                Decide later
              </Dialog.Close>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function TableStatusBar({ order, tableNumber = null }: { order: SharedOrder; tableNumber?: string | null }) {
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
      <>
      <JoinRequestPopup order={order} requests={view.joinRequests} tableNumber={tableNumber} />
      <div className={barClass} role="status">
        <ul className="mx-auto flex max-w-2xl flex-col gap-2">
          {view.joinRequests.map((request) => (
            <li key={request.requestId} className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate text-sm font-semibold">
                {shortName(request)} wants to join{request.newHere ? " (new here)" : ""}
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
      </>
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
