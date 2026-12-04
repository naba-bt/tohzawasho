// components/customer-menu/CallWaiter.tsx
// "Call a waiter" on the guest's menu (plan "staff notifications", 5.4). Calm and short.
//
// Where it sits:
// - CallWaiterPill: a small button at the right end of the Food / Drinks row, in the sticky header, so it is there
//   wherever the guest is in the menu. It says where the call is ("Waiter called").
// - CallWaiterDialog: the popup it opens, in the middle of the screen over a dimmed menu, so it has the guest's full
//   attention: ask ("Call a waiter?" Call a waiter / Not now), then "A waiter has been called" with OK, and Cancel
//   call while waiting. Refusals show inside it.
// - CallWaiterRow: the call as a row under the header, for a menu without both food and drinks (no such row). Its
//   button opens the same popup.
// - CallWaiterButton: one button in the Your picks sheet. Its refusals show under it, not on the menu.
//
// When staff press Done the guest's button simply goes back to "Call waiter".
"use client";

import { useRef } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ConciergeBell, Check, Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import type { WaiterCall } from "./useWaiterCall";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2";
const primary = cn("h-9 shrink-0 rounded-full bg-copper-700 px-4 text-sm font-bold text-white transition-colors hover:bg-copper-800 disabled:opacity-60", focusRing);
const quiet = cn("h-9 shrink-0 rounded-full px-3 text-sm font-semibold text-copper-900 underline-offset-2 hover:underline disabled:opacity-60", focusRing);

type Phase = "idle" | "called" | "on_the_way" | "unanswered" | "ended";

/** Marks the row under the header, so the popup can give focus back to it when its button has been replaced. */
const ROW = "data-call-waiter-row";

/** Where the guest is with the call. Staff pressing Done, or the guests cancelling, brings back the plain button. */
export function phase(call: WaiterCall["call"]): Phase {
  if (!call) return "idle";
  if (call.status === "open") return "called";
  if (call.status === "on_the_way") return "on_the_way"; // a call answered with On my way on the previous release
  if (call.reason === "unanswered") return "unanswered";
  if (call.reason === "guests_cancelled" || call.reason === "done") return "idle";
  return "ended";
}

/** The small button in the Food / Drinks row. */
export function CallWaiterPill({ waiter }: { waiter: WaiterCall }) {
  const now = phase(waiter.call);
  const waiting = now === "called" || now === "on_the_way";
  const Icon = now === "called" || now === "unanswered" ? Clock : now === "on_the_way" ? Check : ConciergeBell;
  const label = now === "called" ? "Waiter called" : now === "on_the_way" ? "On the way" : now === "unanswered" ? "No answer yet" : "Call waiter";
  return (
    <button
      type="button"
      data-call-waiter-pill=""
      onClick={waiter.openPanel}
      aria-haspopup="dialog"
      className={cn(
        "ml-auto inline-flex h-9 shrink-0 items-center gap-1.5 self-center rounded-full px-3 text-sm font-semibold transition-colors",
        waiting ? "bg-copper-700 text-white hover:bg-copper-800" : "bg-white text-copper-900 ring-1 ring-inset ring-copper-200 hover:bg-copper-50",
        focusRing,
      )}
    >
      <Icon className="size-4" strokeWidth={now === "on_the_way" ? 2.5 : 2} aria-hidden />
      {label}
    </button>
  );
}

/** The popup the Call waiter button opens: in the middle of the screen, over a dimmed menu. */
export function CallWaiterDialog({ waiter, tableNumber }: { waiter: WaiterCall; tableNumber: string }) {
  const now = phase(waiter.call);
  const message = waiter.message?.from === "menu" ? waiter.message.text : null;
  const waiting = now === "called" || now === "on_the_way";
  const Icon = now === "called" || now === "unanswered" ? Clock : now === "on_the_way" ? Check : ConciergeBell;
  const title =
    now === "called"
      ? "A waiter has been called"
      : now === "on_the_way"
        ? "A waiter is on the way"
        : now === "unanswered"
          ? "Nobody has answered yet"
          : "Call a waiter?";
  const body =
    now === "unanswered"
      ? "Call again, or wave to the staff."
      : now === "on_the_way"
        ? `Someone is coming to Table ${tableNumber}.`
        : `Someone will come to Table ${tableNumber}.`;
  const big = cn("h-12 w-full rounded-full text-base font-bold transition-colors disabled:opacity-60", focusRing);
  // The buttons that open this popup are not Dialog.Triggers (the pill and the row live elsewhere in the page), and a
  // modal Radix dialog only gives focus back to its trigger. So keep what had focus when it opened and give focus back
  // to it on close: a keyboard user lands on Call waiter again, not at the top of the page.
  const opener = useRef<HTMLElement | null>(null);

  return (
    <Dialog.Root open={waiter.panel} onOpenChange={(open) => (open ? waiter.openPanel() : waiter.closePanel())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        <Dialog.Content
          data-call-waiter-dialog=""
          onOpenAutoFocus={() => {
            const el = document.activeElement;
            opener.current = el instanceof HTMLElement && el !== document.body ? el : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const was = opener.current;
            opener.current = null;
            if (!was) return; // opened by a tap that did not focus the button (iPhone): nothing to give back
            // The row swaps its button for a status line after a call, so the opener may be gone: use the row's button.
            const to = was.isConnected ? was : document.querySelector<HTMLElement>(`[${ROW}] button:not([disabled])`);
            to?.focus();
          }}
          className="font-menu fixed left-1/2 top-1/2 z-[51] w-[calc(100%-2.5rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-3xl bg-white px-6 pb-6 pt-7 text-center outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95">
          <span
            className={cn(
              "mx-auto flex size-14 items-center justify-center rounded-full",
              waiting ? "bg-copper-700 text-white" : "bg-copper-50 text-copper-800",
            )}
          >
            <Icon className="size-6" strokeWidth={now === "on_the_way" ? 2.5 : 2} aria-hidden />
          </span>
          <Dialog.Title className="mt-4 text-xl font-extrabold tracking-[-0.02em] text-text">{title}</Dialog.Title>
          <Dialog.Description className="mt-1.5 text-[0.9375rem] leading-snug text-stone-600">{body}</Dialog.Description>
          {message && (
            <p role="alert" className="mt-4 rounded-xl bg-copper-50 px-3.5 py-2.5 text-sm text-copper-900">
              {message}
            </p>
          )}
          <div className="mt-6 flex flex-col gap-2">
            {waiting ? (
              <>
                <Dialog.Close className={cn(big, "bg-copper-700 text-white hover:bg-copper-800")}>OK</Dialog.Close>
                {now === "called" && (
                  <button
                    type="button"
                    onClick={() => waiter.cancel("menu")}
                    disabled={waiter.busy}
                    className={cn(big, "text-copper-900 hover:bg-copper-50")}
                  >
                    Cancel call
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => waiter.callWaiter("menu")}
                  disabled={waiter.busy}
                  className={cn(big, "bg-copper-700 text-white hover:bg-copper-800")}
                >
                  {waiter.busy ? "Calling…" : now === "unanswered" ? "Call again" : "Call a waiter"}
                </button>
                <Dialog.Close className={cn(big, "text-copper-900 hover:bg-copper-50")}>Not now</Dialog.Close>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The call as one row under the header, for a menu that has no Food / Drinks row to hold the pill. */
export function CallWaiterRow({ waiter }: { waiter: WaiterCall }) {
  const now = phase(waiter.call);
  // A refusal from the popup shows in the popup; one from the row's own Cancel shows here.
  const message = waiter.message?.from === "menu" && !waiter.panel ? waiter.message.text : null;

  return (
    <div {...{ [ROW]: "" }} className="font-menu mx-4 mt-3" aria-live="polite">
      {now === "called" ? (
        <Status icon={<Clock className="size-4" aria-hidden />} text="A waiter has been called.">
          <button type="button" onClick={() => waiter.cancel("menu")} disabled={waiter.busy} className={quiet}>
            Cancel
          </button>
        </Status>
      ) : now === "on_the_way" ? (
        <Status icon={<Check className="size-4" strokeWidth={2.5} aria-hidden />} text="A waiter is on the way." />
      ) : now === "unanswered" ? (
        <Status icon={<Clock className="size-4" aria-hidden />} text="Nobody has answered yet. Call again, or wave to the staff.">
          <button type="button" onClick={waiter.openPanel} disabled={waiter.busy} className={primary}>
            Call again
          </button>
        </Status>
      ) : (
        <div className="flex items-center gap-3">
          {now === "ended" && <span className="min-w-0 flex-1 text-sm text-stone-600">This call has ended.</span>}
          <button
            type="button"
            onClick={waiter.openPanel}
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
      {message && (
        <p role="alert" className="mt-2 rounded-xl bg-copper-50 px-3.5 py-2 text-[0.8125rem] text-copper-900">
          {message}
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
  const message = waiter.message?.from === "picks" ? waiter.message.text : null;
  if (now === "called" || now === "on_the_way") {
    return (
      <p role="status" className="mt-2.5 flex items-center gap-2 text-[0.8125rem] font-semibold text-copper-900">
        {now === "called" ? <Clock className="size-4" aria-hidden /> : <Check className="size-4" strokeWidth={2.5} aria-hidden />}
        {now === "called" ? "A waiter has been called." : "A waiter is on the way."}
      </p>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => waiter.callWaiter("picks")}
        disabled={waiter.busy}
        className={cn(
          "mt-2.5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-copper-700 px-4 text-sm font-bold text-white transition-colors hover:bg-copper-800 disabled:opacity-60",
          focusRing,
        )}
      >
        <ConciergeBell className="size-4" aria-hidden />
        Call a waiter
      </button>
      {message && (
        <p role="alert" className="mt-2 rounded-xl bg-copper-50 px-3.5 py-2 text-[0.8125rem] text-copper-900">
          {message}
        </p>
      )}
    </>
  );
}
