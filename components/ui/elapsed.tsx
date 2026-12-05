"use client";

// A running timer for how long something has waited: "4:07" under an hour, "1:05:09" after. It counts up every second.
// One shared one-second clock drives every timer on the page (and stops when none is on screen), so a long list of
// rows costs one interval, not one each.

import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

const listeners = new Set<() => void>();
let clock: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!clock) clock = setInterval(() => listeners.forEach((l) => l()), 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && clock) {
      clearInterval(clock);
      clock = null;
    }
  };
}

const thisSecond = () => Math.floor(Date.now() / 1000);

const pad = (n: number) => String(n).padStart(2, "0");

export function formatTimer(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** `since`: when it started, as an ISO string or milliseconds. */
export function Elapsed({ since, className }: { since: string | number; className?: string }) {
  const second = useSyncExternalStore(subscribe, thisSecond, thisSecond);
  const start = typeof since === "number" ? since : Date.parse(since);
  // The server and the browser read the clock a moment apart, so the first paint can differ by a second.
  return (
    <span suppressHydrationWarning className={cn("tabular-nums", className)}>
      {Number.isFinite(start) ? formatTimer(second * 1000 - start) : ""}
    </span>
  );
}
