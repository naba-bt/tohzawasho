"use client";

/**
 * useAlarm
 *
 * Keeps the repeating alarm for the items a staff screen is waiting on (see lib/utils/alarm.ts). The screen
 * passes everything that needs a tap right now; the hook remembers which were tapped, counts the rest for the
 * badge, and plays the sound of each kind every 60 seconds until they are tapped.
 *
 * The first ring for a new item is the screen's own (it already rings when something arrives): this hook only
 * repeats. An item is the smallest thing that can arrive (a waiting order line, one request), so a second round
 * on the same table is a new item to tap and is not mistaken for the first, already tapped one.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { stepAlarm, type AlarmItem, type AlarmKind, type AlarmState } from "@/lib/utils/alarm";

const CHECK_MS = 5_000;
const REMEMBER_TAPS = 500;

export function useAlarm(waiting: AlarmItem[], play: Record<AlarmKind, () => void>) {
  const [tapped, setTapped] = useState<Set<string>>(() => new Set());
  const unacknowledged = useMemo(() => waiting.filter((item) => !tapped.has(item.id)), [waiting, tapped]);

  // Refs hold the latest values so the one interval below never has to be re-created.
  const state = useRef<AlarmState>(new Map());
  const latest = useRef({ unacknowledged, play });
  useEffect(() => {
    latest.current = { unacknowledged, play };
  });

  useEffect(() => {
    const clock = setInterval(() => {
      const result = stepAlarm(state.current, latest.current.unacknowledged, Date.now());
      state.current = result.state;
      for (const kind of result.ring) latest.current.play[kind]();
    }, CHECK_MS);
    return () => clearInterval(clock);
  }, []);

  const acknowledge = useCallback((...ids: string[]) => {
    setTapped((before) => {
      if (ids.every((id) => before.has(id))) return before;
      const after = new Set(before);
      for (const id of ids) after.add(id);
      // Bounded: the oldest taps are forgotten first (a Set keeps insertion order).
      while (after.size > REMEMBER_TAPS) after.delete(after.values().next().value as string);
      return after;
    });
  }, []);

  const acknowledgeAll = useCallback(() => acknowledge(...latest.current.unacknowledged.map((i) => i.id)), [acknowledge]);

  return { unacknowledged, acknowledge, acknowledgeAll };
}
