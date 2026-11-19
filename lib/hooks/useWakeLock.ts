"use client";

/**
 * useWakeLock
 *
 * Keeps the screen on while a staff screen is open (plan 9.5 rule 6), so a kitchen phone propped on a shelf
 * does not go dark and miss an order. The browser drops the lock whenever the page is hidden, so it is asked
 * for again when the page comes back. Browsers without the Wake Lock API, or that refuse it (battery saver),
 * are left alone: the screen works the same, it just may dim.
 */

import { useEffect } from "react";

export function useWakeLock() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let stopped = false;

    const ask = async () => {
      if (stopped || document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        const got = await navigator.wakeLock.request("screen");
        if (stopped) got.release().catch(() => {});
        else lock = got;
      } catch {
        // refused (battery saver, permissions policy): nothing to do
      }
    };

    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", ask);
      lock?.release().catch(() => {});
    };
  }, []);
}
