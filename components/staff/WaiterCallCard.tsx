"use client";

// One table calling a waiter, the same card wherever it shows: the Requests column and CallsStrip on Orders, and the Waiter
// calls panel on Tables. One button, Done, pressed after seeing to the table: staff are busy, so a call is one tap. The
// server still accepts "On my way" for a screen on an older release, and a call answered that way says who is going.

import { useState } from "react";
import toast from "react-hot-toast";
import { RequestCard } from "@/components/requests/RequestCard";
import { answerWaiterCall } from "@/lib/actions/waiter-call/actions";
import { noteIfStale } from "@/lib/client/stale-build";
import type { AttentionItem } from "@/lib/staff/attention";
import { primeAudioContext } from "@/lib/utils/notification-sound";
import { useStaffAlerts } from "./StaffAlerts";

export function WaiterCallCard({ call, now, row = false }: { call: AttentionItem; now: number; row?: boolean }) {
  const { unacknowledged, acknowledge, refresh } = useStaffAlerts();
  // Stays locked after a Done that worked: the next read takes the card away, and a second tap in between would be told
  // that the call has already ended.
  const [busy, setBusy] = useState(false);

  const done = async () => {
    primeAudioContext();
    acknowledge(call.id); // stop its repeating ring at once
    setBusy(true);
    try {
      const result = await answerWaiterCall({ callId: call.id, answer: "done" });
      if (!result.success) {
        toast.error(result.error);
        setBusy(false);
      }
    } catch (error) {
      // An old build is told by the update banner; anything else is told here.
      if (!noteIfStale(error)) toast.error("Something went wrong. Try again.");
      setBusy(false);
    } finally {
      refresh();
    }
  };

  return (
    <RequestCard
      id={call.id}
      fresh={unacknowledged.has(call.id)}
      onTap={acknowledge}
      title={`Table ${call.table}`}
      tag="Calling a waiter"
      who={call.state === "on_the_way" ? (call.by ? `${call.by} is on the way` : "You're on the way") : undefined}
      age={call.at}
      // A call has no end of its own here; the colour of its wait runs to 15 minutes.
      ends={new Date(Date.parse(call.at) + 15 * 60_000).toISOString()}
      now={now}
      row={row}
    >
      <button
        type="button"
        disabled={busy}
        onClick={done}
        aria-label={`Done: Table ${call.table} has been seen to`}
        className="h-11 min-w-[7rem] rounded-md bg-primary-strong px-4 text-sm font-semibold text-white hover:bg-copper-800 active:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40 md:h-9 coarse:h-11"
      >
        Done
      </button>
    </RequestCard>
  );
}
