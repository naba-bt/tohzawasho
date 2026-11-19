"use client";

// The prep list (plan 13): what this station has to make, added up across tables, one card per batch. It is
// a second view of the same lines the tickets show, never a delay: an order is on the Tickets tab the moment
// it is placed, and the batch only groups it and tells the station when a round is ready to start.
//
// Per batch: the time window and the totals, then a row per dish, size and note with the tables behind the
// number ("Pork Momo (Regular), 7: T1 x2, T4 x3, T9 x2"). "Start batch" and "Mark all ready" move every
// table's lines at once, each table keeping its own status, with the same 10-second Undo as a ticket.
// "Send now" closes a batch that is still collecting. A line cancelled after the batch was sent shows as
// "minus 1 Pork Momo, T4". Plain words, big buttons (rule 5 of 9.5).

import { useCallback, useEffect, useRef, useState } from "react";
import {
  advanceBatchLines,
  getPrepList,
  sendBatchNow,
  undoBatchLines,
} from "@/lib/actions/station/actions";
import type { BatchMove, PrepBatch } from "@/lib/orders/batches";
import type { Station } from "@/lib/orders/service";
import { primeAudioContext } from "@/lib/utils/notification-sound";
import { batchTitle, dishName, plural, tableLabel } from "@/lib/utils/prep-list";

const REFRESH_MS = 10_000;
const UNDO_MS = 10_000;

type Undo = { moves: BatchMove[]; undoOf: "preparing" | "ready"; label: string };

export default function PrepList({
  station,
  refreshSignal,
  onChanged,
}: {
  station: Station;
  // Bumped by the screen when a batch was announced to this station, so the list is read again at once.
  refreshSignal: number;
  // The tickets share the same lines: the screen re-reads them after a batch press.
  onChanged: () => void;
}) {
  const [batches, setBatches] = useState<PrepBatch[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [windowMinutes, setWindowMinutes] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    const result = await getPrepList(station);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setError(null);
    setLoaded(true);
    setBatches(result.batches);
    setWindowMinutes(result.windowMinutes);
  }, [station]);

  // First load, the 10-second fallback refresh and the countdown. The screen bumps refreshSignal when a batch
  // was announced to this station, which reads the list again at once (and restarts the 10-second timer).
  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, REFRESH_MS);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [refresh, refreshSignal]);

  useEffect(
    () => () => {
      if (undoTimer.current) clearTimeout(undoTimer.current);
    },
    [],
  );

  const showUndo = (next: Undo) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(next);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  };

  const press = async (batch: PrepBatch, to: "preparing" | "ready") => {
    primeAudioContext();
    setBusy(true);
    const result = await advanceBatchLines({ batch_id: batch.id, to, station });
    setBusy(false);
    if (!result.success) {
      setError(result.error);
      refresh();
      return;
    }
    setError(
      result.skipped > 0
        ? `${plural(result.skipped, "table")} could not be moved just now (already moved, or just sent). Tap again for them.`
        : null,
    );
    showUndo({
      moves: result.moves,
      undoOf: to,
      label: `${plural(result.moves.length, "table")} ${to === "preparing" ? "started" : "ready"}`,
    });
    refresh();
    onChanged();
  };

  const onUndo = async () => {
    if (!undo) return;
    const current = undo;
    setUndo(null);
    const result = await undoBatchLines({ moves: current.moves, undo_of: current.undoOf, station });
    if (!result.success) setError(result.error);
    refresh();
    onChanged();
  };

  const sendNow = async () => {
    primeAudioContext();
    setBusy(true);
    const result = await sendBatchNow({ station });
    setBusy(false);
    if (!result.success) setError(result.error);
    else setError(null);
    refresh();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-16">
      {error && (
        <p role="alert" className="rounded bg-orange-100 px-3 py-2 text-sm text-orange-800">
          {error}
        </p>
      )}
      {loaded && batches.length === 0 && (
        <p className="px-2 py-10 text-center text-gray-400">
          {windowMinutes === 0
            ? "The prep list is off. Orders show on the Tickets tab. The owner can turn it on in Settings."
            : "Nothing to prepare right now"}
        </p>
      )}

      {batches.map((batch) => {
        const toStart = batch.groups.reduce((n, g) => n + g.quantity - g.started, 0);
        const making = batch.groups.reduce((n, g) => n + g.started, 0);
        return (
          <article key={batch.id} className="rounded-lg border bg-white p-3 shadow-sm">
            <header className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3">
              <h2 className="text-lg font-bold">{batchTitle(batch, now)}</h2>
              <p className="text-sm text-gray-500">
                {plural(batch.portions, "portion")}, {plural(batch.dishes, "dish", "dishes")},{" "}
                {plural(batch.tables, "table")}
              </p>
            </header>

            <ul className="mb-2 divide-y">
              {batch.groups.map((group) => (
                <li
                  key={`${group.menu_item_id}|${group.size_id}|${group.note ?? ""}`}
                  className="flex items-start justify-between gap-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="text-base font-semibold">
                      {group.quantity} × {dishName(group)}
                      {group.started > 0 && (
                        <span className="ml-2 text-sm font-normal text-gray-500">
                          {group.started === group.quantity ? "started" : `${group.started} started`}
                        </span>
                      )}
                    </p>
                    {group.note && <p className="text-sm text-orange-700">“{group.note}”</p>}
                  </div>
                  <p className="shrink-0 text-right text-sm text-gray-600">
                    {group.tables.map((t) => `${tableLabel(t.table_number)} ×${t.quantity}`).join(", ")}
                  </p>
                </li>
              ))}
            </ul>

            {batch.removed.length > 0 && (
              <ul className="mb-2 rounded bg-orange-50 px-2 py-1 text-sm text-orange-800">
                {batch.removed.map((r, i) => (
                  <li key={i}>
                    minus {r.quantity} {dishName(r)}, {tableLabel(r.table_number)}
                  </li>
                ))}
              </ul>
            )}

            {batch.just_sent > 0 && (
              <p className="mb-2 text-sm text-gray-500">
                {plural(batch.just_sent, "order")} just sent: Start batch leaves them for the next tap, while the
                customer can still take them back.
              </p>
            )}

            <div className="flex flex-col gap-2 sm:flex-row">
              {toStart > 0 && (
                <button
                  disabled={busy}
                  onClick={() => press(batch, "preparing")}
                  className="h-14 flex-1 rounded-lg bg-orange-500 text-lg font-semibold text-white active:bg-orange-600 disabled:opacity-40"
                >
                  Start batch
                </button>
              )}
              {making > 0 && (
                <button
                  disabled={busy}
                  onClick={() => press(batch, "ready")}
                  className="h-14 flex-1 rounded-lg bg-green-600 text-lg font-semibold text-white active:bg-green-700 disabled:opacity-40"
                >
                  Mark all ready
                </button>
              )}
              {batch.status === "open" && (
                <button
                  disabled={busy}
                  onClick={sendNow}
                  className="h-14 rounded-lg border px-5 text-base font-semibold text-gray-700 active:bg-gray-100 disabled:opacity-40"
                >
                  Send now
                </button>
              )}
            </div>
          </article>
        );
      })}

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
