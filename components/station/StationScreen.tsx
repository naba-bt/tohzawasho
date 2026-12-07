"use client";

// The kitchen's and the bar's queue (plan 9.2, with the rules of 9.5; laid out by dish since 2026-11-21): three
// columns — New, Preparing, Ready — first come first served. A cook starts DISHES, not tables, so New is a row per
// dish, oldest first, and the same dish still waiting from 2 or more tables, whenever it was ordered, is one BULK
// group with one Start. Preparing shows bulk groups (one Ready for the whole group) and a card per table whose
// dishes each have their own Ready. Ready is a card per table, waiting to be served. The layout lives in
// lib/utils/station-queue.ts. A 10-second Undo instead of "Are you sure". Live updates come from the existing
// per-business stream; a 10-second refresh runs regardless, so a dropped connection degrades to polling instead
// of an error (rule 8).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAlarm } from "@/lib/hooks/useAlarm";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { useWakeLock } from "@/lib/hooks/useWakeLock";
import { Elapsed } from "@/components/ui/elapsed";
import ConnectionBanner from "@/components/staff/ConnectionBanner";
import CancelledPanel from "./CancelledPanel";
import ToGoBadge from "@/components/order/ToGoBadge";
import { advanceLines, undoLines, type getStationQueue } from "@/lib/actions/station/actions";
import { ACTION_WAIT_MS, attempt, CANT_REFRESH } from "@/lib/client/stale-build";
import { browserNoticeStorage, loadDismissed, saveDismissed } from "@/lib/client/station-notices";
import { answerOrder, readStaff } from "@/lib/client/staff-read";
import { UNDO_MS } from "@/lib/utils/undo-window";
import type { LineMove } from "@/lib/orders/line-moves";
import type { Station, StationCancellation } from "@/lib/orders/service";
import { playNewOrderSound, playRequestSound, primeAudioContext } from "@/lib/utils/notification-sound";
import {
  dishName,
  flattenTickets,
  movesOf,
  newQueue,
  preparingQueue,
  readyQueue,
  billLabel,
  splitCancellation,
  type BulkGroup,
  type DishRow,
  type QueueLine,
  type TableCard,
} from "@/lib/utils/station-queue";

const REFRESH_MS = 10_000;
// The server enforces this window plus a grace period (lib/utils/undo-window.ts): the button is not just hidden.

type UndoState = { moves: LineMove[]; undoOf: "preparing" | "ready" | "served"; label: string };

// The alarm follows the waiting LINES, not the card: tapping a card acknowledges the lines it has now, so a
// second round of the same dish is new to tap.
const waitingIds = (lines: QueueLine[]) => lines.filter((l) => l.status === "pending").map((l) => l.id);
// A station has only orders; the other kinds are the owner's (the alarm needs a sound for each).
const ALARM_SOUNDS = { order: playNewOrderSound, request: playRequestSound, call: playRequestSound };

// A table's cancelled dishes are one notice; the time keeps a later cancellation of the same table a new one.
const noticeKey = (c: StationCancellation) => `${c.order_id}|${c.cancelled_at}`;
// Only a notice with a dish that was being made rings: nothing else is on the stove (plan next-party section 10).
const needsStop = (c: StationCancellation) => splitCancellation(c.lines).stop.length > 0;

// How long a dish has waited sets how loud its card is: calm, then amber from 10 minutes, then red from 15, so the
// cook sees what is oldest without reading a number.
const URGENCY = {
  fresh: { edge: "border-l-gray-200", time: "text-gray-500" },
  slow: { edge: "border-l-amber-500", time: "font-semibold text-amber-700" },
  late: { edge: "border-l-red-600", time: "font-semibold text-red-700" },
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
const tableBadge = "rounded-md bg-gray-100 px-2 py-0.5 text-sm font-bold text-gray-800";

// "2 x" in the brand colour ahead of the dish: the cook scans for what to make and how many.
const Qty = ({ n }: { n: number }) => <span className="mr-2 tabular-nums text-primary-ink">{n} ×</span>;

const tablesText = (group: BulkGroup) => group.tables.map((t) => `${billLabel(t.table_number, t.bill_since)} ×${t.quantity}`).join(", ");

// The kitchen's or the bar's own login shows this screen on its own, with the connection banner and the
// notification switch (the owner works from the table cards on the Orders page instead).
export default function StationScreen({
  station,
  businessId,
}: {
  station: Station;
  businessId: string | null;
}) {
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
  // New pending lines ring once: remember which line ids this screen has already seen.
  const seenLineIds = useRef<Set<string> | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The refreshes are not queued (they are not Server Actions), so an older answer can arrive after a newer one.
  const answers = useRef(answerOrder());

  const refresh = useCallback(async () => {
    const mine = answers.current.issue();
    // A plain fetch, not a Server Action: a refresh that hangs must not hold the Start and Ready taps behind it (#128).
    const called = await readStaff<Awaited<ReturnType<typeof getStationQueue>>>(`/api/staff/station-queue?station=${station}`);
    if (!called.ok) {
      // The server could not be reached or did not answer in time, so what is shown may be old. Say so; the next poll tries again.
      if (answers.current.settle(mine, false)) setError(CANT_REFRESH);
      return;
    }
    if (!answers.current.settle(mine, true)) return;
    const result = called.value;
    if (!result.success) {
      setError(result.error);
      return;
    }
    setError(null);
    setLoaded(true);
    const next = flattenTickets(result.tickets);
    setLines(next);
    if (seenLineIds.current !== null) {
      const fresh = next.some((l) => l.status === "pending" && !seenLineIds.current!.has(l.id));
      if (fresh) playNewOrderSound();
    }
    seenLineIds.current = new Set(next.map((l) => l.id));
    setCancelled(result.cancelled);
    // a cancellation that arrives while the screen is open rings once, and only when there is a dish to stop; one already
    // there at the first load does not
    const keys = new Set(result.cancelled.filter(needsStop).map(noticeKey));
    if (seenCancelled.current !== null && [...keys].some((k) => !seenCancelled.current!.has(k))) playRequestSound();
    seenCancelled.current = keys;
  }, [station]);

  // New dishes ring again every 60 seconds until someone taps them (plan 9.5 rule 5). The screen stays awake
  // while it is open (rule 6), and catches up the moment the connection returns.
  const waiting = useMemo(() => waitingIds(lines).map((id) => ({ id, kind: "order" as const })), [lines]);
  const alarm = useAlarm(waiting, ALARM_SOUNDS);
  const unheard = useMemo(() => new Set(alarm.unacknowledged.map((i) => i.id)), [alarm.unacknowledged]);
  const isUnheard = (ofLines: QueueLine[]) => waitingIds(ofLines).some((id) => unheard.has(id));
  const unheardTables = new Set(lines.filter((l) => l.status === "pending" && unheard.has(l.id)).map((l) => l.order_id)).size;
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
    showUndo({ moves: result.moves, undoOf: to, label: `${label} ${to === "preparing" ? "started" : to === "ready" ? "ready" : "served"}` });
    refresh();
  };

  const onUndo = async () => {
    if (!undo) return;
    const current = undo;
    setUndo(null);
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
  const preparing = useMemo(() => preparingQueue(lines), [lines]);
  const ready = useMemo(() => readyQueue(lines), [lines]);

  const columns = [
    { key: "new", title: "New", accent: "border-t-primary", count: newItems.length, empty: "No new orders" },
    { key: "preparing", title: "Preparing", accent: "border-t-gray-400", count: preparing.bulk.length + preparing.tables.length, empty: "Nothing being made" },
    { key: "ready", title: "Ready", accent: "border-t-copper-900", count: ready.length, empty: "Nothing waiting to be served" },
  ] as const;

  const note = (text: string | null, className: string) => (text ? <p className={className}>“{text}”</p> : null);

  const dishCard = (row: DishRow) => (
    <article
      key={row.key}
      onClick={() => alarm.acknowledge(...waitingIds(row.lines))}
      className={`rounded-lg border border-l-4 bg-white p-3 shadow-sm ${urgencyOf(row.since, now).edge} ${isUnheard(row.lines) ? "ring-2 ring-primary" : ""}`}
    >
      <header className="mb-2 flex items-center justify-between">
        <span className={tableBadge}>{row.kind === "takeaway" ? row.table_number : `Table ${row.table_number}`}</span>
        <span className={`text-sm tabular-nums ${urgencyOf(row.since, now).time}`}><AgeLabel status="pending" since={row.since} /></span>
      </header>
      <p className="text-2xl font-bold leading-tight">
        <Qty n={row.quantity} />
        {dishName(row.first)}
      </p>
      {row.first.to_go && <ToGoBadge loud className="mt-1" />}
      {note(row.first.note, "text-sm text-primary-ink")}
      {note(row.special_note, "mt-1 rounded bg-copper-50 px-2 py-1 text-sm text-primary-ink")}
      <button
        disabled={busy}
        onClick={() => press(row.lines, "preparing", `${row.quantity} × ${dishName(row.first)} (${billLabel(row.table_number, row.bill_since)})`)}
        className="mt-2 h-14 w-full rounded-lg bg-primary text-lg font-semibold text-text active:bg-copper-600 disabled:opacity-40"
      >
        Start
      </button>
    </article>
  );

  const bulkCard = (group: BulkGroup, to: "preparing" | "ready") => (
    <article
      key={group.key}
      onClick={() => alarm.acknowledge(...waitingIds(group.lines))}
      className={`rounded-lg border-2 border-l-4 bg-white p-3 shadow-sm ${
        isUnheard(group.lines) ? "ring-2 ring-primary " : ""
      }${to === "preparing" ? "border-copper-200" : "border-copper-900/40"} ${urgencyOf(group.since, now).edge}`}
    >
      <header className="mb-1 flex items-center justify-between">
        <span className="rounded bg-copper-100 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-primary-ink">
          Bulk
        </span>
        <span className={`text-sm tabular-nums ${urgencyOf(group.since, now).time}`}><AgeLabel status={to === "preparing" ? "pending" : "preparing"} since={group.since} /></span>
      </header>
      <p className="text-2xl font-bold leading-tight">
        <Qty n={group.quantity} />
        {dishName(group.first)}
      </p>
      {group.first.to_go && <ToGoBadge loud className="mt-1" />}
      {note(group.first.note, "text-sm text-primary-ink")}
      {group.tables.some((t) => t.notes.length > 0) ? (
        // A table's own instruction ("no chilli for this table") must stay next to that table's quantity.
        <ul className="mt-1 space-y-1 text-sm text-gray-600">
          {group.tables.map((t) => (
            <li key={t.order_id}>
              {billLabel(t.table_number, t.bill_since)} ×{t.quantity}
              {t.notes.map((n) => (
                <p key={n} className="mt-0.5 rounded bg-copper-50 px-2 py-1 text-sm text-primary-ink">
                  “{n}”
                </p>
              ))}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-gray-600">{tablesText(group)}</p>
      )}
      <button
        disabled={busy}
        onClick={() =>
          press(group.lines, to, `${group.quantity} × ${dishName(group.first)}`)
        }
        className={`mt-2 h-14 w-full rounded-lg text-lg font-semibold disabled:opacity-40 ${
          to === "preparing" ? "bg-primary text-text active:bg-copper-600" : "bg-copper-900 text-white active:bg-copper-950"
        }`}
      >
        {to === "preparing" ? `Start all ${group.quantity}` : `Ready, all ${group.quantity}`}
      </button>
    </article>
  );

  // A table's card in Preparing (each dish has its own Ready) and in Ready (one Served for the whole card: the
  // station hands its own plates over, but never a takeaway, which the owner or a waiter hands over; the owner or a waiter can still do it from the table's card on the Orders page).
  const tableCard = (card: TableCard, status: "preparing" | "ready") => (
    <article
      key={card.order_id}
      className={`rounded-lg border border-l-4 bg-white p-3 shadow-sm ${status === "preparing" ? urgencyOf(card.since, now).edge : "border-l-copper-900"}`}
    >
      <header className="mb-2 flex items-center justify-between">
        <span className={tableBadge}>{card.kind === "takeaway" ? card.table_number : `Table ${card.table_number}`}</span>
        <span className={`text-sm tabular-nums ${status === "preparing" ? urgencyOf(card.since, now).time : "text-gray-500"}`}>
          <AgeLabel status={status} since={card.since} />
        </span>
      </header>
      {note(card.special_note, "mb-1 rounded bg-copper-50 px-2 py-1 text-sm text-primary-ink")}
      <ul className="divide-y">
        {card.rows.map((row) => (
          <li key={row.key} className="flex items-center justify-between gap-2 py-1.5">
            <div className="min-w-0">
              <p className="text-lg font-semibold leading-snug">
                <Qty n={row.quantity} />
                {dishName(row.first)}
              </p>
              {row.first.to_go && <ToGoBadge loud className="mt-1" />}
              {note(row.first.note, "text-sm text-primary-ink")}
            </div>
            {status === "preparing" && (
              <button
                disabled={busy}
                onClick={() => press(row.lines, "ready", `${row.quantity} × ${dishName(row.first)} (${billLabel(row.table_number, row.bill_since)})`)}
                className="h-12 shrink-0 rounded-lg bg-copper-900 px-5 font-semibold text-white active:bg-copper-950 disabled:opacity-40"
              >
                Ready
              </button>
            )}
          </li>
        ))}
      </ul>
      {status === "preparing" && card.rows.length > 1 && (
        <button
          disabled={busy}
          onClick={() => press(card.rows.flatMap((row) => row.lines), "ready", `All of ${billLabel(card.table_number, card.bill_since)}`)}
          className="mt-2 h-12 w-full rounded-lg border-2 border-copper-900 text-base font-semibold text-copper-900 active:bg-copper-50 disabled:opacity-40"
        >
          All ready
        </button>
      )}
      {status === "ready" && card.kind === "takeaway" && (
        <p className="mt-2 flex items-center gap-2 border-t pt-2 text-sm font-medium text-copper-900">
          <span aria-hidden className="size-2 rounded-full bg-copper-900" />
          Waiting to be handed over
        </p>
      )}
      {status === "ready" && card.kind !== "takeaway" && (
        <button
          disabled={busy}
          onClick={() => press(card.rows.flatMap((row) => row.lines), "served", billLabel(card.table_number, card.bill_since))}
          className="mt-2 h-12 w-full rounded-lg bg-copper-900 text-base font-semibold text-white active:bg-copper-950 disabled:opacity-40"
        >
          Served
        </button>
      )}
    </article>
  );

  return (
    <div className="flex h-full min-h-0 flex-col p-3 sm:p-4" onClick={primeAudioContext}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold capitalize">{station} orders</h1>
        {error && (
          <p role="alert" className="rounded bg-copper-100 px-3 py-1 text-sm text-primary-ink">
            {error}
          </p>
        )}
      </div>

      <ConnectionBanner />

      {unheardTables > 0 && (
        <div
          role="status"
          className="mb-3 flex items-center justify-between gap-3 rounded-lg bg-copper-100 px-3 py-2 text-copper-900"
        >
          <span className="font-semibold">
            {unheardTables} new {unheardTables === 1 ? "order" : "orders"}. The bell rings again until you tap.
          </span>
          <button
            onClick={alarm.acknowledgeAll}
            className="h-12 shrink-0 rounded-lg bg-primary-strong px-5 font-semibold text-white active:bg-copper-800"
          >
            Got it
          </button>
        </div>
      )}

      <CancelledPanel
        notices={cancelled.filter((c) => !dismissed.has(noticeKey(c)))}
        onGotIt={() => {
          const keys = cancelled.map(noticeKey);
          saveDismissed(browserNoticeStorage(), businessId, station, keys);
          setDismissed((prev) => new Set([...prev, ...keys]));
        }}
      />

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1fr)] md:overflow-visible">
        {columns.map((col) => (
          <section key={col.key} className={`flex min-h-0 flex-col rounded-lg border border-t-4 bg-gray-50 ${col.accent}`}>
            <h2 className="flex items-baseline justify-between px-3 py-2 text-sm font-semibold uppercase tracking-wide text-gray-600">
              {col.title}
              <span
                className={`min-w-7 rounded-full px-2 py-0.5 text-center text-sm tabular-nums ${
                  col.count > 0 && col.key === "new" ? "bg-primary text-text" : "bg-white text-gray-800 ring-1 ring-gray-200"
                }`}
              >
                {col.count}
              </span>
            </h2>
            <div className="flex flex-col gap-2 overflow-y-auto px-2 pb-2">
              {loaded && col.count === 0 && <p className="px-2 py-10 text-center text-sm text-gray-500">{col.empty}</p>}
              {col.key === "new" && newItems.map((item) => (item.kind === "bulk" ? bulkCard(item.group, "preparing") : dishCard(item.row)))}
              {col.key === "preparing" && (
                <>
                  {preparing.bulk.map((group) => bulkCard(group, "ready"))}
                  {preparing.tables.map((card) => tableCard(card, "preparing"))}
                </>
              )}
              {col.key === "ready" && ready.map((card) => tableCard(card, "ready"))}
            </div>
          </section>
        ))}
      </div>

      {undo && (
        <div className="fixed inset-x-0 bottom-4 z-50 flex justify-center">
          <div className="flex items-center gap-3 rounded-full bg-gray-900 px-4 py-2 text-white shadow-lg">
            <span className="text-sm">{undo.label}</span>
            <button onClick={onUndo} className="rounded-full bg-white px-4 py-1 text-sm font-semibold text-gray-900">
              Undo
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
