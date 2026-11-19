"use client";

// The owner's Stations view: ONE station at a time so each queue gets the full width, with a
// Kitchen | Bar switch. Each tab carries the number of tickets waiting in New, so the owner sees
// that the other station needs something. Kitchen is the default and the last choice is remembered
// on this device. The Bar tab is shown only when the separate bar is on, or while the bar still has
// tickets in a queue (lines placed earlier keep their station, plan 12).

import { useCallback, useEffect, useRef, useState } from "react";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { getStationCounts } from "@/lib/actions/station/actions";
import type { Station, StationCounts } from "@/lib/orders/service";
import { playNewOrderSound } from "@/lib/utils/notification-sound";
import StationScreen from "./StationScreen";

const REFRESH_MS = 10_000;
const STORAGE_KEY = "owner-station-tab";

// localStorage can be missing or throw (private windows, blocked storage): the view still works.
function readSavedTab(): Station {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "bar" ? "bar" : "kitchen";
  } catch {
    return "kitchen";
  }
}

export default function OwnerStations({ businessId }: { businessId: string | null }) {
  const [counts, setCounts] = useState<StationCounts | null>(null);
  const [chosen, setChosen] = useState<Station>("kitchen");
  const previousNew = useRef<StationCounts | null>(null);

  useEffect(() => {
    setChosen(readSavedTab());
  }, []);

  const showBar = counts ? counts.separate_bar || counts.bar.open > 0 : false;
  // A remembered "bar" falls back to the kitchen while there is no bar tab to show.
  const active: Station = chosen === "bar" && showBar ? "bar" : "kitchen";
  const activeRef = useRef(active);
  activeRef.current = active;

  const refresh = useCallback(async () => {
    const result = await getStationCounts();
    if (!result.success) return;
    // The open tab's own screen rings for its new lines; ring here only for the OTHER station,
    // whose screen is not mounted, so a bar order is not missed while the owner looks at the kitchen.
    const before = previousNew.current;
    if (before) {
      const other: Station = activeRef.current === "bar" ? "kitchen" : "bar";
      if (result.counts[other].new > before[other].new) playNewOrderSound();
    }
    previousNew.current = result.counts;
    setCounts(result.counts);
  }, []);

  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(poll);
  }, [refresh]);

  // A batch announced to the station whose screen is NOT open also rings here (the open screen rings for its
  // own), once per event id: delivery is at least once.
  const heardEvents = useRef<Set<string>>(new Set());
  useOrderRealtime({
    businessId,
    onInsert: refresh,
    onUpdate: refresh,
    onStation: (event) => {
      if (event.kind !== "batch_ready" || !event.station || event.station === activeRef.current) return;
      if (heardEvents.current.has(event.id)) return;
      heardEvents.current.add(event.id);
      playNewOrderSound();
      refresh();
    },
  });

  const choose = (station: Station) => {
    setChosen(station);
    try {
      window.localStorage.setItem(STORAGE_KEY, station);
    } catch {
      // not remembered; the choice still applies for this visit
    }
  };

  const tabs: Array<{ station: Station; label: string }> = [{ station: "kitchen", label: "Kitchen" }];
  if (showBar) tabs.push({ station: "bar", label: "Bar" });

  return (
    <div>
      <div role="tablist" aria-label="Station" className="flex gap-2 px-3 pt-1 sm:px-4">
        {tabs.map(({ station, label }) => {
          const waiting = counts?.[station].new ?? 0;
          const selected = active === station;
          return (
            <button
              key={station}
              role="tab"
              aria-selected={selected}
              onClick={() => choose(station)}
              className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium ${
                selected ? "bg-primary text-primary-foreground" : "text-muted-foreground"
              }`}
            >
              {label}
              {waiting > 0 && (
                <span
                  className="min-w-5 rounded-full bg-orange-500 px-1.5 text-center text-xs font-semibold text-white"
                  aria-label={`${waiting} waiting`}
                >
                  {waiting}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {/* key: switching tab remounts the screen, so it starts on the new station's own queue */}
      <StationScreen key={active} station={active} businessId={businessId} />
    </div>
  );
}
