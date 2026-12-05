"use client";

// The tables calling a waiter, at the top of the Orders page (plan "staff notifications", 5.4). Above the Tables and
// Requests tabs, so the owner and a waiter (who has no Requests tab) both see it whatever the tab. Shown only while a
// call is waiting: one small card per table, "Table 5 · Calling a waiter · 2 min", with one button: On my way when
// someone goes, then Done once the table has been seen to. One tap each, because staff are busy. Read from the alert centre, so it needs no polling of
// its own and its calls ring on every page.

import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { ConciergeBell } from "lucide-react";
import { answerWaiterCall } from "@/lib/actions/waiter-call/actions";
import { ageText } from "@/lib/utils/attention";
import { primeAudioContext } from "@/lib/utils/notification-sound";
import { useStaffAlerts } from "./StaffAlerts";

export function CallsStrip() {
  const alerts = useStaffAlerts();
  const calls = alerts.items.filter((item) => item.kind === "waiter_call");
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (calls.length === 0) return;
    const clock = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(clock);
  }, [calls.length]);

  if (calls.length === 0) return null;

  const respond = async (id: string, answer: "on_my_way" | "done") => {
    primeAudioContext();
    alerts.acknowledge(id); // stop its repeating ring at once
    setBusy(id);
    try {
      const result = await answerWaiterCall({ callId: id, answer });
      if (!result.success) toast.error(result.error);
    } catch {
      toast.error("Something went wrong. Try again.");
    } finally {
      setBusy(null);
      alerts.refresh();
    }
  };

  return (
    <section aria-label="Tables calling a waiter" className="flex flex-wrap gap-2">
      {calls.map((call) => (
        <article
          key={call.id}
          className="flex min-w-0 flex-1 basis-72 items-center gap-3 rounded-xl border border-copper-200 bg-copper-50 px-3 py-2"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-strong text-white">
            <ConciergeBell className="size-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-text">Table {call.table}</span>
            <span className="block truncate text-xs text-stone-600">
              {/* A call answered with On my way on the previous release still shows who is going. */}
              {call.state === "on_the_way" ? (call.by ? `${call.by} is on the way` : "You're on the way") : "Calling a waiter"} ·{" "}
              {ageText(call.at, now)}
            </span>
          </span>
          <button
            type="button"
            disabled={busy === call.id}
            onClick={() => respond(call.id, call.state === "on_the_way" ? "done" : "on_my_way")}
            aria-label={call.state === "on_the_way" ? `Done: Table ${call.table} has been seen to` : `On my way to Table ${call.table}`}
            className="h-10 shrink-0 rounded-lg bg-primary-strong px-4 text-sm font-semibold text-white active:bg-copper-800 disabled:opacity-40"
          >
            {call.state === "on_the_way" ? "Done" : "On my way"}
          </button>
        </article>
      ))}
    </section>
  );
}
