"use client";

// When the visit a tab was in ends (paid, written off, the owner closed the table), the tab leaves the table
// (docs/plans/next-party-and-write-offs.md, 3.8): a short thank-you, then the restaurant's menu, view only. The page
// REPLACES itself (location.replace), so Back from the menu does not return to this page. The tab also remembers the
// table it left: if Back (or forward, or a restored page) reaches an earlier page of the same table, that page leaves
// again at once (useTableSession). A link typed or scanned again is a new visit and is not stopped.

import { useEffect, useRef } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { browserTabStore, forgetVisit, rememberLeftTable, restaurantMenuPath, saveLeftNote } from "./visitNote";

// Long enough to read the thank-you at a slow pace, short enough that the guest is not left waiting. The button
// leaves at once.
const MOVE_ON_AFTER_MS = 8_000;

export function VisitEnded({
  restaurantName,
  businessId,
  tableNumber,
  tableId,
}: {
  restaurantName: string;
  businessId: string;
  tableNumber: string;
  /** The table's id, so Back to this table's page leaves again. */
  tableId: string;
}) {
  const left = useRef(false);
  const leave = () => {
    if (left.current) return;
    left.current = true;
    const store = browserTabStore();
    saveLeftNote(store, { tableNumber, businessId }); // this restaurant's menu says once that the visit ended
    rememberLeftTable(store, tableId, { businessId, tableNumber }); // Back to this table's page leaves again
    forgetVisit(store);
    window.location.replace(restaurantMenuPath(businessId));
  };

  useEffect(() => {
    const timer = window.setTimeout(leave, MOVE_ON_AFTER_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the visit ended
  }, []);

  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/40" />
        <Dialog.Content
          onEscapeKeyDown={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
          className="font-menu fixed inset-x-4 top-1/2 z-[61] mx-auto max-w-sm -translate-y-1/2 rounded-[1.75rem] bg-white px-6 pb-6 pt-7 text-center shadow-[0_16px_48px_rgba(4,4,3,0.22)] outline-none"
        >
          <Dialog.Title className="text-xl font-extrabold leading-tight tracking-[-0.02em] text-text">
            Thank you for dining at {restaurantName}.
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-[0.9375rem] leading-relaxed text-stone-600">
            Your visit at Table {tableNumber} has ended.
          </Dialog.Description>
          <button
            type="button"
            onClick={leave}
            className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-copper-700 px-6 text-base font-bold text-white transition-colors hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
          >
            See the menu
          </button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
