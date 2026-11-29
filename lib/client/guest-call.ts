// lib/client/guest-call.ts
// What a guest's phone knows about its "Call a waiter" (plan "staff notifications", 5.4), kept apart from React so the
// order of answers can be tested. components/customer-menu/useWaiterCall.ts wires it to the screen.
//
// Talks to /api/t/<token>/call*:
// - a key first (/call-identity), so a call whose answer is lost still belongs to this phone;
// - every Call and Cancel carries a request id made once per tap and kept until a real answer arrives: a retry, or a
//   tap after a failed attempt, sends the same id, so the server answers it once and never makes a second call;
// - reads (on load, every 10 s while on a call, when the screen comes back) show the call's state.
//
// Answers can arrive in any order, so each read and each Call or Cancel takes a number when it starts, and an answer
// is shown only if nothing that started later has been shown already. So a read that started before a Call cannot
// hide the call it made, and one that started before a Cancel cannot bring the cancelled call back. No read starts
// while a Call or Cancel is on its way (its answer is the newer one). After stop() (the page closed, or another table)
// nothing more is shown.

export type GuestCall = { callId: string; status: "open" | "on_the_way" | "ended"; reason: string | null };

type Answer = { ok: boolean; reason?: string; call?: GuestCall | null };
export type Send = (url: string, method: string, body?: unknown) => Promise<{ status: number; data: Answer } | null>;

const RETRY_MS = 1_500;

export const CALL_MESSAGES: Record<string, string> = {
  cooldown: "Please wait a moment before calling again.",
  limit: "Too many calls from this table just now. Please wave to the staff.",
  switched_off: "Calling a waiter is not available right now.",
  not_found: "This table's link is no longer active.",
  network: "We couldn't reach the restaurant. Check your connection and try again.",
};

export const sendJson: Send = async (url, method, body) => {
  try {
    const response = await fetch(url, {
      method,
      cache: "no-store",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: (await response.json().catch(() => ({ ok: false }))) as Answer };
  } catch {
    return null; // offline, or the answer was lost
  }
};

const newRequestId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;

export function guestCallClient(options: {
  base: string; // /api/t/<token>
  show: (call: GuestCall | null) => void;
  send?: Send;
  wait?: (ms: number) => Promise<void>;
  newId?: () => string;
}) {
  const { base, show } = options;
  const send = options.send ?? sendJson;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const newId = options.newId ?? newRequestId;

  let started = 0; // the number the last read or change started with
  let shown = 0; // the number of the answer on screen
  let changing = 0; // Calls and Cancels on their way
  let stopped = false;
  let identified = false; // the phone holds a call key the server confirmed (asked once, before the first Call)
  const pending: { call: string | null; cancel: string | null } = { call: null, cancel: null };

  /** Shows an answer if nothing newer is on screen; the older answers still on their way are then dropped. */
  const accept = (ticket: number, call: GuestCall | null) => {
    if (stopped || ticket <= shown) return;
    shown = ticket;
    show(call);
  };

  const read = async (): Promise<void> => {
    if (stopped || changing > 0) return;
    const mine = ++started;
    const answer = await send(`${base}/call`, "GET");
    if (answer?.data.ok) accept(mine, answer.data.call ?? null); // a failed read changes nothing
  };

  /**
   * One Call or Cancel: the same request id until an answer arrives; one quiet retry when the answer was lost. Returns
   * the message to show (null when it worked), or undefined once stopped.
   */
  const act = async (kind: "call" | "cancel"): Promise<string | null | undefined> => {
    if (stopped) return undefined;
    changing++;
    const mine = ++started;
    const id = (pending[kind] ??= newId());
    const method = kind === "call" ? "POST" : "DELETE";
    let refused = false;
    try {
      if (!identified && kind === "call") {
        const identity = await send(`${base}/call-identity`, "POST", {});
        identified = identity?.data.ok === true;
      }
      let answer: Awaited<ReturnType<Send>> = null;
      for (let attempt = 0; attempt < 2 && !answer && !stopped; attempt++) {
        if (attempt > 0) await wait(RETRY_MS);
        answer = await send(`${base}/call`, method, { clientRequestId: id });
        // No key yet (or the browser lost it): get one, then ask again with the same request id.
        if (answer?.status === 409 && answer.data.reason === "no_identity") {
          const identity = await send(`${base}/call-identity`, "POST", {});
          answer = identity?.data.ok ? await send(`${base}/call`, method, { clientRequestId: id }) : null;
        }
      }
      if (stopped) return undefined;
      if (!answer) return CALL_MESSAGES.network; // the id is kept: the next tap asks the same question
      pending[kind] = null;
      if (answer.data.ok) {
        accept(mine, answer.data.call ?? null);
        return null;
      }
      refused = true;
      return CALL_MESSAGES[answer.data.reason ?? ""] ?? CALL_MESSAGES.network;
    } finally {
      changing--;
      if (refused) void read(); // a refusal (switched off, say) may mean the call changed: read it afresh
    }
  };

  return {
    read,
    act,
    stop() {
      stopped = true;
    },
  };
}

export type GuestCallClient = ReturnType<typeof guestCallClient>;
