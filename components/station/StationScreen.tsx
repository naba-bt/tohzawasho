"use client";

// The kitchen's and the bar's queue (plan 9.2, with the rules of 9.5): three columns — New,
// Preparing, Ready — a ticket per table showing only this station's lines, oldest first, one big
// button per ticket (Start, then Ready) and a 10-second Undo instead of "Are you sure". Live
// updates come from the existing per-business stream; a 10-second refresh runs regardless, so a
// dropped connection degrades to polling instead of an error (rule 8).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAlarm } from "@/lib/hooks/useAlarm";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { useWakeLock } from "@/lib/hooks/useWakeLock";
import ConnectionBanner from "@/components/staff/ConnectionBanner";
import PushToggle from "@/components/staff/PushToggle";
import {
  advanceTicket,
  cancelLine,
  getStationQueue,
  markItemSoldOut,
  undoItemSoldOut,
  undoTicket,
} from "@/lib/actions/station/actions";
import type { Station, StationTicket } from "@/lib/orders/service";
import { playBillSound, playNewOrderSound, playRequestSound, primeAudioContext } from "@/lib/utils/notification-sound";
import PrepList from "./PrepList";
import { ticketAgeText } from "@/lib/utils/ticket-age";
import { groupLines, stationLineKey } from "@/lib/utils/group-lines";

const REFRESH_MS = 10_000;
const UNDO_MS = 10_000;

type UndoState =
  | { kind: "ticket"; orderId: string; lineIds: string[]; undoOf: "preparing" | "ready"; label: string }
  | { kind: "soldout"; menuItemId: string; label: string };

// A ticket belongs to the column of its least-done line: any pending line puts it in New (orange,
// needs you), else any preparing line puts it in Preparing, else it is Ready (green, fine).
function columnOf(ticket: StationTicket): "new" | "preparing" | "ready" {
  if (ticket.lines.some((l) => l.status === "pending")) return "new";
  if (ticket.lines.some((l) => l.status === "preparing")) return "preparing";
  return "ready";
}

// The alarm follows the waiting LINES, not the ticket: tapping a ticket acknowledges the lines it has now, so
// a second round on the same table is new to tap, while cancelling one of two waiting lines raises nothing.
const waitingLineIds = (ticket: StationTicket) => ticket.lines.filter((l) => l.status === "pending").map((l) => l.id);
// A station has only orders; the other kinds are the owner's (the alarm needs a sound for each).
const ALARM_SOUNDS = { order: playNewOrderSound, request: playRequestSound, bill: playBillSound };

export default function StationScreen({
  station,
  businessId,
  standalone = false,
}: {
  station: Station;
  businessId: string | null;
  // A kitchen or bar login sees this screen on its own and gets the connection banner and the notification
  // switch here. The owner's page already shows both above the stations, so inside it they are not repeated.
  standalone?: boolean;
}) {
  const [tickets, setTickets] = useState<StationTicket[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [undo, setUndo] = useState<UndoState | null>(null);
  // One or more lines: a row that shows the same dish several times cancels all of them with one reason.
  const [cancelFor, setCancelFor] = useState<{ orderId: string; lineIds: string[] } | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"tickets" | "prep">("tickets");
  const [prepSignal, setPrepSignal] = useState(0);
  // 0 = the owner has not turned the prep list on: no tab, no second bell, the screen is as it was.
  const [windowMinutes, setWindowMinutes] = useState(0);

  // An announcement can reach this screen more than once (delivery is at least once): the event id says
  // whether it was already heard, so a batch rings once however many times it is delivered.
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
    setTickets(result.tickets);
    setWindowMinutes(result.windowMinutes);
    const ids = new Set(result.tickets.flatMap((t) => t.lines.map((l) => l.id)));
    if (seenLineIds.current !== null) {
      const fresh = result.tickets.some((t) =>
        t.lines.some((l) => l.status === "pending" && !seenLineIds.current!.has(l.id)),
      );
      if (fresh) playNewOrderSound();
    }
    seenLineIds.current = ids;
  }, [station]);

  // New tickets ring again every 60 seconds until someone taps them (plan 9.5 rule 5). The screen stays awake
  // while it is open (rule 6), and catches up the moment the connection returns.
  const waiting = useMemo(
    () => tickets.flatMap(waitingLineIds).map((id) => ({ id, kind: "order" as const })),
    [tickets],
  );
  const alarm = useAlarm(waiting, ALARM_SOUNDS);
  const unheard = useMemo(() => new Set(alarm.unacknowledged.map((i) => i.id)), [alarm.unacknowledged]);
  const isUnheard = (ticket: StationTicket) => waitingLineIds(ticket).some((id) => unheard.has(id));
  const unheardTickets = tickets.filter(isUnheard).length;
  useWakeLock();
  useEffect(() => {
    window.addEventListener("online", refresh);
    return () => window.removeEventListener("online", refresh);
  }, [refresh]);

  // First load, the 10-second fallback refresh, and the minute counter on every ticket.
  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, REFRESH_MS);
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [refresh]);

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
        setPrepSignal((n) => n + 1);
        refresh();
      }
    },
  });

  const showUndo = (state: UndoState) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(state);
    undoTimer.current = setTimeout(() => setUndo(null), state.kind === "soldout" ? 15_000 : UNDO_MS);
  };

  const onAdvance = async (ticket: StationTicket, to: "preparing" | "ready") => {
    primeAudioContext();
    setBusy(true);
    const result = await advanceTicket({ order_id: ticket.order_id, to, station });
    setBusy(false);
    if (!result.success) {
      setError(result.error);
      refresh();
      return;
    }
    showUndo({
      kind: "ticket",
      orderId: ticket.order_id,
      lineIds: result.movedLineIds,
      undoOf: to,
      label: `Table ${ticket.table_number} ${to === "preparing" ? "started" : "ready"}`,
    });
    refresh();
  };

  const onUndo = async () => {
    if (!undo) return;
    setUndo(null);
    const result =
      undo.kind === "ticket"
        ? await undoTicket({
            order_id: undo.orderId,
            line_ids: undo.lineIds,
            undo_of: undo.undoOf,
            station,
          })
        : await undoItemSoldOut({ menu_item_id: undo.menuItemId });
    if (!result.success) setError(result.error);
    refresh();
  };

  const onCancelConfirm = async () => {
    if (!cancelFor || !cancelReason.trim()) return;
    setBusy(true);
    let failed: string | null = null;
    for (const lineId of cancelFor.lineIds) {
      const result = await cancelLine({ order_id: cancelFor.orderId, line_id: lineId, reason: cancelReason.trim() });
      if (!result.success) {
        failed = result.error;
        break;
      }
    }
    setBusy(false);
    setCancelFor(null);
    setCancelReason("");
    if (failed) setError(failed);
    refresh();
  };

  const onSoldOut = async (menuItemId: string, name: string) => {
    const result = await markItemSoldOut({ menu_item_id: menuItemId });
    if (!result.success) {
      setError(result.error);
      return;
    }
    showUndo({ kind: "soldout", menuItemId, label: `${name} marked sold out` });
  };

  const columns: Array<{ key: "new" | "preparing" | "ready"; title: string; accent: string }> = [
    { key: "new", title: "New", accent: "border-t-orange-500" },
    { key: "preparing", title: "Preparing", accent: "border-t-gray-400" },
    { key: "ready", title: "Ready", accent: "border-t-green-600" },
  ];

  // An owner who turns the prep list off while a screen shows it sends that screen back to the tickets.
  const prepOn = windowMinutes > 0;
  const shown = prepOn ? view : "tickets";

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

      {unheardTickets > 0 && (
        <div
          role="status"
          className="mb-3 flex items-center justify-between gap-3 rounded-lg bg-orange-100 px-3 py-2 text-orange-900"
        >
          <span className="font-semibold">
            {unheardTickets} new {unheardTickets === 1 ? "order" : "orders"}. The bell rings again until you tap.
          </span>
          <button
            onClick={alarm.acknowledgeAll}
            className="h-12 shrink-0 rounded-lg bg-orange-500 px-5 font-semibold text-white active:bg-orange-600"
          >
            Got it
          </button>
        </div>
      )}

      {prepOn && (
        <div role="group" aria-label="View" className="mb-3 flex gap-2">
          {(
            [
              ["tickets", "Tickets"],
              ["prep", "Prep list"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              aria-pressed={shown === key}
              onClick={() => setView(key)}
              className={`rounded-lg border px-4 py-2 text-sm font-medium ${
                shown === key ? "bg-primary text-primary-foreground" : "text-muted-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {shown === "prep" && <PrepList station={station} refreshSignal={prepSignal} onChanged={refresh} />}

      <div className={shown === "prep" ? "hidden" : "grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto md:grid-cols-3 md:overflow-visible"}>
        {columns.map((col) => {
          const colTickets = tickets.filter((t) => columnOf(t) === col.key);
          return (
            <section
              key={col.key}
              className={`flex min-h-0 flex-col rounded-lg border border-t-4 bg-gray-50 ${col.accent}`}
            >
              <h2 className="flex items-baseline justify-between px-3 py-2 text-sm font-semibold uppercase tracking-wide text-gray-600">
                {col.title}
                <span className="text-base text-gray-800">{colTickets.length}</span>
              </h2>
              <div className="flex flex-col gap-2 overflow-y-auto px-2 pb-2">
                {loaded && colTickets.length === 0 && (
                  <p className="px-2 py-6 text-center text-sm text-gray-400">Nothing here</p>
                )}
                {colTickets.map((ticket) => (
                  <article
                    key={ticket.order_id}
                    onClick={() => alarm.acknowledge(...waitingLineIds(ticket))}
                    className={`rounded-lg border bg-white p-3 shadow-sm ${isUnheard(ticket) ? "ring-2 ring-orange-400" : ""}`}
                  >
                    <header className="mb-2 flex items-baseline justify-between">
                      <span className="text-lg font-bold">Table {ticket.table_number}</span>
                      <span className="text-sm text-gray-500">
                        {ticketAgeText(ticket, now)}
                      </span>
                    </header>
                    <ul className="mb-2 divide-y">
                      {groupLines(ticket.lines, stationLineKey).map(({ line, quantity, members }) => (
                        <li key={line.id} className="flex items-start justify-between gap-2 py-1.5">
                          <div className="min-w-0">
                            <p className="font-medium">
                              {quantity} × {line.item_name}
                              {line.size_name !== "Regular" && (
                                <span className="text-gray-500"> ({line.size_name})</span>
                              )}
                            </p>
                            {line.note && <p className="text-sm text-orange-700">“{line.note}”</p>}
                          </div>
                          <div className="flex shrink-0 gap-1">
                            {line.status === "pending" && (
                              <button
                                className="rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100"
                                onClick={() =>
                                  setCancelFor({ orderId: ticket.order_id, lineIds: members.map((m) => m.id) })
                                }
                              >
                                {members.length > 1 ? "Cancel all" : "Cancel"}
                              </button>
                            )}
                            <button
                              className="rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100"
                              onClick={() => onSoldOut(line.menu_item_id, line.item_name)}
                            >
                              Sold out
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                    {ticket.special_note && (
                      <p className="mb-2 rounded bg-orange-50 px-2 py-1 text-sm text-orange-800">
                        {ticket.special_note}
                      </p>
                    )}
                    {cancelFor?.orderId === ticket.order_id && (
                      <div className="mb-2 flex gap-2">
                        <input
                          autoFocus
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                          placeholder="Why is it cancelled?"
                          className="min-w-0 flex-1 rounded border px-2 py-1 text-sm"
                        />
                        <button
                          disabled={busy || !cancelReason.trim()}
                          onClick={onCancelConfirm}
                          className="rounded bg-gray-800 px-3 py-1 text-sm text-white disabled:opacity-40"
                        >
                          Cancel item
                        </button>
                        <button
                          onClick={() => {
                            setCancelFor(null);
                            setCancelReason("");
                          }}
                          className="rounded px-2 py-1 text-sm text-gray-500"
                        >
                          Keep
                        </button>
                      </div>
                    )}
                    {col.key === "new" && (
                      <button
                        disabled={busy}
                        onClick={() => onAdvance(ticket, "preparing")}
                        className="h-14 w-full rounded-lg bg-orange-500 text-lg font-semibold text-white active:bg-orange-600 disabled:opacity-40"
                      >
                        Start
                      </button>
                    )}
                    {col.key === "preparing" && (
                      <button
                        disabled={busy}
                        onClick={() => onAdvance(ticket, "ready")}
                        className="h-14 w-full rounded-lg bg-green-600 text-lg font-semibold text-white active:bg-green-700 disabled:opacity-40"
                      >
                        Ready
                      </button>
                    )}
                    {col.key === "ready" && (
                      <p className="py-2 text-center text-sm font-medium text-green-700">
                        Waiting to be served
                      </p>
                    )}
                  </article>
                ))}
              </div>
            </section>
          );
        })}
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
