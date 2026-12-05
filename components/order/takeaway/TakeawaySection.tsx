"use client";

import { useCallback, useRef, useState } from "react";
import { Bike, Check, CheckCheck, ChevronDown, Circle, Clock, MapPin, Phone, Plus, ShoppingBag, X } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/input";
import SectionHeading from "@/components/order/SectionHeading";
import { useFillToBottom } from "@/components/order/useFillToBottom";
import { BANK_OPTIONS, type BankName, type ItemStatus } from "@/lib/types/order";
import { useCan } from "@/components/AuthProvider";
import { cn } from "@/lib/utils";
import { formatNu } from "@/lib/utils/menu-price";
import { minutesSince, takeawayBill, takeawayStage, type ActionResult, type Rates, type Takeaway, type useTakeaways } from "./model";

type Actions = ReturnType<typeof useTakeaways>;

const DISH_LABEL: Record<ItemStatus, string> = { pending: "Not started", preparing: "Preparing", ready: "Ready", served: "Handed over" };
const STATUSES: ItemStatus[] = ["pending", "preparing", "ready", "served"];
// A dish's status as a pill, in the same colours as the chips on the cards (and the status pill on a table's order).
const PILL: Record<ItemStatus, string> = {
  pending: "bg-status-idle-soft text-status-idle-ink",
  preparing: "bg-copper-100 text-copper-900",
  ready: "bg-status-ready-soft text-status-ready-ink",
  // Handed over is done: an outlined pill on white, so it does not read as the grey of a dish not started yet.
  served: "bg-background text-muted-foreground ring-1 ring-inset ring-border",
};
const PILL_ICON: Record<ItemStatus, typeof Circle> = { pending: Circle, preparing: Clock, ready: Check, served: CheckCheck };

const CHIP = {
  ready: "bg-status-ready-soft text-status-ready-ink",
  preparing: "bg-copper-100 text-copper-900",
  pending: "bg-status-idle-soft text-status-idle-ink",
  pay: "bg-status-pay-soft text-status-pay-ink",
} as const;
const DOT = {
  ready: "bg-status-ready-dot",
  preparing: "bg-primary",
  pending: "bg-status-idle-dot",
  pay: "bg-status-pay-dot",
} as const;

function Chip({ tone, children }: { tone: keyof typeof CHIP; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold", CHIP[tone])}>
      <span className={cn("h-2 w-2 rounded-full", DOT[tone])} aria-hidden="true" />
      {children}
    </span>
  );
}

// What the cooking looks like on a card: one chip for a takeaway that is all made, else a count per state.
function StageChips({ t }: { t: Takeaway }) {
  const stage = takeawayStage(t);
  if (stage === "ready") return <Chip tone="ready">Ready to collect</Chip>;
  const count = (s: ItemStatus) => t.items.filter((i) => i.status === s).reduce((n, i) => n + i.quantity, 0);
  const ready = count("ready");
  const preparing = count("preparing");
  const pending = count("pending");
  return (
    <>
      {ready > 0 && <Chip tone="ready">{ready} ready</Chip>}
      {preparing > 0 && <Chip tone="preparing">{preparing} preparing</Chip>}
      {pending > 0 && <Chip tone="pending">{pending} not started</Chip>}
    </>
  );
}

// A bag in a grey circle: the same mark as the empty Requests column beside it, so the two read as one set.
function EmptyBag() {
  return (
    <span className="mb-2 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
      <ShoppingBag className="size-5" aria-hidden="true" />
    </span>
  );
}

function PaidChip({ t }: { t: Takeaway }) {
  return t.paid ? <Chip tone="ready">Paid</Chip> : <Chip tone="pay">Unpaid</Chip>;
}

function TakeawayCard({ t, rates, onOpen }: { t: Takeaway; rates: Rates; onOpen: () => void }) {
  const bill = takeawayBill(t, rates);
  const dishes = t.items.reduce((n, i) => n + i.quantity, 0);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      // Every card is the same plain white; whether it is ready to collect is told by its green chip. Name and total,
      // then the chips from the left, then the details line at the foot, so cards on one row line up whatever their chips.
      className="flex h-full min-h-[5.5rem] flex-col gap-2.5 rounded-xl border border-border/60 bg-background px-4 py-3 text-left shadow-sm transition-[box-shadow,border-color] hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex w-full items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          {t.handover === "delivery" ? (
            <Bike className="size-4 shrink-0 text-muted-foreground" aria-label="Delivery" />
          ) : (
            <ShoppingBag className="size-4 shrink-0 text-muted-foreground" aria-label="Pick up" />
          )}
          <span className="truncate font-semibold">{t.name}</span>
        </span>
        <span className="whitespace-nowrap text-sm font-medium tabular-nums text-muted-foreground">Nu. {bill.total.toFixed(2)}</span>
      </span>
      <span className="flex flex-wrap gap-1.5">
        <StageChips t={t} />
        <PaidChip t={t} />
      </span>
      {/* The server and the browser read the clock a moment apart, so the minute can differ by one. */}
      <span suppressHydrationWarning className="mt-auto block w-full truncate text-xs tabular-nums text-muted-foreground">
        {dishes} {dishes === 1 ? "dish" : "dishes"} · {minutesSince(t.created_at)} min
        {t.handover === "delivery" && ` · to ${t.location || "a place not given"}`}
      </span>
    </button>
  );
}

function Row({ label, value, muted, strike }: { label: React.ReactNode; value: React.ReactNode; muted?: boolean; strike?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 text-sm", muted && "text-muted-foreground")}>
      <span>{label}</span>
      <span className={cn("tabular-nums", strike && "line-through")}>{value}</span>
    </div>
  );
}

// One takeaway in a pop-up: its dishes and where each is, the bill with packaging, payment and the hand-over.
function TakeawayDialog({
  t,
  actions,
  onClose,
  onChange,
}: {
  t: Takeaway;
  actions: Actions;
  onClose: () => void;
  /** Change its dishes, packaging or name (dishes the kitchen has started stay as they are). */
  onChange?: () => void;
}) {
  const [method, setMethod] = useState<BankName>("Cash");
  const [journal, setJournal] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  // One id for one payment attempt: pressing the button again after a lost answer never pays twice.
  const requestId = useRef<string | null>(null);
  const canCancel = useCan("session:write-off");
  const rates = { gst: t.gstRate, service: t.serviceRate };
  const bill = takeawayBill(t, rates);
  const stage = takeawayStage(t);
  const cash = method === "Cash";

  // Runs one action: the pop-up shows what is happening and says why when the server refuses.
  const act = async (call: () => Promise<ActionResult>, done?: () => void) => {
    setBusy(true);
    setProblem(null);
    const result = await call();
    setBusy(false);
    if (!result.ok) setProblem(result.error);
    else done?.();
  };

  const takePayment = () => {
    if (!cash && !journal.trim()) {
      setProblem("Add the journal number of the transfer.");
      document.getElementById("takeaway-journal")?.focus();
      return;
    }
    requestId.current ??= crypto.randomUUID();
    void act(
      () => actions.pay(t, { method, journal, requestId: requestId.current! }),
      () => {
        requestId.current = null;
        toast.success(`${t.name} paid ${formatNu(bill.total)}`, { position: "bottom-center" });
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90dvh] max-w-md overflow-y-auto"
        hideClose
      >
        <DialogHeader className="text-left">
          {/* The title, then Add dishes and the close button on one line, centred on each other. */}
          <div className="flex items-center gap-2">
            <DialogTitle className="mr-auto flex min-w-0 items-center gap-2">
              {t.handover === "delivery" ? (
                <Bike className="size-4 text-muted-foreground" aria-hidden="true" />
              ) : (
                <ShoppingBag className="size-4 text-muted-foreground" aria-hidden="true" />
              )}
              Takeaway · {t.name}
            </DialogTitle>
            {onChange && stage !== "handed" && !t.paid && (
              <Button type="button" variant="outline" size="sm" className="h-11 shrink-0 gap-1.5 md:h-8 coarse:h-11" onClick={onChange}>
                <Plus className="size-3.5" aria-hidden="true" />
                Add dishes
              </Button>
            )}
            <DialogClose
              aria-label="Close"
              className="-mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:size-9 coarse:size-11"
            >
              <X className="size-5" aria-hidden="true" />
            </DialogClose>
          </div>
          <DialogDescription>
            {t.handover === "delivery" ? "Delivery" : "Pick up"} · ordered {minutesSince(t.created_at)} min ago
          </DialogDescription>
        </DialogHeader>

        {/* How to reach the customer, and for a delivery where it goes: what staff need when they call or send a rider. */}
        <div className="space-y-1.5 text-sm">
          {t.phone && (
            <a href={`tel:${t.phone.replace(/\s/g, "")}`} className="flex w-fit items-center gap-2 font-medium tabular-nums underline-offset-4 hover:underline">
              <Phone className="size-4 text-muted-foreground" aria-hidden="true" />
              {t.phone}
            </a>
          )}
          {t.handover === "delivery" && (
            <p className="flex items-start gap-2">
              <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>{t.location || "No place given"}</span>
            </p>
          )}
        </div>

        <ul className="divide-y rounded-lg border">
          {/* Each dish's status follows what the kitchen or bar sets on their screens; it is a pill that can also be
              changed here, to any status (a dish set too far by mistake can be put back). */}
          {t.items.map((i) => {
            const Icon = PILL_ICON[i.status];
            return (
              <li key={i.line_id} className="flex items-center gap-3 px-3 py-2">
                <p className="min-w-0 flex-1 truncate text-sm font-medium">
                  {i.quantity} × {i.item_name}
                </p>
                <span className={cn("relative inline-flex shrink-0 items-center rounded-full text-xs font-semibold focus-within:ring-2 focus-within:ring-ring", PILL[i.status])}>
                  <Icon className="pointer-events-none absolute left-2 h-3 w-3" aria-hidden />
                  <select
                    aria-label={`Status of ${i.item_name}`}
                    value={i.status}
                    disabled={busy}
                    onChange={(e) => void act(() => actions.setItemStatus(t, i.line_id!, e.target.value as ItemStatus))}
                    className="h-8 cursor-pointer appearance-none rounded-full bg-transparent pl-6 pr-6 focus:outline-none coarse:h-11"
                  >
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {DISH_LABEL[s]}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 h-3 w-3 opacity-70" aria-hidden />
                </span>
              </li>
            );
          })}
        </ul>

        <div className="space-y-1.5 rounded-lg bg-muted/40 px-3 py-3">
          <Row label="Dishes" value={formatNu(bill.dishes)} />
          <Row label={`Service charge ${t.serviceRate}%`} value={formatNu(bill.service)} muted />
          <Row label={`GST ${t.gstRate}%`} value={formatNu(bill.gst)} muted />
          {t.packaging.map((p) => (
            <Row key={`${p.id}`} label={`${p.name} × ${p.count}`} value={formatNu(p.price * p.count)} muted strike={t.packagingWaived} />
          ))}
          {t.packagingWaived && <Row label="Packaging given free" value={`− ${formatNu(bill.packagingFull)}`} muted />}
          <div className="my-1 border-t" />
          <div className="flex items-baseline justify-between text-base font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatNu(bill.total)}</span>
          </div>
          {/* Free packaging is chosen when the takeaway is taken (and changed with Add dishes), so it is not offered
              again here: the bill only shows the result. */}
        </div>

        {t.paid ? (
          <p className="flex items-center gap-2 rounded-lg border border-status-ready-dot/30 bg-status-ready-soft px-3 py-2 text-sm font-medium text-status-ready-ink">
            <Check className="size-4" aria-hidden="true" />
            Paid by {t.payMethod}
          </p>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="takeaway-method">
                Payment method
              </label>
              <select
                id="takeaway-method"
                value={method}
                disabled={busy}
                onChange={(e) => {
                  setMethod(e.target.value as BankName);
                  setProblem(null);
                }}
                className="h-11 rounded-lg border bg-background px-3 text-base md:h-9 md:text-sm coarse:h-11"
              >
                {BANK_OPTIONS.map((b) => (
                  <option key={b}>{b}</option>
                ))}
              </select>
              <Button className="flex-1" disabled={busy || bill.total <= 0} onClick={takePayment}>
                {busy ? "Working…" : `Take payment ${formatNu(bill.total)}`}
              </Button>
            </div>
            {!cash && (
              <div>
                <label htmlFor="takeaway-journal" className="mb-1 block text-xs font-medium text-muted-foreground">
                  Transaction / journal number
                </label>
                <Input
                  id="takeaway-journal"
                  value={journal}
                  onChange={(e) => setJournal(e.target.value)}
                  autoComplete="off"
                  className="h-11 md:h-9 coarse:h-11"
                />
              </div>
            )}
          </div>
        )}

        {stage === "ready" && (
          <Button variant={t.paid ? "default" : "outline"} disabled={busy} onClick={() => void act(() => actions.handOver(t.id), onClose)}>
            {t.paid ? "Hand over order" : "Hand over, pay later"}
          </Button>
        )}
        {stage === "handed" && !t.paid && (
          <p className="text-sm text-muted-foreground">Handed over. It stays here until the payment is taken.</p>
        )}
        {t.paid && stage !== "handed" && (
          <p className="text-sm text-muted-foreground">Paid. It leaves this list once it is handed over.</p>
        )}

        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}

        {/* Cancelling is for the owner and admins, and only before anything is paid. */}
        {canCancel && !t.paid && stage !== "handed" && (
          <Button type="button" variant="ghost" className="h-11 text-destructive hover:text-destructive md:h-9 coarse:h-11" disabled={busy} onClick={() => setConfirmCancel(true)}>
            Cancel this takeaway
          </Button>
        )}
        <ConfirmDialog
          open={confirmCancel}
          title={`Cancel ${t.name}'s takeaway?`}
          description="Its dishes are cancelled and the kitchen is told. This cannot be undone."
          confirmLabel="Cancel takeaway"
          cancelLabel="Keep it"
          destructive
          onCancel={() => setConfirmCancel(false)}
          onConfirm={() => {
            setConfirmCancel(false);
            void act(() => actions.cancel(t.id), onClose);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

// The grid's cards are at least 14rem wide with a 0.75rem gap (its minmax(14rem,1fr) and gap-3 below).
const CARD_MIN_REM = 14;
const GAP_REM = 0.75;

// How many cards fit on one row of the grid, the same sum the browser does for auto-fill. A hidden grid is 0 wide
// and counts as one column.
function columnsThatFit(grid: HTMLElement): number {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const width = grid.getBoundingClientRect().width;
  return Math.max(1, Math.floor((width + GAP_REM * rem) / ((CARD_MIN_REM + GAP_REM) * rem) + 0.001));
}

// The takeaway orders: cards in their own block on the Orders page (ready to collect first, then oldest first), and
// the pop-up of the one opened.
export default function TakeawaySection({
  actions,
  canAdd,
  onNew,
  onChange,
  limit,
  onSeeAll,
}: {
  actions: Actions;
  canAdd: boolean;
  onNew: () => void;
  /** Open a takeaway's order to change it (the same page as a new one, filled in). */
  onChange?: (t: Takeaway) => void;
  /** On the All tab only the first few show, so many takeaways do not push the tables off the screen. */
  limit?: number;
  onSeeAll?: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  // How many cards fit on one row of the grid; null until the grid has been measured.
  const [columns, setColumns] = useState<number | null>(null);
  // One that is ready to collect comes first, so the short list on the All tab never hides it.
  const waiting = (t: Takeaway) => (takeawayStage(t) === "ready" ? 0 : 1);
  const list = [...actions.takeaways].sort(
    (a, b) => waiting(a) - waiting(b) || Date.parse(a.created_at) - Date.parse(b.created_at),
  );
  const open = list.find((t) => t.id === openId) ?? null;
  // With a limit only one full row shows, so 4 cards on a row of 3 do not leave 1 alone on a second row. A single
  // column (a phone) has no row to fill, so there the whole limit shows, one under the other.
  const fits = limit !== undefined && columns !== null && columns > 1 ? Math.min(limit, columns) : limit;
  const shown = fits !== undefined ? list.slice(0, fits) : list;

  // On the Takeaway tab (no limit) the empty box runs down to the bottom of the screen, level with the Requests column
  // beside it. On the All tab it stays short, so the tables under it are not pushed off the screen.
  const emptyRef = useRef<HTMLDivElement | null>(null);
  useFillToBottom(emptyRef, list.length === 0 && limit === undefined);

  // Measures the grid when it appears, before it is painted, and again whenever its width changes.
  const measureGrid = useCallback((grid: HTMLDivElement | null) => {
    if (!grid) return;
    setColumns(columnsThatFit(grid));
    const observer = new ResizeObserver(() => setColumns(columnsThatFit(grid)));
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);

  return (
    // The space under it is for the tables that follow on the All tab; on the Takeaway tab nothing follows.
    <section aria-label="Takeaway" className={limit !== undefined ? "mb-6 md:mb-10" : undefined}>
      <SectionHeading title="Takeaway" count={list.length} />
      {actions.error && (
        <p role="status" className="mb-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {actions.error}
        </p>
      )}
      {list.length === 0 ? (
        // Nothing to collect: a small drawing of a paper bag, what this place is for, and the one thing to do next.
        // The same type sizes as the empty Requests column beside it, so the two read as one set.
        <div ref={emptyRef} className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border bg-background px-6 py-8 text-center">
          <EmptyBag />
          <p className="text-sm font-medium text-foreground">{actions.loaded ? "No takeaway orders yet" : "Loading takeaways…"}</p>
          <p className="max-w-[16rem] text-sm text-muted-foreground">
            {actions.loaded ? "Orders for collection or delivery will show up here." : "One moment."}
          </p>
          {canAdd && actions.loaded && (
            <Button type="button" onClick={onNew} className="mt-3 h-11 md:h-9 coarse:h-11">
              <Plus className="mr-1.5 size-4" aria-hidden="true" />
              New takeaway
            </Button>
          )}
        </div>
      ) : (
        <div
          ref={limit !== undefined ? measureGrid : undefined}
          className={cn(
            "grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3",
            // The page as the server sends it, before the grid is measured: from md up the grid is several columns
            // wide, so only its first row shows and a lone card does not flash on a second row.
            limit !== undefined && columns === null && "md:auto-rows-[0px] md:grid-rows-[auto] md:gap-y-0 md:overflow-hidden",
          )}
        >
          {/* As many cards per row as the width allows, each at least 14rem: the requests column can take a third of the
              page, and a fixed number of columns would squeeze the names. */}
          {shown.map((t) => (
            <TakeawayCard key={t.id} t={t} rates={{ gst: t.gstRate, service: t.serviceRate }} onOpen={() => setOpenId(t.id)} />
          ))}
        </div>
      )}
      {onSeeAll && shown.length < list.length && (
        <button
          type="button"
          onClick={onSeeAll}
          className="mt-2 min-h-11 rounded-md text-sm font-medium text-primary-ink underline-offset-4 hover:underline md:min-h-9 coarse:min-h-11"
        >
          Show all {list.length} takeaways
        </button>
      )}
      {open && (
        <TakeawayDialog
          t={open}
          actions={actions}
          onClose={() => setOpenId(null)}
          onChange={
            onChange &&
            (() => {
              setOpenId(null);
              onChange(open);
            })
          }
        />
      )}
    </section>
  );
}
