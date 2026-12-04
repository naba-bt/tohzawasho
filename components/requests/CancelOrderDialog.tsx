"use client";

// "Cancel order" on a phone group's card (plan next-party D33). Only the dishes nobody has started are cancelled: a
// dish being made, ready or served stays on the bill and is charged, the same rule as Remove on the bill's card. Not
// charging it is "Write off this bill" on Orders -> Tables, with a reason, so this dialog never asks for one. It says
// beforehand, in a line or two, what will happen; the server decides again under its locks (a dish the kitchen starts
// in the meantime stays on the bill, and the owner is told).

import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { money, type TabLines } from "@/lib/utils/write-off";

const dishes = (n: number) => (n === 1 ? "1 dish" : `${n} dishes`);

export default function CancelOrderDialog({
  tableNumber,
  tab,
  onCancel,
  onConfirm,
}: {
  tableNumber: string;
  tab: { total: number } & TabLines;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  const keep = useRef<HTMLButtonElement>(null);
  // The safe button takes focus, so a stray Enter keeps the order.
  useEffect(() => keep.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const notStarted = tab.waiting;
  const started = tab.preparing + tab.ready + tab.served;
  // Everything has been started: there is nothing this can cancel, only what to do instead.
  const nothingToCancel = notStarted === 0 && started > 0;

  const title = nothingToCancel
    ? `Nothing to cancel at Table ${tableNumber}`
    : started > 0
    ? `Cancel ${dishes(notStarted)} at Table ${tableNumber}?`
    : `Cancel Table ${tableNumber}'s order?`;

  const note = nothingToCancel
    ? `Not charging ${started === 1 ? "it" : "them"}? Use Write off this bill on Orders → Tables.`
    : started > 0
    ? "The table stays open to pay."
    : "Nothing is charged. The table is closed.";

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="mx-4 w-full max-w-sm rounded-xl bg-background p-5 shadow-xl">
        <h3 id={titleId} className="mb-3 text-base font-semibold">
          {title}
        </h3>

        <ul className="mb-3 space-y-2 text-sm">
          {notStarted > 0 && (
            <li className="flex items-center gap-2">
              <X className="h-4 w-4 shrink-0 text-red-600" aria-hidden />
              <span>
                <span className="font-semibold">{dishes(notStarted)} not started</span>
                <span className="text-muted-foreground"> · will be cancelled</span>
              </span>
            </li>
          )}
          {started > 0 && (
            <li className="flex items-center gap-2">
              <Check className="h-4 w-4 shrink-0 text-green-700" aria-hidden />
              <span>
                <span className="font-semibold">{dishes(started)} already started</span>
                <span className="text-muted-foreground"> · {started === 1 ? "stays" : "stay"} on the bill</span>
              </span>
            </li>
          )}
          {notStarted === 0 && started === 0 && <li className="text-muted-foreground">Nothing is on this order.</li>}
        </ul>

        <p className="mb-4 text-sm text-muted-foreground">{note}</p>

        {nothingToCancel ? (
          <Button size="touch" ref={keep} className="w-full" onClick={onCancel}>
            OK
          </Button>
        ) : (
          <div className="flex gap-3">
            <Button size="touch" ref={keep} variant="outline" className="flex-1" onClick={onCancel}>
              Keep order
            </Button>
            <Button size="touch" className="flex-1 border-0 bg-red-600 text-white hover:bg-red-700" onClick={onConfirm}>
              {started > 0 ? `Cancel ${dishes(notStarted)}` : "Cancel order"}
            </Button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

// What the owner is told afterwards, from what the server actually did (a dish may have been started meanwhile).
export function cancelOutcome(
  tableNumber: string,
  result: { cancelled: number; kept: { dishes: number; total: number }; closed: boolean },
): string {
  if (result.closed) return `Table ${tableNumber}: order cancelled`;
  if (result.cancelled === 0) return `Table ${tableNumber}: nothing cancelled, the kitchen had started it`;
  return `Table ${tableNumber}: ${dishes(result.cancelled)} cancelled. ${money(result.kept.total)} stays on the bill.`;
}
