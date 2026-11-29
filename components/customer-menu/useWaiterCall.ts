// components/customer-menu/useWaiterCall.ts
// "Call a waiter" on a guest's phone (plan "staff notifications", 5.4). Talks to /api/t/<token>/call*:
//
// - a key first (/call-identity), so a call whose answer is lost still belongs to this phone;
// - every Call and Cancel carries a request id made once per tap and kept until a real answer arrives: a retry, or a
//   tap after a failed attempt, sends the same id, so the server answers it once and never makes a second call;
// - while on a call it reads the call's state every 10 s (and when the screen comes back), so "A waiter is on the way"
//   shows without a refresh; on load it reads once, so a reload finds the call.
"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type GuestCall = { callId: string; status: "open" | "on_the_way" | "ended"; reason: string | null };

const POLL_MS = 10_000;
const RETRY_MS = 1_500;

const MESSAGES: Record<string, string> = {
  cooldown: "Please wait a moment before calling again.",
  limit: "Too many calls from this table just now. Please wave to the staff.",
  switched_off: "Calling a waiter is not available right now.",
  not_found: "This table's link is no longer active.",
  network: "We couldn't reach the restaurant. Check your connection and try again.",
};

type Answer = { ok: boolean; reason?: string; call?: GuestCall | null };

async function send(url: string, method: string, body?: unknown): Promise<{ status: number; data: Answer } | null> {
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
}

const newRequestId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;

export function useWaiterCall(token: string, enabled: boolean) {
  const base = `/api/t/${encodeURIComponent(token)}`;
  const [call, setCall] = useState<GuestCall | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // One id per tap, kept until the server has really answered it.
  const pending = useRef<{ call: string | null; cancel: string | null }>({ call: null, cancel: null });
  // The phone holds a call key confirmed by the server (asked once per page, before the first Call).
  const identified = useRef(false);

  const read = useCallback(async () => {
    const answer = await send(`${base}/call`, "GET");
    if (answer?.data.ok) setCall(answer.data.call ?? null);
  }, [base]);

  // Read once when calls are on (a reload finds its call), and keep reading while on a call.
  const active = call?.status === "open" || call?.status === "on_the_way";
  useEffect(() => {
    if (!enabled) return;
    const first = setTimeout(read, 0);
    return () => clearTimeout(first);
  }, [enabled, read]);
  useEffect(() => {
    if (!active) return;
    const poll = setInterval(read, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void read();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active, read]);

  // One Call or Cancel: the same request id until an answer arrives; one quiet retry when the answer was lost.
  const act = async (kind: "call" | "cancel") => {
    setBusy(true);
    setMessage(null);
    const id = (pending.current[kind] ??= newRequestId());
    const method = kind === "call" ? "POST" : "DELETE";
    try {
      if (!identified.current && kind === "call") {
        const identity = await send(`${base}/call-identity`, "POST", {});
        identified.current = identity?.data.ok === true;
      }
      let answer: Awaited<ReturnType<typeof send>> = null;
      for (let attempt = 0; attempt < 2 && !answer; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, RETRY_MS));
        answer = await send(`${base}/call`, method, { clientRequestId: id });
        // No key yet (or the browser lost it): get one, then ask again with the same request id.
        if (answer?.status === 409 && answer.data.reason === "no_identity") {
          const identity = await send(`${base}/call-identity`, "POST", {});
          answer = identity?.data.ok ? await send(`${base}/call`, method, { clientRequestId: id }) : null;
        }
      }
      if (!answer) {
        setMessage(MESSAGES.network); // the id is kept: the next tap asks the same question
        return;
      }
      pending.current[kind] = null;
      if (answer.data.ok) setCall(answer.data.call ?? null);
      else setMessage(MESSAGES[answer.data.reason ?? ""] ?? MESSAGES.network);
    } finally {
      setBusy(false);
    }
  };

  return {
    call,
    busy,
    message,
    callWaiter: () => act("call"),
    cancel: () => act("cancel"),
    clearMessage: () => setMessage(null),
  };
}

export type WaiterCall = ReturnType<typeof useWaiterCall>;
