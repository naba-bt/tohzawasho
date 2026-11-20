"use client";

// The owner's "To serve" list (plan 9.2): every ready line across tables and both stations, oldest
// first, one big Served button per table that marks all of them at once, with a 10-second Undo.
// Same liveness as the station screen: the per-business stream plus a 10-second refresh.

import { useCallback, useEffect, useRef, useState } from "react";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { getToServe, serveTable, undoServe } from "@/lib/actions/station/actions";
import type { ReadyTable } from "@/lib/orders/service";
import { playItemReadySound, primeAudioContext } from "@/lib/utils/notification-sound";
import { readyText } from "@/lib/utils/ticket-age";
import { groupLines, readyLineKey } from "@/lib/utils/group-lines";

const REFRESH_MS = 10_000;
const UNDO_MS = 10_000;

export default function ToServeList({ businessId }: { businessId: string | null }) {
  const [tables, setTables] = useState<ReadyTable[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [undo, setUndo] = useState<{ orderId: string; lineIds: string[]; label: string } | null>(null);

  const seenLineIds = useRef<Set<string> | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    const result = await getToServe();
    if (!result.success) {
      setError(result.error);
      return;
    }
    setError(null);
    setLoaded(true);
    setTables(result.tables);
    const ids = new Set(result.tables.flatMap((t) => t.lines.map((l) => l.id)));
    if (seenLineIds.current !== null) {
      const fresh = result.tables.some((t) => t.lines.some((l) => !seenLineIds.current!.has(l.id)));
      if (fresh) playItemReadySound();
    }
    seenLineIds.current = ids;
  }, []);

  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, REFRESH_MS);
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [refresh]);

  useOrderRealtime({ businessId, onInsert: refresh, onUpdate: refresh });

  const onServe = async (table: ReadyTable) => {
    primeAudioContext();
    setBusy(true);
    const result = await serveTable({ order_id: table.order_id });
    setBusy(false);
    if (!result.success) {
      setError(result.error);
      refresh();
      return;
    }
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({
      orderId: table.order_id,
      lineIds: result.movedLineIds,
      label: `Table ${table.table_number} served`,
    });
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
    refresh();
  };

  const onUndo = async () => {
    if (!undo) return;
    setUndo(null);
    const result = await undoServe({ order_id: undo.orderId, line_ids: undo.lineIds });
    if (!result.success) setError(result.error);
    refresh();
  };

  return (
    <div className="p-3 sm:p-4">
      {error && (
        <p role="alert" className="mb-3 rounded bg-orange-100 px-3 py-1 text-sm text-orange-800">
          {error}
        </p>
      )}
      {loaded && tables.length === 0 && (
        <p className="py-10 text-center text-gray-400">Nothing is waiting to be served</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {tables.map((table) => (
          <article key={table.order_id} className="rounded-lg border bg-white p-3 shadow-sm">
            <header className="mb-2 flex items-baseline justify-between">
              <span className="text-lg font-bold">Table {table.table_number}</span>
              <span className="text-sm font-medium text-green-700">{readyText(table.ready_at, now)}</span>
            </header>
            <ul className="mb-2 divide-y">
              {groupLines(table.lines, readyLineKey).map(({ line, quantity }) => (
                <li key={line.id} className="py-1.5">
                  <p className="font-medium">
                    {quantity} × {line.item_name}
                    {line.size_name !== "Regular" && (
                      <span className="text-gray-500"> ({line.size_name})</span>
                    )}
                    <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">
                      {line.station}
                    </span>
                  </p>
                  {line.note && <p className="text-sm text-orange-700">“{line.note}”</p>}
                </li>
              ))}
            </ul>
            <button
              disabled={busy}
              onClick={() => onServe(table)}
              className="h-14 w-full rounded-lg bg-green-600 text-lg font-semibold text-white active:bg-green-700 disabled:opacity-40"
            >
              Served
            </button>
          </article>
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
