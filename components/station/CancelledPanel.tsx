"use client";

// The tables whose dishes the owner cancelled, as the kitchen or the bar sees them (plan next-party section 10): ONE
// compact panel with ONE "Got it", not a banner per table, so a busy evening does not push New, Preparing and Ready off
// the screen. Only a dish that was being made calls for "Stop making" (red, with the alarm); a dish nobody started just
// left the New column and is a quiet line. A panel with nothing to stop is grey and silent.

import type { StationCancellation } from "@/lib/orders/service";
import { billLabel, dishesText, splitCancellation } from "@/lib/utils/station-queue";

export default function CancelledPanel({ notices, onGotIt }: { notices: StationCancellation[]; onGotIt: () => void }) {
  if (notices.length === 0) return null;
  const split = notices.map((n) => ({ n, ...splitCancellation(n.lines) }));
  const stops = split.filter((s) => s.stop.length > 0);
  const quiet = split.filter((s) => s.left.length > 0);
  const urgent = stops.length > 0;
  return (
    <section
      role={urgent ? "alert" : "status"}
      aria-label="Cancelled by the owner"
      className={`mb-3 rounded-lg border px-3 py-2 ${urgent ? "border-status-late-dot/40 bg-status-late-soft text-status-late-ink" : "border-gray-200 bg-gray-100 text-gray-700"}`}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Cancelled by the owner</h2>
        <button
          onClick={onGotIt}
          className={`h-10 shrink-0 rounded-lg px-4 text-sm font-semibold text-white ${urgent ? "bg-status-late-dot active:bg-status-late-ink" : "bg-gray-600 active:bg-gray-700"}`}
        >
          Got it
        </button>
      </div>
      <div className="mt-1 max-h-40 space-y-1 overflow-y-auto text-sm">
        {urgent && (
          <div>
            <p className="font-semibold">Stop making:</p>
            <ul>
              {stops.map(({ n, stop }) => (
                <li key={`stop-${n.order_id}|${n.cancelled_at}`}>
                  <span className="font-semibold">{billLabel(n.table_number, n.bill_since)}</span> {dishesText(stop)}
                </li>
              ))}
            </ul>
          </div>
        )}
        {quiet.length > 0 && (
          <div className={urgent ? "text-status-late-ink/80" : ""}>
            <p className="font-medium">{urgent ? "Also taken off the screen (not started):" : "Taken off the screen (not started):"}</p>
            <ul>
              {quiet.map(({ n, left }) => (
                <li key={`left-${n.order_id}|${n.cancelled_at}`}>
                  {billLabel(n.table_number, n.bill_since)} {dishesText(left)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
