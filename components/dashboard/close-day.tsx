"use client";

// The business day on the Dashboard (docs/plans/business-day-close.md): the Close day button and its confirmation, the line under
// the Revenue card with Reopen, and the Past days and Reopened days lists.
import { useEffect, useState } from "react";
import { closeDay, getPastDays, getReopenedDays, getUnpaidTables, reopenDay } from "@/lib/actions/day/actions";
import type { DayCard } from "@/lib/actions/day/actions";
import type { ClosedDay, OpenDay, ReopenedDay, UnpaidTable } from "@/lib/day/service";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/shadcn-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatCurrency, hoursOpen } from "./format";

const BHUTAN = "Asia/Thimphu";

/** "7 Dec, 3:10 AM" in Bhutan time. */
export function formatMoment(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: BHUTAN,
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/** "7 Dec 2026" from a YYYY-MM-DD label. */
function formatLabel(label: string): string {
  const [y, m, d] = label.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function Figures({ revenue, cash, bank }: { revenue: number; cash: number; bank: number }) {
  return (
    <dl className="grid grid-cols-3 gap-2 text-sm">
      <div>
        <dt className="text-muted-foreground">Revenue</dt>
        <dd className="font-semibold tabular-nums">{formatCurrency(revenue)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Cash</dt>
        <dd className="font-semibold tabular-nums">{formatCurrency(cash)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Bank app</dt>
        <dd className="font-semibold tabular-nums">{formatCurrency(bank)}</dd>
      </div>
    </dl>
  );
}

export function CloseDayDialog({
  open,
  day,
  onClose,
  onClosed,
}: {
  open: boolean;
  day: OpenDay;
  onClose: () => void;
  /** Called after a successful close, so the card can reload. */
  onClosed: () => void;
}) {
  const [unpaid, setUnpaid] = useState<UnpaidTable[]>([]);
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ day: ClosedDay; difference: number | null } | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void getUnpaidTables().then((r) => {
      if (live && r.success) setUnpaid(r.tables ?? []);
    });
    return () => {
      live = false;
    };
  }, [open]);

  const countedNumber = counted.trim() === "" ? null : Number(counted);
  const countedValid = countedNumber === null || (Number.isFinite(countedNumber) && countedNumber >= 0);
  const difference = countedNumber !== null && countedValid ? round2(countedNumber - day.cash) : null;

  const finish = () => {
    // Reset for the next time it opens, then let the card reload.
    const wasDone = done !== null;
    setCounted("");
    setNote("");
    setError(null);
    setDone(null);
    onClose();
    if (wasDone) onClosed();
  };

  const confirm = async () => {
    if (!countedValid) {
      setError("Enter the cash counted as a number, or leave it empty.");
      return;
    }
    setPending(true);
    setError(null);
    const result = await closeDay({ countedCash: countedNumber, note: note.trim() === "" ? null : note.trim() });
    setPending(false);
    if (!result.success || !result.day) {
      setError(result.error ?? "Could not close the day");
      return;
    }
    setDone({ day: result.day, difference: result.difference ?? null });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && finish()}>
      <DialogContent hideClose className="max-w-md gap-4 rounded-xl p-6">
        {done ? (
          <>
            <DialogHeader className="space-y-2 text-left">
              <DialogTitle className="text-base font-semibold">Day closed</DialogTitle>
              <DialogDescription>
                {formatLabel(done.day.label)}, {formatMoment(done.day.openedAt)} to {formatMoment(done.day.closedAt)}. {done.day.orders === 0 ? "No sales" : `${done.day.orders} ${done.day.orders === 1 ? "bill" : "bills"}`}.
              </DialogDescription>
            </DialogHeader>
            <Figures revenue={done.day.revenue} cash={done.day.cash} bank={done.day.bank} />
            {done.day.countedCash !== null && (
              <p className="text-sm">
                Cash counted {formatCurrency(done.day.countedCash)}
                {done.difference !== null && done.difference !== 0
                  ? `, ${done.difference > 0 ? "over" : "short"} by ${formatCurrency(Math.abs(done.difference))}`
                  : ", matches"}
                .
              </p>
            )}
            <DialogFooter>
              <Button className="w-full" onClick={finish}>
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="space-y-2 text-left">
              <DialogTitle className="text-base font-semibold">Close the day?</DialogTitle>
              <DialogDescription>
                Open since {formatMoment(day.openedAt)}. {day.orders === 0 ? "No sales" : `${day.orders} ${day.orders === 1 ? "bill" : "bills"}`}.{" "}
                {day.orders === 0 ? "This day will be saved with no sales." : "The figures are saved as they are now."}
              </DialogDescription>
            </DialogHeader>
            <Figures revenue={day.revenue} cash={day.cash} bank={day.bank} />
            {unpaid.length > 0 && (
              <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <p className="font-medium">Still unpaid: {unpaid.map((t) => (t.bills > 1 ? `${t.table} (${t.bills})` : t.table)).join(", ")}</p>
                <p>These bills count in the next day when they are paid.</p>
              </div>
            )}
            <label className="block text-sm">
              <span className="text-muted-foreground">Cash counted (optional)</span>
              <Input inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} placeholder={formatCurrency(day.cash)} />
            </label>
            {difference !== null && (
              <p className="text-sm" aria-live="polite">
                {difference === 0 ? "Matches the cash taken." : `${difference > 0 ? "Over" : "Short"} by ${formatCurrency(Math.abs(difference))}.`}
              </p>
            )}
            <label className="block text-sm">
              <span className="text-muted-foreground">Note (optional)</span>
              <Input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter className="flex-row gap-3 sm:space-x-0">
              <Button variant="outline" className="flex-1" onClick={finish} disabled={pending}>
                Cancel
              </Button>
              <Button className="flex-1" onClick={() => void confirm()} disabled={pending}>
                {pending ? "Please wait..." : `Close day for ${formatCurrency(day.revenue)}`}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PastDaysList({ days }: { days: ClosedDay[] }) {
  if (days.length === 0) return <p className="text-sm text-muted-foreground">No days closed yet.</p>;
  return (
    <ul className="divide-y rounded-lg border text-sm">
      {days.map((d) => (
        <li key={d.id} className="space-y-1 p-3">
          <p className="font-medium">
            {formatLabel(d.label)} <span className="font-normal text-muted-foreground">{formatMoment(d.openedAt)} to {formatMoment(d.closedAt)}</span>
          </p>
          <Figures revenue={d.revenue} cash={d.cash} bank={d.bank} />
          <p className="text-muted-foreground">
            {d.orders} {d.orders === 1 ? "bill" : "bills"}, closed by {d.closedByLabel}
            {d.countedCash !== null ? `, cash counted ${formatCurrency(d.countedCash)}` : ""}
            {d.note ? `. ${d.note}` : ""}
          </p>
        </li>
      ))}
    </ul>
  );
}

function ReopenedList({ reopens }: { reopens: ReopenedDay[] }) {
  if (reopens.length === 0) return <p className="text-sm text-muted-foreground">No day has been reopened.</p>;
  return (
    <ul className="divide-y rounded-lg border text-sm">
      {reopens.map((r) => (
        <li key={r.id} className="space-y-1 p-3">
          <p className="font-medium">
            {formatLabel(r.label)} <span className="font-normal text-muted-foreground">{formatCurrency(r.revenue)}</span>
          </p>
          <p className="text-muted-foreground">
            Closed {formatMoment(r.closedAt)} by {r.closedByLabel}. Reopened {formatMoment(r.reopenedAt)} by {r.reopenedByLabel}.
          </p>
        </li>
      ))}
    </ul>
  );
}

/** Under the Revenue card: when the day opened, the Close day button, the last close with Reopen, and the two lists. */
export function DayControls({ card, onChanged }: { card: DayCard; onChanged: () => void }) {
  const [closing, setClosing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [showPast, setShowPast] = useState(false);
  const [past, setPast] = useState<ClosedDay[] | null>(null);
  const [reopens, setReopens] = useState<ReopenedDay[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const { openDay, lastClosed } = card;
  // Reload the lists whenever the last close changes (a close or a reopen), so an open list never shows a stale day.
  const lastId = lastClosed?.id ?? null;
  useEffect(() => {
    if (!showPast) return;
    let live = true;
    void Promise.all([getPastDays(), card.canReopen ? getReopenedDays() : Promise.resolve(null)]).then(([p, r]) => {
      if (!live) return;
      if (!p.success) setListError(p.error ?? "Could not read the closed days");
      else {
        setListError(null);
        setPast(p.days ?? []);
      }
      if (r?.success) setReopens(r.reopens ?? []);
    });
    return () => {
      live = false;
    };
  }, [showPast, lastId, card.canReopen]);

  if (!card.enabled && !lastClosed) return null;

  const open = openDay ? hoursOpen(openDay.openedAt) : 0;
  const stale = open >= 24;

  const reopen = async () => {
    setPending(true);
    setReopenError(null);
    const result = await reopenDay({ dayId: lastClosed?.id });
    setPending(false);
    if (!result.success) {
      setReopenError(result.error ?? "Could not reopen the day");
      return;
    }
    setReopening(false);
    onChanged();
  };

  return (
    <section aria-label="Business day" className="space-y-3 rounded-2xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          {openDay && <p>Day open since {formatMoment(openDay.openedAt)}</p>}
          {stale && (
            <p className="font-medium text-amber-700" role="status">
              Open for {open} hours
            </p>
          )}
        </div>
        {card.canClose && openDay && (
          <Button onClick={() => setClosing(true)}>Close day</Button>
        )}
      </div>

      {lastClosed && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
          <p>
            Closed {formatMoment(lastClosed.closedAt)} by {lastClosed.closedByLabel}: {formatCurrency(lastClosed.revenue)}
          </p>
          {card.canReopen && (
            <Button variant="outline" onClick={() => setReopening(true)}>
              Reopen
            </Button>
          )}
        </div>
      )}
      {reopenError && (
        <p role="alert" className="text-destructive">
          {reopenError}
        </p>
      )}

      <button
        type="button"
        onClick={() => setShowPast((v) => !v)}
        aria-expanded={showPast}
        className="min-h-8 rounded-sm font-medium text-primary-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {showPast ? "Hide past days" : "Past days"}
      </button>
      {showPast && (
        <div className="space-y-4">
          {listError ? <p role="alert" className="text-destructive">{listError}</p> : past ? <PastDaysList days={past} /> : <p className="text-muted-foreground">Loading...</p>}
          {card.canReopen && reopens && (
            <div className="space-y-2">
              <h3 className="font-medium">Reopened days</h3>
              <ReopenedList reopens={reopens} />
            </div>
          )}
        </div>
      )}

      {openDay && <CloseDayDialog open={closing} day={openDay} onClose={() => setClosing(false)} onClosed={onChanged} />}
      <ConfirmDialog
        open={reopening}
        title="Reopen the last closed day?"
        description={
          lastClosed
            ? `The day of ${formatLabel(lastClosed.label)} (${formatCurrency(lastClosed.revenue)}, closed by ${lastClosed.closedByLabel}) is merged back into the open day. The reopen is kept in Reopened days.`
            : undefined
        }
        confirmLabel="Reopen"
        isPending={pending}
        onConfirm={() => void reopen()}
        onCancel={() => setReopening(false)}
      />
    </section>
  );
}
