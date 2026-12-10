// components/customer-menu/TableGate.tsx
// The steps between tapping Add and having a place at the table's shared list (plan 8.1, 8.3): a name,
// the question "this table already has an order, ask to join?", and the wait for an answer. Plain words,
// one question at a time.
"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { elsewhereNotice } from "./elsewhereWords";
import type { SharedOrder } from "./useSharedOrder";

const MAX_NAME = 20;

const buttonClass =
  "flex h-12 w-full items-center justify-center rounded-full bg-copper-700 px-6 text-base font-bold text-white transition-colors hover:bg-copper-800 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2";
const quietButtonClass =
  "flex h-12 w-full items-center justify-center rounded-full px-6 text-base font-semibold text-stone-600 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700";

export function TableGate({ order, tableNumber }: { order: SharedOrder; tableNumber: string }) {
  const { gate } = order;
  const visitor = order.snapshot?.view.state === "visitor" ? order.snapshot.view : null;
  // One name for the whole walk from "your name" to "ask to join": it is typed once. Someone who was told no
  // finds the name they gave already in the box, so asking again takes one tap.
  const [typed, setName] = useState<string | null>(null);
  const name = typed ?? visitor?.nickname ?? "";
  // A phone that already has an order at another table is told before it gives a name here. Never a block, and it can be
  // put away (a host may order for two tables).
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const elsewhere = noticeDismissed || (gate !== "name" && gate !== "join" && gate !== "newGroup" && gate !== "stale") ? null : elsewhereNotice(order.snapshot?.elsewhere);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    // On "New at Table X?" the main button (Yes) is the one a Return key press means.
    void order.submitName(name, gate === "newGroup" ? "newGroup" : undefined);
  };
  const resumeWaiting = order.resumeWaiting;
  // Who started the order, in the words of each screen: by name when it is known, else as "the person who started it".
  const captain = order.captainName;
  // The No is put on the person who said it, by the name they gave, never on whoever is captain now.
  const decider = visitor?.declinedBy ?? "The person who started this order";

  let title = "";
  let body: React.ReactNode = null;
  if (gate === "name") {
    title = order.canResume ? "Open this table again?" : "Your name for this table";
    body = (
      <>
        <p className="mt-1 text-sm text-stone-600">
          {order.canResume
            ? "Your table was closed after a while. The owner will confirm in a moment. "
            : ""}
          {/* The guest is told who sees the name (plan next-party 3.7): the version of these words is sent with every
              request (lib/sessions/name-notice.ts), so the owner only ever sees a name given under them. */}
          Your friends and the restaurant see it while you are at the table. It is deleted when the table closes.
        </p>
        <NameField name={name} setName={setName} error={order.gateError} />
        <button type="submit" disabled={order.busy} className={`${buttonClass} mt-4`}>
          {order.canResume ? "Ask the owner" : "Continue"}
        </button>
      </>
    );
  } else if (gate === "join") {
    title = `Table ${tableNumber} already has an order`;
    body = (
      <>
        <p className="mt-1 text-sm text-stone-600">
          {/* anyone already at the table can let them in (plan next-party 3.9) */}
          {captain
            ? `${captain} started this order. Ask to join and someone at the table will let you in; your dishes go on the same list.`
            : "Ask to join. Someone at the table will let you in, and your dishes go on the same list."}
        </p>
        <GivenName name={name} setName={setName} error={order.gateError} />
        <button type="submit" disabled={order.busy} className={`${buttonClass} mt-4`}>
          {/* the name says which group this is (a friend recognises it), not who decides: anyone there lets them in */}
          {captain ? `Ask to join ${captain}'s table` : "Ask to join"}
        </button>
      </>
    );
  } else if (gate === "stale") {
    // The order there is a draft nobody has touched for a while: its owner may have gone. Nothing about the dishes is
    // told, only how long it has been quiet. "With them" asks the table as ever; "new here" goes to the restaurant at once,
    // which may give this phone the table. Return means "with them": the safer of the two.
    title = `Table ${tableNumber} has an unsent list`;
    body = (
      <>
        <p className="mt-1 text-sm text-stone-600">
          {captain ? `${captain} started a list here` : "Someone started a list here"}, but nobody has touched it for {staleWords(order.staleMinutes)} and nothing was sent. Are you with them?
        </p>
        <GivenName name={name} setName={setName} error={order.gateError} />
        <button type="submit" disabled={order.busy} className={`${buttonClass} mt-4`}>
          {captain ? `I'm with ${captain}` : "I'm with them"}
        </button>
        <button
          type="button"
          disabled={order.busy}
          onClick={() => void order.submitName(name, "newHere")}
          className="mt-2 flex h-12 w-full items-center justify-center rounded-full border border-stone-300 px-6 text-base font-bold text-text transition-colors hover:bg-stone-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
        >
          I&rsquo;m new here
        </button>
        <p className="mt-2 text-center text-xs text-stone-500">New here? The restaurant is told straight away and can give you the table.</p>
      </>
    );
  } else if (gate === "newGroup") {
    // The group before them has finished eating (decided on the server; the phone only learns yes or no, plan next-party
    // 3.2, D24). A wrong tap costs nothing: the new group's first order still goes to the owner for Accept.
    title = `New at Table ${tableNumber}?`;
    body = (
      <>
        <p className="mt-1 text-sm text-stone-600">The group before you has finished eating.</p>
        <button type="submit" disabled={order.busy} className={`${buttonClass} mt-4`}>
          Yes, start our own order
        </button>
        <button
          type="button"
          disabled={order.busy}
          onClick={() => void order.submitName(name, "join")}
          className={`${quietButtonClass} mt-1`}
        >
          {captain ? `No, join ${captain}'s table` : "No, join their table"}
        </button>
        {order.gateError && (
          <p role="alert" className="mt-2 text-sm font-medium text-red-700">
            {order.gateError}
          </p>
        )}
      </>
    );
  } else if (gate === "waiting") {
    title = resumeWaiting ? "The owner will confirm in a moment" : "Waiting to be let in";
    body = (
      <>
        <p className="mt-1 text-sm text-stone-600">
          {resumeWaiting
            ? "Your table opens as soon as they answer. If it takes long, please ask at the counter."
            : visitor?.newHere
              ? "The restaurant has been told you are new here. They can give you the table. Your dish will be added once you are in."
              : "Waiting for someone at the table to let you in. Your dish will be added once you are in."}
        </p>
        {visitor && <p className="mt-3 text-sm font-semibold text-text">You are Guest {visitor.guestNumber}</p>}
        <button type="button" onClick={order.closeGate} className={`${quietButtonClass} mt-3`}>
          Keep browsing the menu
        </button>
      </>
    );
  } else if (gate === "declined") {
    // The phone asked to join and no one let it in (the captain said no, maybe by mistake, or the owner did, or
    // nobody answered in time), or it was taken off the table. Either way the friend can ask again from here.
    const answer = visitor?.answer;
    title =
      answer === "expired"
        ? "Nobody answered in time"
        : answer === "table_given"
          ? "The table was given to someone else"
          : answer === "removed"
            ? "You were taken off this table"
            : "You were not let in";
    body = (
      <>
        <p className="mt-1 text-sm text-stone-600">
          {answer === "captain_declined"
            ? `${decider} said no. If that was a mistake, ask to join again.`
            : answer === "owner_declined"
              ? "The restaurant said no. If that was a mistake, ask to join again."
              : answer === "table_given"
                ? "The restaurant gave this table to someone else, and the list that was here was cleared. If you are still here, ask to join again."
                : answer === "removed"
                  ? "You were removed from this order. If that was a mistake, ask to join again."
                  : "Nobody answered in time. Ask to join again."}
        </p>
        <GivenName name={name} setName={setName} error={order.gateError} />
        <button type="submit" disabled={order.busy} className={`${buttonClass} mt-4`}>
          {captain ? `Ask to join ${captain}'s table again` : "Ask to join again"}
        </button>
        <button type="button" onClick={order.closeGate} className={`${quietButtonClass} mt-1`}>
          Not now
        </button>
      </>
    );
  }

  return (
    <Dialog.Root open={gate !== null} onOpenChange={(open) => !open && order.closeGate()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        <Dialog.Content
          aria-describedby={undefined}
          className="font-menu fixed inset-x-0 bottom-0 z-[51] mx-auto w-full max-w-lg rounded-t-[1.75rem] bg-white px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5 shadow-[0_-8px_32px_rgba(4,4,3,0.18)] outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom data-[state=open]:duration-300 data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=closed]:duration-200 sm:inset-0 sm:m-auto sm:h-fit sm:w-[calc(100%-3rem)] sm:rounded-[1.75rem]"
        >
          <form onSubmit={submit}>
            <div className="flex items-start justify-between gap-4">
              <Dialog.Title className="text-xl font-extrabold tracking-[-0.02em] text-text">{title}</Dialog.Title>
              <Dialog.Close
                aria-label="Close"
                className="-mr-1 -mt-1 flex size-11 shrink-0 items-center justify-center rounded-full bg-stone-100 text-stone-800 transition-colors hover:bg-stone-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
              >
                <X className="size-5" aria-hidden />
              </Dialog.Close>
            </div>
            {elsewhere && (
              <div role="note" className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-stone-800">
                <p>{elsewhere.text}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                  {elsewhere.links.map((link) => (
                    <a key={link.href} href={link.href} className="font-semibold text-copper-800 underline underline-offset-2">
                      {link.label}
                    </a>
                  ))}
                  <button type="button" onClick={() => setNoticeDismissed(true)} className="font-semibold text-stone-600 underline underline-offset-2">
                    Continue here
                  </button>
                </div>
              </div>
            )}
            {body}
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// "20 minutes" the unsent list of a left-behind draft has been left alone; the server only says so from 5 minutes on.
function staleWords(minutes: number | null): string {
  if (minutes === null) return "a while";
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

/**
 * The name on the screens after the first one ("ask to join", "are you with them?", "ask again"). The guest already gave it
 * (or it is the one this phone used before), so it is not asked for a second time: it is shown with a way to change it.
 * The box comes back when there is no name yet, when the server refused the name, or when the guest taps Change.
 */
function GivenName({ name, setName, error }: { name: string; setName: (name: string) => void; error: string | null }) {
  const [changing, setChanging] = useState(false);
  if (changing || error || !name.trim()) return <NameField name={name} setName={setName} error={error} />;
  return (
    <p className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-stone-50 px-3.5 py-3 text-base text-text">
      <span className="min-w-0 truncate">
        Joining as <span className="font-semibold">{name.trim()}</span>
      </span>
      <button
        type="button"
        onClick={() => setChanging(true)}
        className="-my-2 h-11 shrink-0 rounded-full px-2 text-sm font-semibold text-copper-800 hover:text-copper-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
      >
        Change
      </button>
    </p>
  );
}

function NameField({ name, setName, error }: { name: string; setName: (name: string) => void; error: string | null }) {
  return (
    <div className="mt-4">
      <label htmlFor="table-name" className="sr-only">
        Your name
      </label>
      <input
        id="table-name"
        autoFocus
        autoComplete="off"
        maxLength={MAX_NAME}
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Your name"
        // 16px at least: a smaller field makes iPhones zoom in.
        className="block h-12 w-full rounded-xl border border-stone-200 bg-white px-3.5 text-base text-text placeholder:text-stone-400 transition-colors focus:border-copper-700 focus:outline-none"
      />
      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
