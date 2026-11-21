"use client";

// The kitchen's and the bar's queue (plan 9.2, with the rules of 9.5; laid out by dish since 2026-11-21): three
// columns — New, Preparing, Ready — first come first served. A cook starts DISHES, not tables, so New is a row per
// dish, oldest first, and the same dish waiting from 2 or more tables inside one collection window is one BULK
// group with one Start. Preparing shows bulk groups (one Ready for the whole group) and a card per table whose
// dishes each have their own Ready. Ready is a card per table with the owner's Serve button (the kitchen and bar
// only see "Waiting to be served"). The layout lives in
// lib/utils/station-queue.ts. A 10-second Undo instead of "Are you sure". Live updates come from the existing
// per-business stream; a 10-second refresh runs regardless, so a dropped connection degrades to polling instead
// of an error (rule 8).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAlarm } from "@/lib/hooks/useAlarm";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { useWakeLock } from "@/lib/hooks/useWakeLock";
import ConnectionBanner from "@/components/staff/ConnectionBanner";
import PushToggle from "@/components/staff/PushToggle";
import { advanceLines, getStationQueue, serveTable, undoLines, undoServe } from "@/lib/actions/station/actions";
import type { LineMove } from "@/lib/orders/line-moves";
import type { Station } from "@/lib/orders/service";
import { playNewOrderSound, playRequestSound, primeAudioContext } from "@/lib/utils/notification-sound";
import {
  ageText,
  dishName,
  flattenTickets,
  movesOf,
  newQueue,
  preparingQueue,
  readyQueue,
  tableLabel,
  type BulkGroup,
  type DishRow,
  type QueueLine,
  type TableCard,
} from "@/lib/utils/station-queue";

const REFRESH_MS = 10_000;
const UNDO_MS = 10_000;

// "served" is the owner's Serve on a Ready card; the others are the station's Start and Ready.
type UndoState = { moves: LineMove[]; undoOf: "preparing" | "ready" | "served"; label: string };

// The alarm follows the waiting LINES, not the card: tapping a card acknowledges the lines it has now, so a
// second round of the same dish is new to tap.
const waitingIds = (lines: QueueLine[]) => lines.filter((l) => l.status === "pending").map((l) => l.id);
// A station has only orders; the other kinds are the owner's (the alarm needs a sound for each).
const ALARM_SOUNDS = { order: playNewOrderSound, request: playRequestSound };

const tablesText = (group: BulkGroup) => group.tables.map((t) => `${tableLabel(t.table_number)} ×${t.quantity}`).join(", ");

export default function StationScreen({
  station,
  businessId,
  standalone = false,
}: {
  station: Station;
  businessId: string | null;
  // A kitchen or bar login sees this screen on its own and gets the connection banner and the notification
  // switch here. The owner's page already shows both above the stations, so inside it they are not repeated.
  // The owner (not standalone) also serves from the Ready column; the kitchen and bar only make the food.
  standalone?: boolean;
}) {
  const canServe = !standalone;
  const [lines, setLines] = useState<QueueLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [undo, setUndo] = useState<UndoState | null>(null);
  const [busy, setBusy] = useState(false);
  // 0 = the owner has not turned the grouping window on: no groups, no second bell.
  const [windowMinutes, setWindowMinutes] = useState(0);

  // An announcement can reach this screen more than once (delivery is at least once): the event id says
  // whether it was already heard, so a closed window rings once however many times it is delivered.
  const heardEvents = useRef<Set<string>>(new Set());

  // New pending lines ring once: remember which line ids this screen has already seen.
  const seenLineIds = useRef<Set<string> | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    const result = await getStationQueue(station);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setError(null);
    setLoaded(true);
    const next = flattenTickets(result.tickets);
    setLines(next);
    setWindowMinutes(result.windowMinutes);
    if (seenLineIds.current !== null) {
      const fresh = next.some((l) => l.status === "pending" && !seenLineIds.current!.has(l.id));
      if (fresh) playNewOrderSound();
    }
    seenLineIds.current = new Set(next.map((l) => l.id));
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
    onStation: (event) => {
      if (event.station && event.station !== station) return;
      if (heardEvents.current.has(event.id)) return;
      heardEvents.current.add(event.id);
      if (heardEvents.current.size > 500) heardEvents.current.delete(heardEvents.current.values().next().value as string);
      if (event.kind === "batch_ready" && windowMinutes > 0) {
        playNewOrderSound();
        refresh();
      }
    },
  });

  const showUndo = (state: UndoState) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(state);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  };

  // Start or Ready for exactly the lines a card shows (one dish of a table, or a bulk group across tables).
  const press = async (ofLines: QueueLine[], to: "preparing" | "ready", label: string) => {
    primeAudioContext();
    setBusy(true);
    const result = await advanceLines({ moves: movesOf(ofLines), to, station });
    setBusy(false);
    if (!result.success) {
      setError(result.error);
      refresh();
      return;
    }
    setError(
      result.skipped > 0
        ? `${result.skipped === 1 ? "1 table" : `${result.skipped} tables`} could not be moved just now (already moved, or just sent). Tap again for them.`
        : null,
    );
    showUndo({ moves: result.moves, undoOf: to, label: `${label} ${to === "preparing" ? "started" : "ready"}` });
    refresh();
  };

  // Serve for exactly the ready dishes a table's card shows: they leave the screen as served.
  const serve = async (card: TableCard) => {
    primeAudioContext();
    setBusy(true);
    const lineIds = card.rows.flatMap((row) => row.lines.map((l) => l.id));
    const result = await serveTable({ order_id: card.order_id, line_ids: lineIds });
    setBusy(false);
    if (!result.success) {
      setError(result.error);
      refresh();
      return;
    }
    setError(null);
    showUndo({ moves: [{ orderId: card.order_id, lineIds: result.movedLineIds }], undoOf: "served", label: `Table ${card.table_number} served` });
    refresh();
  };

  const onUndo = async () => {
    if (!undo) return;
    const current = undo;
    setUndo(null);
    let failed: string | null = null;
    if (current.undoOf === "served") {
      for (const move of current.moves) {
        const result = await undoServe({ order_id: move.orderId, line_ids: move.lineIds });
        if (!result.success) failed = result.error;
      }
    } else {
      const result = await undoLines({ moves: current.moves, undo_of: current.undoOf, station });
      if (!result.success) failed = result.error;
    }
    if (failed) setError(failed);
    refresh();
  };

  const newItems = useMemo(() => newQueue(lines), [lines]);
  const preparing = useMemo(() => preparingQueue(lines), [lines]);
  const ready = useMemo(() => readyQueue(lines), [lines]);

  const columns = [
    { key: "new", title: "New", accent: "border-t-orange-500", count: newItems.length },
    { key: "preparing", title: "Preparing", accent: "border-t-gray-400", count: preparing.bulk.length + preparing.tables.length },
    { key: "ready", title: "Ready", accent: "border-t-green-600", count: ready.length },
  ] as const;

  const note = (text: string | null, className: string) => (text ? <p className={className}>“{text}”</p> : null);

  const dishCard = (row: DishRow) => (
    <article
      key={row.key}
      onClick={() => alarm.acknowledge(...waitingIds(row.lines))}
      className={`rounded-lg border bg-white p-3 shadow-sm ${isUnheard(row.lines) ? "ring-2 ring-orange-400" : ""}`}
    >
      <header className="mb-1 flex items-baseline justify-between">
        <span className="text-lg font-bold">Table {row.table_number}</span>
        <span className="text-sm text-gray-500">{ageText("pending", row.since, now)}</span>
      </header>
      <p className="text-lg font-semibold">
        {row.quantity} × {dishName(row.first)}
      </p>
      {note(row.first.note, "text-sm text-orange-700")}
      {note(row.special_note, "mt-1 rounded bg-orange-50 px-2 py-1 text-sm text-orange-800")}
      <button
        disabled={busy}
        onClick={() => press(row.lines, "preparing", `${row.quantity} × ${dishName(row.first)} (${tableLabel(row.table_number)})`)}
        className="mt-2 h-14 w-full rounded-lg bg-orange-500 text-lg font-semibold text-white active:bg-orange-600 disabled:opacity-40"
      >
        Start
      </button>
    </article>
  );

  const bulkCard = (group: BulkGroup, to: "preparing" | "ready") => (
    <article
      key={group.key}
      onClick={() => alarm.acknowledge(...waitingIds(group.lines))}
      className={`rounded-lg border-2 bg-white p-3 shadow-sm ${
        isUnheard(group.lines) ? "ring-2 ring-orange-400 " : ""
      }${to === "preparing" ? "border-orange-300" : "border-green-300"}`}
    >
      <header className="mb-1 flex items-center justify-between">
        <span className="rounded bg-orange-100 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-orange-700">
          Bulk
        </span>
        <span className="text-sm text-gray-500">{ageText(to === "preparing" ? "pending" : "preparing", group.since, now)}</span>
      </header>
      <p className="text-xl font-bold">
        {group.quantity} × {dishName(group.first)}
      </p>
      {note(group.first.note, "text-sm text-orange-700")}
      <p className="mt-1 text-sm text-gray-600">{tablesText(group)}</p>
      <button
        disabled={busy}
        onClick={() =>
          press(group.lines, to, `${group.quantity} × ${dishName(group.first)}`)
        }
        className={`mt-2 h-14 w-full rounded-lg text-lg font-semibold text-white disabled:opacity-40 ${
          to === "preparing" ? "bg-orange-500 active:bg-orange-600" : "bg-green-600 active:bg-green-700"
        }`}
      >
        {to === "preparing" ? `Start all ${group.quantity}` : `Ready, all ${group.quantity}`}
      </button>
    </article>
  );

  // A table's card in Preparing (each dish has its own Ready) and in Ready (the owner's Serve for the whole
  // card; a kitchen or bar login only sees that it is waiting to be served).
  const tableCard = (card: TableCard, status: "preparing" | "ready") => (
    <article key={card.order_id} className="rounded-lg border bg-white p-3 shadow-sm">
      <header className="mb-1 flex items-baseline justify-between">
        <span className="text-lg font-bold">Table {card.table_number}</span>
        <span className="text-sm text-gray-500">{ageText(status, card.since, now)}</span>
      </header>
      {note(card.special_note, "mb-1 rounded bg-orange-50 px-2 py-1 text-sm text-orange-800")}
      <ul className="divide-y">
        {card.rows.map((row) => (
          <li key={row.key} className="flex items-center justify-between gap-2 py-1.5">
            <div className="min-w-0">
              <p className="font-medium">
                {row.quantity} × {dishName(row.first)}
              </p>
              {note(row.first.note, "text-sm text-orange-700")}
            </div>
            {status === "preparing" && (
              <button
                disabled={busy}
                onClick={() => press(row.lines, "ready", `${row.quantity} × ${dishName(row.first)} (${tableLabel(row.table_number)})`)}
                className="h-10 shrink-0 rounded-lg bg-green-600 px-4 font-semibold text-white active:bg-green-700 disabled:opacity-40"
              >
                Ready
              </button>
            )}
          </li>
        ))}
      </ul>
      {status === "ready" &&
        (canServe ? (
          <button
            disabled={busy}
            onClick={() => serve(card)}
            className="mt-2 h-14 w-full rounded-lg bg-green-600 text-lg font-semibold text-white active:bg-green-700 disabled:opacity-40"
          >
            Serve
          </button>
        ) : (
          <p className="pt-2 text-center text-sm font-medium text-green-700">Waiting to be served</p>
        ))}
    </article>
  );

  return (
    <div className="flex h-full min-h-0 flex-col p-3 sm:p-4" onClick={primeAudioContext}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold capitalize">{station} orders</h1>
        {error && (
          <p role="alert" className="rounded bg-orange-100 px-3 py-1 text-sm text-orange-800">
            {error}
          </p>
        )}
      </div>

      {standalone && <ConnectionBanner />}
      {standalone && <PushToggle />}

      {unheardTables > 0 && (
        <div
          role="status"
          className="mb-3 flex items-center justify-between gap-3 rounded-lg bg-orange-100 px-3 py-2 text-orange-900"
        >
          <span className="font-semibold">
            {unheardTables} new {unheardTables === 1 ? "order" : "orders"}. The bell rings again until you tap.
          </span>
          <button
            onClick={alarm.acknowledgeAll}
            className="h-12 shrink-0 rounded-lg bg-orange-500 px-5 font-semibold text-white active:bg-orange-600"
          >
            Got it
          </button>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto md:grid-cols-3 md:overflow-visible">
        {columns.map((col) => (
          <section key={col.key} className={`flex min-h-0 flex-col rounded-lg border border-t-4 bg-gray-50 ${col.accent}`}>
            <h2 className="flex items-baseline justify-between px-3 py-2 text-sm font-semibold uppercase tracking-wide text-gray-600">
              {col.title}
              <span className="text-base text-gray-800">{col.count}</span>
            </h2>
            <div className="flex flex-col gap-2 overflow-y-auto px-2 pb-2">
              {loaded && col.count === 0 && <p className="px-2 py-6 text-center text-sm text-gray-400">Nothing here</p>}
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
