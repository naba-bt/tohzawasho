// components/customer-menu/OrderSent.tsx
// What the table has sent (plan 8.1, 8.2): the screen to show staff while they confirm the table's first
// order, and what was sent, under the person who added each dish, with each line's status, the short Undo
// and the cancel of a line that has not been started. Everything the buttons offer comes from the server's hints (canCancel,
// canWithdraw, undoSecondsLeft); the server checks again when one is pressed.
"use client";

import { useEffect, useState } from "react";
import type { RoundView } from "@/lib/sessions/table-order";
import ToGoBadge from "@/components/order/ToGoBadge";
import { DishImage } from "./DishCard";
import { formatPrice } from "./price";
import { STATUS_WORDS, groupByPerson, shortName } from "./tableSessionApi";
import { PersonHeading } from "./PersonHeading";

const statusClass: Record<keyof typeof STATUS_WORDS, string> = {
  waiting: "bg-stone-100 text-stone-700",
  sent: "bg-copper-50 text-copper-900",
  preparing: "bg-amber-100 text-amber-900",
  ready: "bg-emerald-100 text-emerald-900",
  served: "bg-stone-100 text-stone-600",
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
  dishFor,
  titled,
  onUndo,
  onCancelLine,
}: {
  rounds: RoundView[];
  youGuestNumber: number;
  dishFor: (menuItemId: string) => { image: string; kind: "food" | "drink"; sized: boolean } | null;
  /** Under a list that is still being written the sent dishes get a title; on their own they are the page. */
  titled: boolean;
  onUndo: (roundId: string) => Promise<void>;
  onCancelLine: (lineId: string) => Promise<void>;
}) {
  // The line whose cancel is waiting for a second tap.
  const [cancelling, setCancelling] = useState<string | null>(null);
  if (rounds.length === 0) return null;
  // What can still be taken back belongs to a whole send: the short Undo, and an order waiting for the owner.
  const takeBack = rounds.filter((round) => round.undoSecondsLeft || round.canWithdraw);
  // Every sent dish under the person who added it, whichever send it went in, so a second order by the same
  // person lands under the same name.
  const people = groupByPerson(
    rounds.flatMap((round) => round.lines),
    youGuestNumber,
  );
  const sender = (round: RoundView) =>
    round.sentBy ? ` by ${round.sentBy.guestNumber === youGuestNumber ? "you" : shortName(round.sentBy)}` : "";
  return (
    <section aria-label="Sent" className={titled ? "border-t border-stone-100 pb-2 pt-3" : "pb-2"}>
      {titled && <h3 className="text-base font-bold text-text">Already sent</h3>}
      {takeBack.map((round) => (
        <TakeBackRow
          key={round.id}
          label={`${round.state === "waiting_owner" ? "Waiting for the owner" : "Just sent"}${sender(round)}`}
          seconds={round.undoSecondsLeft}
          onTakeBack={() => onUndo(round.id)}
        />
      ))}
      {/* The same rows as the list before sending: the picture, the dish and its price, then what is new here. */}
      {people.map((group) => (
        <div key={group.person?.guestNumber ?? "earlier"}>
          <h4 className="pt-4 text-[0.8125rem] font-bold uppercase tracking-wide text-stone-500">
            {group.person ? <PersonHeading person={group.person} youGuestNumber={youGuestNumber} /> : "Earlier at this table"}
          </h4>
          <ul className="divide-y divide-stone-100">
            {group.lines.map((line) => {
              const dish = dishFor(line.menuItemId);
              return (
                <li key={line.id} className="flex gap-3.5 py-4">
                  <span className="relative size-16 shrink-0 overflow-hidden rounded-xl bg-stone-100">
                    <DishImage src={dish?.image ?? ""} kind={dish?.kind} sizes="64px" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-3">
                      <p className="min-w-0 text-[0.9375rem] font-semibold leading-snug text-text">{line.itemName}</p>
                      <span className="shrink-0 text-[0.9375rem] font-bold tabular-nums text-text">{formatPrice(line.subtotal)}</span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-3">
                      <p className="min-w-0 text-[0.8125rem] text-stone-500">
                        {(dish?.sized ?? true) && line.sizeName && <span>{line.sizeName} · </span>}
                        <span className="tabular-nums">{formatPrice(line.unitPrice)} each</span>
                      </p>
                      {line.toGo && <ToGoBadge className="shrink-0" />}
                    </div>
                    {line.note && <p className="mt-1 line-clamp-2 text-[0.8125rem] italic text-stone-600">&ldquo;{line.note}&rdquo;</p>}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <span className="flex items-center gap-2.5">
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${statusClass[line.status]}`}>{STATUS_WORDS[line.status]}</span>
                        <span className="whitespace-nowrap text-[0.8125rem] font-semibold tabular-nums text-stone-600">× {line.quantity}</span>
                      </span>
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
                            className="h-9 rounded-full px-2.5 text-[0.8125rem] font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700"
                          >
                            Cancel
                          </button>
                        ))}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}

/**
 * One send that can still be taken back: the short Undo with the seconds left, counting down on this phone from
 * what the server said (the row goes when they run out), or "Take back" for an order waiting for the owner.
 */
function TakeBackRow({ label, seconds, onTakeBack }: { label: string; seconds: number | null; onTakeBack: () => Promise<void> }) {
  const [left, setLeft] = useState(seconds ?? 0);
  useEffect(() => {
    if (!seconds) return;
    const endsAt = Date.now() + seconds * 1000;
    const tick = () => setLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [seconds]);
  if (seconds && left <= 0) return null;
  return (
    <div className="mt-2 flex items-center justify-between gap-3 rounded-xl bg-copper-50 py-1 pl-3.5 pr-1">
      <p className="min-w-0 truncate text-[0.8125rem] text-copper-900">{label}</p>
      <button
        type="button"
        onClick={() => void onTakeBack()}
        className="h-9 shrink-0 rounded-full px-3.5 text-sm font-bold tabular-nums text-copper-900 hover:bg-copper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
      >
        {seconds ? `Undo (${left})` : "Take back"}
      </button>
    </div>
  );
}
