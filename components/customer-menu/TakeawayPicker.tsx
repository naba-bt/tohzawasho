// components/customer-menu/TakeawayPicker.tsx
// Where a guest chooses which of their dishes are packed to take away. It is its own view inside the order sheet: one big
// card per dish. Tapping the card puts the whole dish to take away, or back to eat here. A dish ordered more than once
// also has a small stepper ("1 of 3") for taking only some of the pieces away.
"use client";

import { Check, Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { DishImage } from "./DishCard";
import { formatPrice } from "./price";
import type { PricedLine } from "./useOrderList";

/** One dish as the guest sees it: the eat-here and take-away rows of the same dish, size and note, joined. */
interface DishGroup {
  id: string;
  eat: PricedLine | null;
  go: PricedLine | null;
  /** The row to read name, size and price from. */
  line: PricedLine;
  qty: number;
  going: number;
}

function groupLines(lines: PricedLine[]): DishGroup[] {
  const groups = new Map<string, DishGroup>();
  for (const line of lines) {
    const id = `${line.itemId}::${line.size ?? ""}::${line.note ?? ""}`;
    const group = groups.get(id) ?? { id, eat: null, go: null, line, qty: 0, going: 0 };
    if (line.toGo) group.go = line;
    else group.eat = line;
    group.qty += line.qty;
    if (line.toGo) group.going += line.qty;
    groups.set(id, group);
  }
  return [...groups.values()];
}

export function TakeawayPicker({
  lines,
  canToGo,
  movePieces,
}: {
  /** The guest's own dishes that can still be ordered. */
  lines: PricedLine[];
  /** Takeaway is on: putting a dish to take away is possible. Taking it back always is. */
  canToGo: boolean;
  movePieces: (key: string, toGo: boolean, pieces: number) => void;
}) {
  const groups = groupLines(lines);
  const allGoing = groups.every((g) => g.going === g.qty);
  // "Select all" only where takeaway can be turned on; "Clear" is always there.
  const bulk = allGoing ? "Clear all" : canToGo ? "Select all" : null;

  // Sets how many pieces of a dish go: the difference moves from one row to the other.
  const setGoing = (group: DishGroup, target: number) => {
    const next = Math.max(0, Math.min(group.qty, target));
    if (next > group.going && !canToGo) return;
    if (next > group.going && group.eat) movePieces(group.eat.key, true, next - group.going);
    else if (next < group.going && group.go) movePieces(group.go.key, false, group.going - next);
  };

  return (
    <section aria-label="Choose what to take away" className="pb-4">
      <div className="flex items-center justify-between gap-3 pb-3 pt-1">
        <p className="text-[0.9375rem] text-stone-600">Tick the dishes to take away.</p>
        {bulk && (
          <button
            type="button"
            onClick={() => {
              for (const g of groups) setGoing(g, allGoing ? 0 : g.qty);
            }}
            className="h-10 shrink-0 rounded-full px-3 text-sm font-semibold text-copper-800 hover:bg-copper-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
          >
            {bulk}
          </button>
        )}
      </div>
      <ul className="space-y-3">
        {groups.map((group) => {
          const { line, qty, going } = group;
          const all = going === qty;
          const some = going > 0;
          // Putting a dish to take away needs takeaway on; taking it back never does.
          const enabled = some || canToGo;
          return (
            <li
              key={group.id}
              className={cn("rounded-2xl ring-1 transition-colors", some ? "bg-copper-50 ring-2 ring-copper-600" : "bg-white ring-stone-200")}
            >
              <button
                type="button"
                role="checkbox"
                aria-checked={all ? true : some ? "mixed" : false}
                aria-disabled={!enabled}
                aria-label={`Take away ${line.item.name}${line.size ? `, ${line.size}` : ""}${qty > 1 ? `, ${qty} pieces` : ""}`}
                onClick={() => enabled && setGoing(group, all ? 0 : qty)}
                className={cn(
                  "flex w-full items-center gap-3.5 rounded-2xl p-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700",
                  enabled ? "active:scale-[0.99]" : "cursor-default opacity-60",
                  enabled && !some && "hover:bg-stone-50",
                )}
              >
                <span className="relative size-14 shrink-0 overflow-hidden rounded-xl bg-stone-100">
                  <DishImage src={line.item.image} kind={line.item.kind} sizes="56px" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-semibold leading-snug text-text">{line.item.name}</span>
                  <span className="mt-0.5 block text-[0.875rem] text-stone-500">
                    {line.size && <span>{line.size} · </span>}
                    <span className="tabular-nums">
                      {qty > 1 ? `${qty} × ` : ""}
                      {formatPrice(line.unitPrice)}
                    </span>
                  </span>
                </span>
                <span
                  aria-hidden
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
                    some ? "border-copper-700 bg-copper-700 text-white" : "border-stone-300 bg-white",
                  )}
                >
                  {all ? (
                    <Check className="size-4" strokeWidth={3} />
                  ) : some ? (
                    <span className="text-xs font-bold tabular-nums">{going}</span>
                  ) : null}
                </span>
              </button>
              {qty > 1 && (
                <div
                  role="group"
                  aria-label={`How many ${line.item.name} to take away`}
                  className="mx-3.5 flex items-center justify-between gap-3 border-t border-stone-200/80 py-3"
                >
                  <span className="min-w-0 leading-tight">
                    <span className="block text-[0.9375rem] font-semibold text-text">How many to take away?</span>
                    <span className="mt-0.5 block text-[0.8125rem] tabular-nums text-stone-500">
                      {going === 0 ? `All ${qty} eat here` : all ? `All ${qty} to take away` : `${going} to take away · ${qty - going} eat here`}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center rounded-full bg-white ring-1 ring-stone-300">
                    <button
                      type="button"
                      aria-label={`One fewer ${line.item.name} to take away`}
                      disabled={going === 0}
                      onClick={() => setGoing(group, going - 1)}
                      className="flex size-11 items-center justify-center rounded-full text-copper-800 transition-colors hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 disabled:text-stone-300 disabled:hover:bg-transparent"
                    >
                      <Minus className="size-4" strokeWidth={2.5} aria-hidden />
                    </button>
                    <span aria-live="polite" className="min-w-6 text-center text-base font-semibold tabular-nums text-text">
                      {going}
                    </span>
                    <button
                      type="button"
                      aria-label={`One more ${line.item.name} to take away`}
                      disabled={going === qty || !canToGo}
                      onClick={() => setGoing(group, going + 1)}
                      className="flex size-11 items-center justify-center rounded-full text-copper-800 transition-colors hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 disabled:text-stone-300 disabled:hover:bg-transparent"
                    >
                      <Plus className="size-4" strokeWidth={2.5} aria-hidden />
                    </button>
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
