"use client";

// "Write off this bill" on Orders -> Tables: the owner sees what is thrown away, the amount and the food already made,
// and must say why before the button works. The bill is closed unpaid and keeps its dishes; the reason, the amount, the
// dishes and who did it are recorded and listed on Transactions. (Requests' "Cancel order" never writes money off: it
// has its own dialog, CancelOrderDialog.) The screen only asks; the server checks the reason again and refuses if the
// bill is not the one that was shown.
//
// It is a step that takes the place of the bill inside the table's own pop-up (or the open card on a phone), not a
// second pop-up on top of it: one layer, the table still named above it, and Back returns to the bill. It keeps the
// bill's height (minHeight), with its buttons at the bottom where the bill's were, so the pop-up does not jump.

import { useId, useState } from "react";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/shadcn-button";
import { cn } from "@/lib/utils";
import { cleanWriteOffNote, foodAlreadyMade, foodSummary, money, WRITE_OFF_NOTE_MAX, type TabLines } from "@/lib/utils/write-off";

// The reasons owners give most, one tap each (the text can still be changed, or written from scratch).
const QUICK_REASONS = ["Guests left without paying", "On the house", "Ordered by mistake", "Staff meal"];

export function writeOffQuestion(tableNumber: string) {
  return tableNumber ? `Write off Table ${tableNumber}'s bill?` : "Write off this bill?";
}

export default function WriteOffStep({
  className,
  minHeight,
  titleInHeader = false,
  tableNumber,
  tab,
  busy = false,
  onCancel,
  onConfirm,
}: {
  className?: string;
  /** The height of the bill this step replaces, so the pop-up keeps its size. */
  minHeight?: number;
  /** The pop-up's header already shows the question and a Back button (top left), so the step leaves them out. */
  titleInHeader?: boolean;
  tableNumber: string;
  tab: { total: number } & TabLines;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (note: string) => void;
}) {
  const [reason, setReason] = useState("");
  const id = useId();

  const note = cleanWriteOffNote(reason);
  const summary = foodSummary(tab);
  const empty = tab.total <= 0;
  const madeAlready = foodAlreadyMade(tab);
  const unserved = tab.waiting + tab.preparing + tab.ready;
  return (
    <section
      aria-labelledby={titleInHeader ? undefined : `${id}-title`}
      aria-label={titleInHeader ? writeOffQuestion(tableNumber) : undefined}
      style={minHeight ? { minHeight } : undefined}
      className={cn("flex flex-col gap-6 pt-5", className)}
    >
      {!titleInHeader && (
        <div>
          <Button
            type="button"
            variant="ghost"
            onClick={onCancel}
            disabled={busy}
            className="-ml-2 mb-1 h-11 gap-1.5 px-2 text-sm font-medium text-muted-foreground hover:text-foreground md:h-9 coarse:h-11"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            Back to the bill
          </Button>
          <h3 id={`${id}-title`} className="text-lg font-semibold">
            {writeOffQuestion(tableNumber)}
          </h3>
        </div>
      )}

      {/* What is lost: the amount once and large, then the dishes, in a soft red box; food already made is set apart
          under a line, since it is the part most worth a second look. */}
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-950">
        {empty ? (
          <p className="font-semibold">There is nothing on this bill yet</p>
        ) : (
          <>
            <p className="text-xs font-medium uppercase tracking-wide text-red-800">Will not be charged</p>
            <p className="mt-1 text-3xl font-semibold tabular-nums tracking-tight">{money(tab.total)}</p>
          </>
        )}
        {summary && <p className="mt-1.5 text-sm text-red-900/80">On the bill: {summary}.</p>}
        {madeAlready && (
          <p className="mt-3 flex items-center gap-2 border-t border-red-200 pt-3 text-sm font-medium text-red-900">
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            Food has already been made for this table.
          </p>
        )}
      </div>

      <div>
        <label htmlFor={`${id}-why`} className="mb-3 block text-sm font-medium">
          Why are you writing this off?
        </label>
        {/* A tap fills the reason; tapping it again clears it. The first one takes the focus when the step opens, so the
            focus stays in the pop-up without opening a phone's keyboard. */}
        <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Common reasons">
          {QUICK_REASONS.map((r, i) => {
            const on = reason.trim() === r;
            return (
              <button
                key={r}
                type="button"
                autoFocus={i === 0}
                aria-pressed={on}
                disabled={busy}
                onClick={() => setReason(on ? "" : r)}
                className={cn(
                  "min-h-11 rounded-full border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-8 coarse:min-h-11",
                  on
                    ? "border-primary-strong bg-primary-strong text-white"
                    : "border-input bg-background text-foreground hover:bg-muted",
                )}
              >
                {r}
              </button>
            );
          })}
        </div>
        <textarea
          id={`${id}-why`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={WRITE_OFF_NOTE_MAX}
          rows={2}
          placeholder="Or write your own reason"
          aria-describedby={`${id}-what`}
          className="min-h-[4.5rem] w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      {/* What happens, in one line, right above the button that does it. */}
      <div className="mt-auto space-y-4">
        <p id={`${id}-what`} className="text-xs text-muted-foreground">
          {empty
            ? "The reason is required and kept with your name. With nothing on it, the bill is only closed."
            : `The reason is required and kept with your name on Transactions${unserved > 0 ? "; dishes not served yet leave the kitchen and bar screens" : ""}. This cannot be undone.`}
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" className="h-11 flex-1 md:h-9 coarse:h-11" onClick={onCancel} disabled={busy}>
            Keep the bill
          </Button>
          <Button
            type="button"
            variant="destructive"
            className="h-11 flex-1 md:h-9 coarse:h-11"
            disabled={!note || busy}
            onClick={() => note && onConfirm(note)}
          >
            {busy ? "Writing off…" : empty ? "Close the bill" : `Write off ${money(tab.total)}`}
          </Button>
        </div>
      </div>
    </section>
  );
}
