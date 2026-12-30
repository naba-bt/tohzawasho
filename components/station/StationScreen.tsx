"use client";

// The kitchen's and the bar's queue (plan 9.2, with the rules of 9.5; laid out by dish since 2026-11-21): three
// columns — New, Preparing, Ready — first come first served. A cook starts DISHES, not tables, so New is a row per
// dish, oldest first, and the same dish still waiting from 2 or more tables, whenever it was ordered, is one BULK
// group with one Start. Preparing shows bulk groups (one Ready for the whole group) and a card per table whose
// dishes each have their own Ready. Ready is a card per table, waiting to be served. The layout lives in
// lib/utils/station-queue.ts. A 5-second Undo instead of "Are you sure", and a card dragged back one column for a
// mistake found later (it keeps its place in the queue: the queue is ordered by when it was ordered). A dish that just
// arrived says so on its own card, with a small red badge (lib/utils/station-arrivals.ts). Live updates come from the
// existing per-business stream; a 10-second refresh runs regardless, so a dropped connection degrades to
// polling instead of an error (rule 8).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowRight, GripVertical, Undo2, Utensils, X } from "lucide-react";
import { useAlarm } from "@/lib/hooks/useAlarm";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { useWakeLock } from "@/lib/hooks/useWakeLock";
import { Elapsed } from "@/components/ui/elapsed";
import ConnectionBanner from "@/components/staff/ConnectionBanner";
import CancelledPanel from "./CancelledPanel";
import ToGoBadge from "@/components/order/ToGoBadge";
import { useRouter } from "next/navigation";
import { advanceLines, moveLinesBack, undoLines, undoMoveBack, type getStationQueue } from "@/lib/actions/station/actions";
import { useCardDrag, type Column } from "./useCardDrag";
import { ACTION_WAIT_MS, attempt, CANT_REFRESH } from "@/lib/client/stale-build";
import { browserNoticeStorage, loadDismissed, saveDismissed } from "@/lib/client/station-notices";
import { answerOrder, readStaff } from "@/lib/client/staff-read";
import { UNDO_MS } from "@/lib/utils/undo-window";
import { billClock } from "@/lib/utils/table-bills";
import type { BackMove, LineMove } from "@/lib/orders/line-moves";
import type { Station, StationCancellation } from "@/lib/orders/service";
import { playNewOrderSound, playRequestSound, primeAudioContext } from "@/lib/utils/notification-sound";
import {
  flattenTickets,
  movesOf,
  newQueue,
  preparingItems,
  readyQueue,
  billLabel,
  splitCancellation,
  tableLabel,
  type BulkGroup,
  type DishRow,
  type QueueLine,
  type TableCard,
} from "@/lib/utils/station-queue";
import { hasArrived, JUST_IN_MS, newBadge, nextArrivals, nextToShow, quantitiesOf, withoutArrivals, withoutExpired, type Arrivals } from "@/lib/utils/station-arrivals";

const REFRESH_MS = 10_000;
// The server enforces this window plus a grace period (lib/utils/undo-window.ts): the button is not just hidden.
// A press is undone by stepping its lines back; a card dragged back is undone by moving them forward again.
// What a dragged card carries: its lines, the column they are in now, and what the Undo bar calls them.
type Carried = { lines: QueueLine[]; status: "pending" | "preparing" | "ready"; label: string };
const STEP = { pending: 0, preparing: 1, ready: 2, new: 0 } as const;
// One column either way: New to Preparing (Start), Preparing to Ready (Ready) or back to New, Ready back to Preparing.
const targetsOf = (status: Carried["status"]): Column[] =>
  status === "pending" ? ["preparing"] : status === "preparing" ? ["new", "ready"] : ["preparing"];
// What a column says while a card is carried over the screen: what dropping it there does.
const dropAction = (column: Column, from: Carried["status"]) =>
  STEP[column] > STEP[from]
    ? { forward: true, title: column === "preparing" ? "Start" : "Ready", release: column === "preparing" ? "Let go to start" : "Let go: ready" }
    : { forward: false, title: `Back to ${column === "new" ? "New" : "Preparing"}`, release: `Let go to move back to ${column === "new" ? "New" : "Preparing"}` };
type UndoState =
  | { kind: "press"; moves: LineMove[]; undoOf: "preparing" | "ready" | "served"; label: string }
  // the Undo of a move back puts back the times the move cleared, so the dish keeps its place (not a new press)
  | { kind: "back"; restore: BackMove[]; from: "preparing" | "ready"; label: string };

// A station has only orders; the other kinds are the owner's (the alarm needs a sound for each).
const ALARM_SOUNDS = { order: playNewOrderSound, request: playRequestSound, call: playRequestSound };

// A table's cancelled dishes are one notice; the time keeps a later cancellation of the same table a new one.
const noticeKey = (c: StationCancellation) => `${c.order_id}|${c.cancelled_at}`;
// Only a notice with a dish that was being made rings: nothing else is on the stove (plan next-party section 10).
const needsStop = (c: StationCancellation) => splitCancellation(c.lines).stop.length > 0;

// How long a dish has waited colours its timer only: grey, then amber from 10 minutes, then red from 15, with a dot, so
// the cook sees what is oldest without reading a number. Every card keeps the same plain grey edge: a coloured outline on
// every late card turned a busy column into a wall of borders.
const URGENCY = {
  fresh: { chip: "text-gray-500", dot: null },
  slow: { chip: "font-semibold text-status-pay-ink", dot: "bg-status-pay-dot" },
  late: { chip: "font-semibold text-status-late-ink", dot: "bg-status-late-dot" },
} as const;
const urgencyOf = (since: string, now: number) => {
  const minutes = (now - new Date(since).getTime()) / 60_000;
  return minutes >= 15 ? URGENCY.late : minutes >= 10 ? URGENCY.slow : URGENCY.fresh;
};
// "Waiting 4:07" while a dish is not ready, "Ready 2:10 ago" once it is: a timer that counts up each second.
const AgeLabel = ({ status, since }: { status: "pending" | "preparing" | "ready"; since: string }) =>
  status === "ready" ? (
    <>
      Ready <Elapsed since={since} /> ago
    </>
  ) : (
    <>
      Waiting <Elapsed since={since} />
    </>
  );
// One reading size for everything that is not the dish (15px, medium): only the dish name is large and bold.
// In Preparing the big timer is still how long the guest has waited (the column is in that order, oldest first, and that
// is what goes amber and red); under it, small, when the dish was started. "Started", not "cooking": tea and suja are
// poured, not cooked.
const StartedAgo = ({ at, now }: { at: string; now: number }) => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  return <span className="text-sm text-gray-500">{minutes < 1 ? "started just now" : `started ${minutes} min ago`}</span>;
};
// When the oldest of these lines was started (a line from before start times were kept counts from its order).
const startedOf = (lines: QueueLine[]) =>
  lines.map((l) => l.preparing_started_at ?? l.placed_at).reduce((a, b) => (a < b ? a : b));
const tableBadge = "text-[0.9375rem] font-medium text-gray-700";
const cardClass = "rounded-xl border border-gray-200 bg-white p-3.5";
// The time a dish has waited: grey, then amber, then red.
const Timer = ({ status, since, now, live = true }: { status: "pending" | "preparing" | "ready"; since: string; now: number; live?: boolean }) => {
  const u = live ? urgencyOf(since, now) : URGENCY.fresh;
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-[0.9375rem] font-medium tabular-nums ${u.chip}`}>
      {u.dot && <span aria-hidden className={`size-2 rounded-full ${u.dot}`} />}
      <AgeLabel status={status} since={since} />
    </span>
  );
};
// How a batch splits between plates here and packs to take away; nothing when it is all eaten here.
const Split = ({ quantity, go }: { quantity: number; go: number }) => {
  if (go === 0) return null;
  if (go === quantity) return <ToGoBadge loud className="mt-2" />;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="inline-flex items-center gap-1.5 text-[0.9375rem] font-medium text-gray-600">
        <Utensils className="size-4" aria-hidden />
        {quantity - go} eat here
      </span>
      <ToGoBadge loud count={go} />
    </div>
  );
};
// Two colours for two meanings: copper starts a dish, espresso (warm near-black) finishes one (Ready, then Served). Amber and red only for a dish that
// waited too long. Every button is solid, so none looks switched off; 44px high, so the dish name, not the button, is still
// the biggest thing on a card.
const button = "h-11 rounded-lg border text-base font-semibold disabled:opacity-40";
const startButton = `${button} border-primary-strong bg-primary-strong text-white active:bg-copper-800`;
const readyButton = `${button} border-serve bg-serve text-white active:bg-serve-strong`;
const servedButton = `${button} border-serve-strong bg-serve-strong text-white active:bg-black`;

// A dish as the cook reads it: "5 × Cheese Momo", then the size smaller and lighter ("Full (10 pcs)"), never brackets in
// brackets. The count in the brand colour, so the eye finds how many first. In the heading face, a little smaller than
// before, with normal spacing: large enough to read across the kitchen, calm enough to read all day.
// The six dots that say "this card can be picked up": a card in Preparing or Ready can be dragged back one column.
// Always the first thing on a card's first line, top left, on every card in every column.
const Grip = () => (
  <GripVertical className="-ml-1 mr-1 inline-block size-4 shrink-0 align-[-0.125em] text-gray-400" aria-label="Can be dragged" />
);
// Something that just arrived, and the only solid red on a card: "New", or "+2 new" on a dish that was already waiting.
const newPill = "inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-status-late-dot px-2.5 text-sm font-semibold tabular-nums text-white";
type Named = Pick<QueueLine, "item_name" | "size_name">;
const dishLabel = (l: Named) => (l.size_name === "Regular" ? l.item_name : `${l.item_name} · ${l.size_name}`);
const Dish = ({ n, line, grip = false }: { n: number; line: Named; grip?: boolean }) => (
  <p className="font-heading text-lg font-semibold leading-snug text-gray-900">
    {grip && <Grip />}
    <span className="mr-1.5 tabular-nums text-primary-ink">{n} ×</span>
    {line.item_name}
    {line.size_name !== "Regular" && <span className="ml-1.5 text-[0.8em] font-medium text-gray-500">{line.size_name}</span>}
  </p>
);

// The kitchen's or the bar's own login shows this screen on its own, with the connection banner and the
// notification switch (the owner works from the table cards on the Orders page instead).
export default function StationScreen({
  station,
  businessId,
}: {
  station: Station;
  businessId: string | null;
}) {
  const router = useRouter();
  const [lines, setLines] = useState<QueueLine[]>([]);
  // Tables whose dishes the owner cancelled in the last few minutes, until a cook taps "Got it". The tap is remembered in
  // this browser, so a reload does not bring the notices back (lib/client/station-notices.ts).
  const [cancelled, setCancelled] = useState<StationCancellation[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(() => loadDismissed(browserNoticeStorage(), businessId, station));
  const seenCancelled = useRef<Set<string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [undo, setUndo] = useState<UndoState | null>(null);
  const [busy, setBusy] = useState(false);
  // What arrives rings once: remember the lines, and how many of each, that this screen has already seen.
  const known = useRef<ReadonlyMap<string, number> | null>(null);
  // The dishes that wear the red "New" badge: until their card is tapped or started, 3 minutes at most.
  const [arrivals, setArrivals] = useState<Arrivals>(() => new Map());
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const board = useRef<HTMLDivElement | null>(null);
  const lastShown = useRef<string | null>(null);

  // The refreshes are not queued (they are not Server Actions), so an older answer can arrive after a newer one.
  const answers = useRef(answerOrder());

  const refresh = useCallback(async () => {
    const mine = answers.current.issue();
    // A plain fetch, not a Server Action: a refresh that hangs must not hold the Start and Ready taps behind it (#128).
    const called = await readStaff<Awaited<ReturnType<typeof getStationQueue>> & { plan?: string | null }>(`/api/staff/station-queue?station=${station}`);
    if (!called.ok) {
      // The server could not be reached or did not answer in time, so what is shown may be old. Say so; the next poll tries again.
      if (answers.current.settle(mine, false)) setError(CANT_REFRESH);
      return;
    }
    if (!answers.current.settle(mine, true)) return;
    const result = called.value;
    if (!result.success) {
      setError(result.error);
      if (result.plan === "none") router.refresh(); // the plan has no kitchen screen any more: on to the login page
      return;
    }
    setError(null);
    setLoaded(true);
    const next = flattenTickets(result.tickets);
    setLines(next);
    const before = known.current;
    known.current = quantitiesOf(next);
    if (next.some((l) => hasArrived(before, l))) playNewOrderSound();
    const readAt = Date.now();
    setArrivals((shown) => nextArrivals(shown, before, next, readAt));
    setCancelled(result.cancelled);
    // a cancellation that arrives while the screen is open rings once, and only when there is a dish to stop; one already
    // there at the first load does not
    const keys = new Set(result.cancelled.filter(needsStop).map(noticeKey));
    if (seenCancelled.current !== null && [...keys].some((k) => !seenCancelled.current!.has(k))) playRequestSound();
    seenCancelled.current = keys;
  }, [station, router]);

  // A new dish rings once. While it still wears its badge and nobody has touched the screen since, it rings again each
  // minute (plan 9.5 rule 5), so a bell missed in an empty kitchen is not lost; any touch says someone is there. The
  // screen stays awake while it is open (rule 6), and catches up the moment the connection returns.
  const waiting = useMemo(() => [...arrivals].map(([id, { at }]) => ({ id: `${id}|${at}`, kind: "order" as const, until: at + JUST_IN_MS })), [arrivals]);
  const alarm = useAlarm(waiting, ALARM_SOUNDS);
  const seen = (ofLines: QueueLine[]) => setArrivals((before) => withoutArrivals(before, ofLines));
  // The badges end on this screen's own clock: with the connection down no read comes to end them.
  useEffect(() => {
    if (arrivals.size === 0) return;
    const clock = setInterval(() => setArrivals((before) => withoutExpired(before, Date.now())), 1_000);
    return () => clearInterval(clock);
  }, [arrivals]);
  useWakeLock();
  useEffect(() => {
    window.addEventListener("online", refresh);
    return () => window.removeEventListener("online", refresh);
  }, [refresh]);

  // First load, the 10-second fallback refresh, and the minute counter on every card.
  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, REFRESH_MS);
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [refresh]);

  useEffect(
    () => () => {
      if (undoTimer.current) clearTimeout(undoTimer.current);
    },
    [],
  );

  // The stream tells us an order changed; the queue is re-read rather than patched, so this screen
  // can never drift from the server.
  useOrderRealtime({
    businessId,
    onInsert: refresh,
    onUpdate: refresh,
    onResync: refresh,
  });

  const showUndo = (state: UndoState) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(state);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  };

  // Start or Ready for exactly the lines a card shows (one dish of a table, or a bulk group across tables).
  const press = async (ofLines: QueueLine[], to: "preparing" | "ready" | "served", label: string) => {
    primeAudioContext();
    setBusy(true);
    const called = await attempt(() => advanceLines({ moves: movesOf(ofLines), to, station }), ACTION_WAIT_MS);
    setBusy(false);
    if (!called.ok) {
      // Old build: the banner says so, and nothing was changed. Otherwise the answer was lost, so the dish may have moved:
      // look again before anyone taps.
      if (!called.stale) {
        setError("We could not confirm that. The screen is checking; look before you tap again.");
        refresh();
      }
      return;
    }
    const result = called.value;
    if (!result.success) {
      setError(result.error);
      refresh();
      return;
    }
    setError(
      result.skipped > 0
        ? `${result.skipped === 1 ? "1 table" : `${result.skipped} tables`} could not be moved just now (already moved on). Tap again for them.`
        : null,
    );
    showUndo({ kind: "press", moves: result.moves, undoOf: to, label: `${label} ${to === "preparing" ? "started" : to === "ready" ? "ready" : "served"}` });
    refresh();
  };

  const closeUndo = () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(null);
  };

  // A card dragged one column back (a dish started or finished by mistake): its lines go back one step, at any time, with
  // an Undo that moves them forward again.
  const moveBack = async (ofLines: QueueLine[], from: "preparing" | "ready", label: string) => {
    setBusy(true);
    const called = await attempt(() => moveLinesBack({ moves: movesOf(ofLines), from, station }), ACTION_WAIT_MS);
    setBusy(false);
    if (!called.ok) {
      if (!called.stale) {
        setError("We could not confirm that. The screen is checking; look before you try again.");
        refresh();
      }
      return;
    }
    const result = called.value;
    if (!result.success) {
      setError(result.error);
      refresh();
      return;
    }
    setError(result.skipped > 0 ? `${result.skipped === 1 ? "1 table" : `${result.skipped} tables`} could not be moved back (already moved on).` : null);
    showUndo({ kind: "back", restore: result.restore, from, label: `${label} back to ${from === "preparing" ? "New" : "Preparing"}` });
    refresh();
  };

  // A card dropped one column back: what it carries is decided while the screen draws, the move happens on the drop.
  const { dropArea, draggable, ghost, dragging, drop } = useCardDrag<Carried>(!busy, (c, column) => {
    if (STEP[column] > STEP[c.status]) press(c.lines, column === "preparing" ? "preparing" : "ready", c.label);
    else if (c.status !== "pending") moveBack(c.lines, c.status, c.label);
  });

  const onUndo = async () => {
    if (!undo) return;
    const current = undo;
    closeUndo();
    if (current.kind === "back") {
      const again = await attempt(() => undoMoveBack({ restore: current.restore, from: current.from, station }), ACTION_WAIT_MS);
      if (again.ok && !again.value.success) setError(again.value.error);
      else if (!again.ok && !again.stale) setError("We could not confirm that. The screen is checking; look before you tap again.");
      refresh();
      return;
    }
    const called = await attempt(() => undoLines({ moves: current.moves, undo_of: current.undoOf, station }), ACTION_WAIT_MS);
    if (!called.ok) {
      if (!called.stale) {
        setError("We could not confirm that. The screen is checking; look before you tap again.");
        refresh();
      }
      return;
    }
    if (!called.value.success) setError(called.value.error);
    else if (called.value.skipped > 0) setError(`${called.value.skipped === 1 ? "1 table" : `${called.value.skipped} tables`} could not be undone (too late, or already moved on).`);
    refresh();
  };

  const newItems = useMemo(() => newQueue(lines), [lines]);
  const preparing = useMemo(() => preparingItems(lines), [lines]);
  const ready = useMemo(() => readyQueue(lines), [lines]);

  const columns = [
    { key: "new", title: "New", accent: "border-t-gray-300", dot: "bg-gray-400", count: newItems.length, empty: "No new orders" },
    { key: "preparing", title: "Preparing", accent: "border-t-primary", dot: "bg-primary", count: preparing.length, empty: "Nothing being made" },
    { key: "ready", title: "Ready", accent: "border-t-serve", dot: "bg-serve", count: ready.length, empty: "Nothing waiting to be served" },
  ] as const;

  const newCards = newItems.filter((item) => newBadge(item.kind === "bulk" ? item.group.lines : item.row.lines, arrivals) !== null).length;
  // New dishes join at the bottom of the column (oldest first), so they can be out of view: each tap brings up the next
  // one, then starts again from the top.
  const showNew = () => {
    const cards = [...(board.current?.querySelectorAll<HTMLElement>('[data-drop="new"] [data-just-in]') ?? [])];
    // What can be seen of the cards, whichever box around them scrolls.
    const view = { top: 0, bottom: window.innerHeight };
    for (let box = cards[0]?.parentElement; box; box = box.parentElement) {
      if (getComputedStyle(box).overflowY === "visible") continue;
      const { top, bottom } = box.getBoundingClientRect();
      view.top = Math.max(view.top, top);
      view.bottom = Math.min(view.bottom, bottom);
    }
    const placed = cards.map((card) => {
      const { top, bottom } = card.getBoundingClientRect();
      return { key: card.dataset.justIn ?? "", top, bottom, card };
    });
    const next = nextToShow(placed, view, lastShown.current);
    if (!next) return;
    lastShown.current = next.key;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // A card too tall to fit starts at its top, where its dish and its badge are.
    const tall = next.bottom - next.top > view.bottom - view.top;
    placed.find((p) => p.key === next.key)?.card.scrollIntoView({ block: tall ? "start" : "center", behavior: calm ? "auto" : "smooth" });
  };

  const note = (text: string | null, className: string) => (text ? <p className={className}>“{text}”</p> : null);

  // Every card can be dragged: no text selection or phone menu on a long press, and faded while it is carried.
  const dragClass = (key: string) =>
    `cursor-grab select-none [-webkit-touch-callout:none] active:cursor-grabbing ${dragging === key ? "opacity-40" : ""}`;
  const carry = (key: string, lines: QueueLine[], status: Carried["status"], label: string, ghostLabel = label) =>
    draggable(key, targetsOf(status), ghostLabel, { lines, status, label });

  const rowLabel = (row: DishRow) => `${row.quantity} × ${dishLabel(row.first)} (${billLabel(row.table_number, row.bill_since)})`;
  // One dish of one table: in New with Start, in Preparing with Ready.
  const dishCard = (row: DishRow, status: "pending" | "preparing" = "pending") => {
    const badge = newBadge(row.lines, arrivals);
    return (
    <article
      key={row.key}
      data-just-in={badge ? row.key : undefined}
      {...carry(row.key, row.lines, status, `${row.quantity} × ${dishLabel(row.first)} (${billLabel(row.table_number, row.bill_since)})`, `${row.quantity} × ${dishLabel(row.first)}`)}
      onClick={() => seen(row.lines)}
      className={`${cardClass} ${dragClass(row.key)}`}
    >
      <div className="flex items-start justify-between gap-2">
        <Dish n={row.quantity} line={row.first} grip />
        {badge && <span className={newPill}>{badge}</span>}
      </div>
      {row.first.to_go && <ToGoBadge loud className="mt-2" />}
      {note(row.first.note, "mt-1 text-base text-primary-ink")}
      {note(row.special_note, "mt-2 rounded-md bg-copper-50 px-2 py-1 text-base text-primary-ink")}
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <span className={tableBadge}>{row.kind === "takeaway" ? row.table_number : `Table ${row.table_number}`}</span>
        <span className="flex flex-col items-end">
          <Timer status="pending" since={row.since} now={now} />
          {status === "preparing" && <StartedAgo at={startedOf(row.lines)} now={now} />}
        </span>
      </div>
      {status === "pending" ? (
        <button disabled={busy} onClick={() => press(row.lines, "preparing", rowLabel(row))} className={`mt-3 w-full ${startButton}`}>
          Start
        </button>
      ) : (
        <button disabled={busy} onClick={() => press(row.lines, "ready", rowLabel(row))} className={`mt-3 w-full ${readyButton}`}>
          Ready
        </button>
      )}
    </article>
    );
  };

  const bulkCard = (group: BulkGroup, to: "preparing" | "ready") => {
    const badge = newBadge(group.lines, arrivals);
    // On a group that grew, the tables that joined are named as new too: the badge says how many, this says for whom.
    const joined = new Set(badge && badge !== "New" ? group.lines.filter((l) => arrivals.has(l.id)).map((l) => l.order_id) : []);
    return (
    <article
      key={group.key}
      data-just-in={badge ? group.key : undefined}
      {...carry(group.key, group.lines, to === "preparing" ? "pending" : "preparing", `${group.quantity} × ${dishLabel(group.first)}`)}
      onClick={() => seen(group.lines)}
      className={`${cardClass} ${dragClass(group.key)}`}
    >
      <div className="flex items-start justify-between gap-2">
        <Dish n={group.quantity} line={group.first} grip />
        {badge && <span className={newPill}>{badge}</span>}
      </div>
      <Split quantity={group.quantity} go={group.go} />
      {note(group.first.note, "mt-1 text-base text-primary-ink")}
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <span className="text-[0.9375rem] font-medium text-gray-600">
          <span className="font-semibold text-copper-900">Bulk</span> · {group.tables.length} orders
        </span>
        <span className="flex flex-col items-end">
          <Timer status="pending" since={group.since} now={now} />
          {to === "ready" && <StartedAgo at={startedOf(group.lines)} now={now} />}
        </span>
      </div>
      {/* Which table wants how many; a table's own instruction ("no chilli for this table") stays next to its count. Which of
          them is takeaway is said once, above; the Ready card says it again per table, where it is handed over. */}
      <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 border-t border-gray-100 pt-2.5">
        {group.tables.map((t) => (
          <li key={t.order_id} className={`text-[0.9375rem] text-gray-700 ${t.notes.length > 0 ? "basis-full" : ""}`}>
            <span className="font-semibold text-gray-900">{tableLabel(t.table_number)}</span>
            {billClock(t.bill_since) && <span className="text-gray-500"> · {billClock(t.bill_since)}</span>}
            <span className="ml-1 font-medium tabular-nums">×{t.quantity}</span>
            {joined.has(t.order_id) && <span className="ml-1 font-semibold text-status-late-dot">new</span>}
            {t.notes.map((n) => (
              <p key={n} className="mt-1 rounded-md bg-copper-50 px-2 py-1 text-base text-primary-ink">
                “{n}”
              </p>
            ))}
          </li>
        ))}
      </ul>
      <button
        disabled={busy}
        onClick={() => press(group.lines, to, `${group.quantity} × ${dishLabel(group.first)}`)}
        className={`mt-3 w-full ${to === "preparing" ? startButton : readyButton}`}
      >
        {to === "preparing" ? `Start all ${group.quantity}` : `Ready, all ${group.quantity}`}
      </button>
    </article>
    );
  };

  // A table's card in Ready: one Served for the whole card. The station hands its own plates over, but never a
  // takeaway, which the owner or a waiter hands over (they can still do it from the table's card on the Orders page).
  const tableCard = (card: TableCard) => {
    const status = "ready" as const;
    const cardKey = `${status}|${card.order_id}`;
    const cardLines = card.rows.flatMap((row) => row.lines);
    return (
    <article
      key={card.order_id}
      {...carry(cardKey, cardLines, status, `All of ${billLabel(card.table_number, card.bill_since)}`)}
      className={`${cardClass} ${dragClass(cardKey)}`}
    >
      <header className="mb-2 flex items-center justify-between gap-2">
        <span className={`shrink-0 whitespace-nowrap ${tableBadge}`}>
          <Grip />
          {card.kind === "takeaway" ? card.table_number : `Table ${card.table_number}`}
        </span>
        <Timer status={status} since={card.since} now={now} live={false} />
      </header>
      {note(card.special_note, "mb-1 rounded bg-copper-50 px-2 py-1 text-sm text-primary-ink")}
      <ul className="divide-y">
        {card.rows.map((row) => (
          <li
            key={row.key}
            {...(card.rows.length > 1 &&
              carry(row.key, row.lines, status, `${row.quantity} × ${dishLabel(row.first)} (${billLabel(row.table_number, row.bill_since)})`, `${row.quantity} × ${dishLabel(row.first)}`))}
            className={`flex items-center justify-between gap-2 py-1.5 ${dragging === row.key ? "opacity-40" : ""}`}
          >
            <div className="min-w-0">
              <Dish n={row.quantity} line={row.first} />
              {row.first.to_go && <ToGoBadge loud className="mt-1.5" />}
              {note(row.first.note, "text-base text-primary-ink")}
            </div>
          </li>
        ))}
      </ul>
      {card.kind === "takeaway" && (
        <p className="mt-2 flex items-center gap-2 border-t pt-2 text-sm font-medium text-serve">
          <span aria-hidden className="size-2 rounded-full bg-serve" />
          Waiting to be handed over
        </p>
      )}
      {card.kind !== "takeaway" && (
        <button
          disabled={busy}
          onClick={() => press(card.rows.flatMap((row) => row.lines), "served", billLabel(card.table_number, card.bill_since))}
          className={`mt-2 w-full ${servedButton}`}
        >
          Served
        </button>
      )}
    </article>
    );
  };

  return (
    <div ref={board} className="flex h-full min-h-0 flex-col p-3 sm:p-4" onClick={primeAudioContext} onPointerDownCapture={alarm.acknowledgeAll}>
      {/* The page's name is in the top bar above; this row only appears when there is something to say. */}
      <div className={error ? "mb-3 flex items-center justify-between gap-3" : ""}>
        <h1 className="sr-only">{station} orders</h1>
        {error && (
          <p role="alert" className="rounded bg-copper-100 px-3 py-1 text-sm text-primary-ink">
            {error}
          </p>
        )}
      </div>

      <ConnectionBanner />

      {/* Screen readers hear what arrived; the badges say it to everyone else. */}
      <p role="status" className="sr-only">
        {newCards > 0 ? `${newCards} new ${newCards === 1 ? "dish" : "dishes"}` : ""}
      </p>

      <CancelledPanel
        notices={cancelled.filter((c) => !dismissed.has(noticeKey(c)))}
        onGotIt={() => {
          const keys = cancelled.map(noticeKey);
          saveDismissed(browserNoticeStorage(), businessId, station, keys);
          setDismissed((prev) => new Set([...prev, ...keys]));
        }}
      />

      <div
        ref={dropArea}
        className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1fr)] md:overflow-hidden"
      >
        {columns.map((col) => {
          const dropHere = drop?.targets.includes(col.key) ?? false;
          const over = drop?.over === col.key;
          const action = dropHere ? dropAction(col.key, drop!.payload.status) : null;
          return (
          <section
            key={col.key}
            data-drop={col.key}
            className={`relative flex min-h-0 flex-col rounded-xl border border-t-[3px] bg-gray-50 transition-opacity ${col.accent} ${drop && !dropHere ? "opacity-40" : ""}`}
          >
            {/* While a card is carried: the whole column it can land on is one big target, the others fade. */}
            {action && (
              <div
                className={`pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-start gap-3 pt-[18%] rounded-xl border-[3px] border-dashed px-6 text-center transition-colors ${
                  over ? "border-primary bg-copper-100" : "border-primary/50 bg-white"
                }`}
              >
                <span className={`flex size-16 items-center justify-center rounded-full ${over ? "bg-primary-strong text-white" : "bg-copper-50 text-primary-ink"}`}>
                  {action.forward ? <ArrowRight className="size-8" aria-hidden /> : <Undo2 className="size-8" aria-hidden />}
                </span>
                <p className="text-2xl font-semibold text-copper-900">{over ? action.release : action.title}</p>
                <p className="text-[0.9375rem] text-gray-600">It keeps its place in the queue.</p>
              </div>
            )}
            <h2 className="flex items-center justify-between px-3 py-2.5 text-base font-semibold text-gray-800">
              <span className="flex items-center gap-2">
                <span aria-hidden className={`size-2.5 rounded-full ${col.dot}`} />
                {col.title}
                {col.key === "new" && newCards > 0 && (
                  <button type="button" onClick={showNew} aria-label={`Show the ${newCards} new`} className="-my-2.5 flex h-11 items-center px-1">
                    <span className={newPill}>
                      {newCards} new
                      <ArrowDown className="size-3.5" aria-hidden />
                    </span>
                  </button>
                )}
              </span>
              <span className={`text-base font-semibold tabular-nums ${col.count > 0 && col.key === "new" ? "text-primary-ink" : "text-gray-500"}`}>
                {col.count}
              </span>
            </h2>
            <div className="flex flex-col gap-2.5 overflow-y-auto px-2.5 pb-2.5">
              {loaded && col.count === 0 && <p className="px-2 py-10 text-center text-sm text-gray-500">{col.empty}</p>}
              {col.key === "new" && newItems.map((item) => (item.kind === "bulk" ? bulkCard(item.group, "preparing") : dishCard(item.row)))}
              {col.key === "preparing" && (
                <>
                  {preparing.map((item) => (item.kind === "bulk" ? bulkCard(item.group, "ready") : dishCard(item.row, "preparing")))}
                </>
              )}
              {col.key === "ready" && ready.map((card) => tableCard(card))}
            </div>
          </section>
          );
        })}
      </div>
      {ghost}

      {/* What just happened, an Undo for 5 seconds, and an X to put the bar away at once. */}
      {undo && (
        <div className="fixed inset-x-0 bottom-4 z-50 flex justify-center px-3">
          <div role="status" className="flex items-center gap-3 rounded-full bg-gray-900 py-1.5 pl-5 pr-1.5 text-white shadow-lg">
            <span className="text-base">{undo.label}</span>
            <button onClick={onUndo} className="h-11 rounded-full bg-white px-6 text-base font-semibold text-gray-900 active:bg-gray-200">
              Undo
            </button>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={closeUndo}
              className="flex size-11 shrink-0 items-center justify-center rounded-full text-white/70 active:bg-white/15"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
