// components/customer-menu/useWaiterCall.ts
// "Call a waiter" on a guest's phone (plan "staff notifications", 5.4). The talking to the server, and the rule that a
// late answer never overwrites a newer one, are in lib/client/guest-call.ts; this hook puts them on the screen:
// it reads once when calls are on (a reload finds its call), every 10 s while on a call and when the screen comes
// back, so a call that staff closed clears without a refresh.
//
// A refusal ("Please wait a moment…") is shown where it was asked from: the menu's button, or the one in Your picks.
// `panel` is the popup the menu's button opens (ask, then Call; Cancel while waiting), over a dimmed menu.
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { guestCallClient, type GuestCall, type GuestCallClient } from "@/lib/client/guest-call";

export type { GuestCall } from "@/lib/client/guest-call";

const POLL_MS = 10_000;

/** Where the guest tapped: the menu's button (and its box), or the button in Your picks. */
export type CallFrom = "menu" | "picks";

export function useWaiterCall(token: string, enabled: boolean) {
  const base = `/api/t/${encodeURIComponent(token)}`;
  const [call, setCall] = useState<GuestCall | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; from: CallFrom } | null>(null);
  const [panel, setPanel] = useState(false);
  // One client per table link; leaving the page or the table stops it, so its late answers are dropped.
  const client = useRef<GuestCallClient | null>(null);
  useEffect(() => {
    const mine = guestCallClient({ base, show: setCall });
    client.current = mine;
    return () => {
      mine.stop();
      if (client.current === mine) client.current = null;
    };
  }, [base]);

  // Read once when calls are on, and keep reading while on a call.
  const active = call?.status === "open" || call?.status === "on_the_way";
  useEffect(() => {
    if (!enabled) return;
    const first = setTimeout(() => void client.current?.read(), 0);
    return () => clearTimeout(first);
  }, [enabled, base]);
  useEffect(() => {
    if (!active) return;
    const read = () => void client.current?.read();
    const poll = setInterval(read, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active, base]);

  const act = async (kind: "call" | "cancel", from: CallFrom) => {
    const current = client.current;
    if (!current) return;
    setBusy(true);
    setMessage(null);
    try {
      const said = await current.act(kind);
      if (said === undefined) return; // the page moved on
      setMessage(said ? { text: said, from } : null);
      // A call that went through stays in the popup, which now says so (OK closes it); a cancel closes it. A refusal
      // stays where it was asked.
      if (!said && kind === "cancel") setPanel(false);
    } finally {
      setBusy(false);
    }
  };

  const openPanel = useCallback(() => {
    setMessage(null);
    setPanel(true);
  }, []);
  const closePanel = useCallback(() => {
    setPanel(false);
    setMessage((m) => (m?.from === "menu" ? null : m));
  }, []);

  return {
    call,
    busy,
    /** The last refusal, and where it was asked from; shown only there. */
    message,
    panel,
    openPanel,
    closePanel,
    callWaiter: (from: CallFrom) => act("call", from),
    cancel: (from: CallFrom) => act("cancel", from),
  };
}

export type WaiterCall = ReturnType<typeof useWaiterCall>;
