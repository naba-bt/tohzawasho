"use client";

// The tables calling a waiter, under the Orders page's title (plan "staff notifications", 5.4), for whoever has no Requests
// column in front of them: a waiter, an owner with guest ordering off, and the Guest ordering view. Above the tabs, so it is
// seen whichever is open, and only there while a call is waiting: one card per table, with one button, Done. Read from the
// alert centre, so it needs no polling of its own and its calls ring on every page.

import { useEffect, useState } from "react";
import { useWaiterCalls } from "./useWaiterCalls";
import { WaiterCallCard } from "./WaiterCallCard";

export function CallsStrip() {
  const calls = useWaiterCalls();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (calls.length === 0) return;
    const clock = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(clock);
  }, [calls.length]);

  if (calls.length === 0) return null;

  return (
    <section aria-label="Tables calling a waiter" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {calls.map((call) => (
        <WaiterCallCard key={call.id} call={call} now={now} />
      ))}
    </section>
  );
}
