"use client";

// A clear banner when the connection drops and when it returns (plan 9.5 rule 6). It only informs: each
// screen reloads what it missed by itself when the browser says it is back online (the "online" event).
// The screens keep refreshing every 10 seconds, so a dropped live stream degrades to polling, not an error.

import { useEffect, useState, useSyncExternalStore } from "react";

const BACK_MS = 4_000;

const subscribe = (notify: () => void) => {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
};

export default function ConnectionBanner() {
  const online = useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
  const [back, setBack] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onOnline = () => {
      setBack(true);
      clearTimeout(timer);
      timer = setTimeout(() => setBack(false), BACK_MS);
    };
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      clearTimeout(timer);
    };
  }, []);

  if (!online) {
    return (
      <p role="alert" className="mb-2 rounded bg-copper-100 px-3 py-2 text-sm font-medium text-primary-ink">
        No connection. New orders may be late. This screen will catch up when the connection is back.
      </p>
    );
  }
  if (back) {
    return (
      <p role="status" className="mb-2 rounded bg-copper-100 px-3 py-2 text-sm font-medium text-copper-900">
        Back online. Checking for anything missed.
      </p>
    );
  }
  return null;
}
