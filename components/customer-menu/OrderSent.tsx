// components/customer-menu/OrderSent.tsx
// What the table has sent (plan 8.1, 8.2): the screen to show staff while they confirm the table's first
// order, and the rounds that were sent with each line's status, the short Undo and the cancel of a line
// that has not been started. Everything the buttons offer comes from the server's hints (canCancel,
// canWithdraw, undoSecondsLeft); the server checks again when one is pressed.
"use client";

import { useEffect, useState } from "react";
import type { RoundView } from "@/lib/sessions/table-order";
import { formatPrice } from "./price";
import { STATUS_WORDS, shortName } from "./tableSessionApi";

const statusClass: Record<keyof typeof STATUS_WORDS, string> = {
  waiting: "bg-stone-100 text-stone-700",
  sent: "bg-copper-50 text-copper-900",
  preparing: "bg-amber-100 text-amber-900",
  ready: "bg-emerald-100 text-emerald-900",
  served: "bg-stone-100 text-stone-500",
};

/** Shown in place of the list while the owner confirms the table: the table number in large type. */
export function AwaitingStaff({ tableNumber }: { tableNumber: string }) {
  return (
    <section aria-label="Waiting for staff" className="mt-2 rounded-2xl bg-copper-50 px-5 py-6 text-center text-copper-900">
      <p className="text-sm font-semibold">Table</p>
      <p className="text-7xl font-extrabold leading-none tracking-[-0.03em]">{tableNumber}</p>
      <p className="mt-4 text-base font-bold">Staff will confirm your table in a moment.</p>
      <p className="mt-1 text-sm">Your order is saved. Show this screen to any staff member.</p>
    </section>
  );
}

export function SentRounds({
  rounds,
  youGuestNumber,
  onUndo,
  onCancelLine,
}: {
  rounds: RoundView[];
  youGuestNumber: number;
  onUndo: (roundId: string) => Promise<void>;
  onCancelLine: (lineId: string) => Promise<void>;
}) {
  // The line whose cancel is waiting for a second tap.
  const [cancelling, setCancelling] = useState<string | null>(null);
  if (rounds.length === 0) return null;
  return (
    <section aria-label="Sent" className="border-t border-stone-100 pb-2 pt-3">
      <h3 className="text-[0.8125rem] font-bold uppercase tracking-wide text-stone-500">Sent</h3>
      {rounds.map((round) => (
        <div key={round.id} className="mt-2">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 truncate text-[0.8125rem] text-stone-600">
              {round.state === "waiting_owner" ? "Waiting for the owner" : "Sent"}
              {round.sentBy && `${round.state === "waiting_owner" ? " · sent" : ""} by ${round.sentBy.guestNumber === youGuestNumber ? "you" : shortName(round.sentBy)}`}
            </p>
            {round.undoSecondsLeft ? (
              <UndoButton key={round.id} seconds={round.undoSecondsLeft} onUndo={() => onUndo(round.id)} />
            ) : round.canWithdraw ? (
              <button
                type="button"
                onClick={() => void onUndo(round.id)}
                className="h-9 shrink-0 rounded-full px-3 text-sm font-semibold text-copper-800 hover:bg-copper-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
              >
                Take back
              </button>
            ) : null}
          </div>
          <ul className="divide-y divide-stone-100">
            {round.lines.map((line) => (
              <li key={line.id} className="py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 text-[0.9375rem] font-semibold leading-snug text-text">
                    {line.itemName}
                    {line.sizeName && <span className="font-normal text-stone-500"> · {line.sizeName}</span>}
                    <span className="font-normal text-stone-500"> × {line.quantity}</span>
                  </p>
                  <span className="shrink-0 text-[0.9375rem] font-bold tabular-nums text-text">{formatPrice(line.subtotal)}</span>
                </div>
                {line.note && <p className="mt-0.5 line-clamp-2 text-[0.8125rem] italic text-stone-600">&ldquo;{line.note}&rdquo;</p>}
                <div className="mt-1.5 flex items-center justify-between gap-3">
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${statusClass[line.status]}`}>{STATUS_WORDS[line.status]}</span>
                  {line.addedBy && !line.mine && <span className="min-w-0 truncate text-xs text-stone-500">{shortName(line.addedBy)}</span>}
                  {line.canCancel &&
                    (cancelling === line.id ? (
                      <span role="group" aria-label={`Cancel ${line.itemName}?`} className="flex items-center gap-1 text-sm">
                        <button
                          type="button"
                          onClick={() => setCancelling(null)}
                          className="h-9 rounded-full px-3 font-medium text-stone-600 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCancelling(null);
                            void onCancelLine(line.id);
                          }}
                          className="h-9 rounded-full bg-red-700 px-3.5 font-semibold text-white hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2"
                        >
                          Cancel it
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setCancelling(line.id)}
                        className="h-9 rounded-full px-2.5 text-sm font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700"
                      >
                        Cancel
                      </button>
                    ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** "Undo" with the seconds left, counting down on this phone from what the server said. */
function UndoButton({ seconds, onUndo }: { seconds: number; onUndo: () => Promise<void> }) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const endsAt = Date.now() + seconds * 1000;
    const tick = () => setLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [seconds]);
  if (left <= 0) return null;
  return (
    <button
      type="button"
      onClick={() => void onUndo()}
      className="h-9 shrink-0 rounded-full bg-copper-50 px-3.5 text-sm font-bold tabular-nums text-copper-900 hover:bg-copper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
    >
      Undo ({left})
    </button>
  );
}

/**
 * "Ask for the bill" once something has been sent (plan 8.1): the owner is told, the table sees that they are
 * coming, and ordering more takes the request back by itself (the server does that). The bill itself is paid
 * at the counter as usual; this only says "come here".
 */
export function BillRequest({
  requested,
  onAsk,
  onWithdraw,
}: {
  requested: boolean;
  onAsk: () => Promise<void>;
  onWithdraw: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const press = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };
  if (requested) {
    return (
      <section aria-label="Bill" className="mt-3 rounded-2xl bg-copper-50 px-4 py-3.5 text-copper-900">
        <p role="status" className="text-base font-bold">The owner is coming with your bill</p>
        <p className="mt-0.5 text-sm">If you order more, ask again when you are done.</p>
        <button
          type="button"
          disabled={busy}
          onClick={() => void press(onWithdraw)}
          className="mt-2 h-10 rounded-full px-4 text-sm font-semibold text-copper-900 underline disabled:opacity-40"
        >
          Not yet, take it back
        </button>
      </section>
    );
  }
  return (
    <section aria-label="Bill" className="mt-3">
      <button
        type="button"
        disabled={busy}
        onClick={() => void press(onAsk)}
        className="h-12 w-full rounded-full border border-copper-300 bg-white text-base font-bold text-copper-900 hover:bg-copper-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 disabled:opacity-40"
      >
        Ask for the bill
      </button>
    </section>
  );
}
