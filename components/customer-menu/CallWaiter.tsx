// components/customer-menu/CallWaiter.tsx
// "Call a waiter" on the guest's menu (plan "staff notifications", 5.4). One slim row under the header, in the same
// copper as the menu's notices, and one button in the Your picks sheet. Calm and short:
//
//   idle           [bell] Call a waiter
//   confirm        Call a waiter to Table 5?        [Call] [Not now]
//   called         A waiter has been called.        Cancel
//   on the way     A waiter is on the way.
//   unanswered     Nobody has answered yet. Call again, or wave to the staff.   [Call again]
//   ended          This call has ended.             [Call a waiter]
"use client";

import { useState } from "react";
import { ConciergeBell, Check, Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import type { WaiterCall } from "./useWaiterCall";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2";
const primary = cn("h-9 shrink-0 rounded-full bg-copper-700 px-4 text-sm font-bold text-white transition-colors hover:bg-copper-800 disabled:opacity-60", focusRing);
const quiet = cn("h-9 shrink-0 rounded-full px-3 text-sm font-semibold text-copper-900 underline-offset-2 hover:underline disabled:opacity-60", focusRing);

/** Where the guest is with the call, in the words above. */
function phase(call: WaiterCall["call"]): "idle" | "called" | "on_the_way" | "unanswered" | "ended" {
  if (!call) return "idle";
  if (call.status === "open") return "called";
  if (call.status === "on_the_way") return "on_the_way";
  if (call.reason === "unanswered") return "unanswered";
  if (call.reason === "guests_cancelled") return "idle";
  return "ended";
}

export function CallWaiterRow({ waiter, tableNumber }: { waiter: WaiterCall; tableNumber: string }) {
  const [confirming, setConfirming] = useState(false);
  const now = phase(waiter.call);
  const call = async () => {
    setConfirming(false);
    await waiter.callWaiter();
  };

  return (
    <div className="font-menu mx-4 mt-3" aria-live="polite">
      {confirming ? (
        <div className="flex items-center gap-3 rounded-2xl bg-copper-50 px-4 py-2.5 text-sm text-copper-900">
          <span className="min-w-0 flex-1 font-semibold">Call a waiter to Table {tableNumber}?</span>
          <button type="button" onClick={call} disabled={waiter.busy} className={primary}>
            Call
          </button>
          <button type="button" onClick={() => setConfirming(false)} className={quiet}>
            Not now
          </button>
        </div>
      ) : now === "called" ? (
        <Status icon={<Clock className="size-4" aria-hidden />} text="A waiter has been called.">
          <button type="button" onClick={waiter.cancel} disabled={waiter.busy} className={quiet}>
            Cancel
          </button>
        </Status>
      ) : now === "on_the_way" ? (
        <Status icon={<Check className="size-4" strokeWidth={2.5} aria-hidden />} text="A waiter is on the way." />
      ) : now === "unanswered" ? (
        <Status icon={<Clock className="size-4" aria-hidden />} text="Nobody has answered yet. Call again, or wave to the staff.">
          <button type="button" onClick={() => setConfirming(true)} disabled={waiter.busy} className={primary}>
            Call again
          </button>
        </Status>
      ) : (
        <div className="flex items-center gap-3">
          {now === "ended" && <span className="min-w-0 flex-1 text-sm text-stone-600">This call has ended.</span>}
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={waiter.busy}
            className={cn(
              "inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-white px-3.5 text-sm font-semibold text-copper-900 ring-1 ring-inset ring-copper-200 transition-colors hover:bg-copper-50 disabled:opacity-60",
              focusRing,
            )}
          >
            <ConciergeBell className="size-4" aria-hidden />
            Call a waiter
          </button>
        </div>
      )}
      {waiter.message && (
        <p role="alert" className="mt-2 rounded-xl bg-copper-50 px-3.5 py-2 text-[0.8125rem] text-copper-900">
          {waiter.message}
        </p>
      )}
    </div>
  );
}

function Status({ icon, text, children }: { icon: React.ReactNode; text: string; children?: React.ReactNode }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-2xl bg-copper-50 px-4 py-2.5 text-sm text-copper-900">
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 font-semibold">{text}</span>
      {children}
    </div>
  );
}

/** The same call from the Your picks sheet: one button under "show this list to your waiter", or where the call is. */
export function CallWaiterButton({ waiter }: { waiter: WaiterCall }) {
  const now = phase(waiter.call);
  if (now === "called" || now === "on_the_way") {
    return (
      <p role="status" className="mt-2.5 flex items-center gap-2 text-[0.8125rem] font-semibold text-copper-900">
        {now === "called" ? <Clock className="size-4" aria-hidden /> : <Check className="size-4" strokeWidth={2.5} aria-hidden />}
        {now === "called" ? "A waiter has been called." : "A waiter is on the way."}
      </p>
    );
  }
  return (
    <button
      type="button"
      onClick={waiter.callWaiter}
      disabled={waiter.busy}
      className={cn(
        "mt-2.5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-copper-700 px-4 text-sm font-bold text-white transition-colors hover:bg-copper-800 disabled:opacity-60",
        focusRing,
      )}
    >
      <ConciergeBell className="size-4" aria-hidden />
      Call a waiter
    </button>
  );
}
