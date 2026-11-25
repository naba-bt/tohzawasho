// components/customer-menu/useTableSession.ts
// What the server says about this phone at its table (GET /api/table-session), kept fresh.
//
// The stream (plan 14.6) carries no data, only "ask again", so everything shown still comes from the
// one answer the cookie is checked against. Changes this phone makes go one after another (a quick
// double tap is two changes in order, never two at once), and while any is on its way a fresh answer
// is not applied: it could still be the picture from before the change, and would undo what the guest
// just did. When the last change is done, the screen asks once more and shows the server's truth.
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { BasketView } from "@/lib/sessions/basket";
import type { ElsewhereOrder } from "@/lib/sessions/elsewhere";
import type { ResumeOffer } from "@/lib/sessions/resume";
import type { MemberView } from "@/lib/sessions/service";
import type { TableOrderView } from "@/lib/sessions/table-order";
import { callApi } from "./tableSessionApi";

export type SessionSnapshot = {
  view: MemberView;
  /** Only for a member of the table. */
  basket: BasketView | null;
  order: TableOrderView | null;
  /** Only for a browser that is at no table: whether its closed table can be continued. */
  resume: ResumeOffer | null;
  /** Only for a browser that is at no table here: the other tables where this phone already has an order (a notice, never a block). */
  elsewhere: ElsewhereOrder[];
};

// A signal can be missed (a phone asleep, a dropped connection), so a member asks again now and then.
const BACKSTOP_MS = 30_000;
// A browser waiting to be let in has no stream yet, so it asks more often.
const WAITING_MS = 3_000;

export function useTableSession(
  enabled: boolean,
  tableId: string,
  onApplied?: (before: SessionSnapshot | null, after: SessionSnapshot) => void,
) {
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const snapshotRef = useRef<SessionSnapshot | null>(null);
  const inflight = useRef(0);
  // Moves on every change starting or ending, so an answer that was asked for before a change is told apart.
  const epoch = useRef(0);
  // Only the newest question's answer is used.
  const asked = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const appliedRef = useRef(onApplied);
  useEffect(() => {
    appliedRef.current = onApplied;
  });

  const refresh = useCallback(async (): Promise<SessionSnapshot | null> => {
    if (inflight.current > 0) return snapshotRef.current; // the last change asks again when it is done
    const ticket = ++asked.current;
    const mark = epoch.current;
    const result = await callApi("/api/table-session", "GET", undefined, tableId);
    if (!result.ok || !result.view) return snapshotRef.current;
    if (ticket !== asked.current || inflight.current > 0 || epoch.current !== mark) return snapshotRef.current;
    const next: SessionSnapshot = {
      view: result.view as MemberView,
      basket: (result.basket as BasketView | undefined) ?? null,
      order: (result.order as TableOrderView | undefined) ?? null,
      resume: (result.resume as ResumeOffer | undefined) ?? null,
      elsewhere: (result.elsewhere as ElsewhereOrder[] | undefined) ?? [],
    };
    const before = snapshotRef.current;
    snapshotRef.current = next;
    setSnapshot(next);
    appliedRef.current?.(before, next);
    return next;
  }, [tableId]);

  // One change at a time, in the order the guest made them.
  const run = useCallback(
    <T>(change: () => Promise<T>): Promise<T> => {
      inflight.current++;
      epoch.current++;
      const result = chain.current.then(change);
      chain.current = result.catch(() => undefined);
      void result
        .catch(() => undefined)
        .then(() => {
          inflight.current--;
          epoch.current++;
          if (inflight.current === 0) void refresh();
        });
      return result;
    },
    [refresh],
  );

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled, refresh]);

  const state = snapshot?.view.state;
  // Polls only while an answer is awaited: once a No (or a timeout) is in, nothing changes until the guest asks again.
  const waiting =
    (snapshot?.view.state === "visitor" && snapshot.view.waiting) || snapshot?.resume?.state === "waiting";
  useEffect(() => {
    if (!enabled || !state) return;
    const every = (ms: number) => {
      const timer = setInterval(() => {
        if (document.visibilityState === "visible") void refresh();
      }, ms);
      return () => clearInterval(timer);
    };
    if (waiting) return every(WAITING_MS);
    if (state !== "member") return;
    const source = new EventSource(`/api/table-session/stream?tableId=${encodeURIComponent(tableId)}`);
    const ask = () => void refresh();
    source.addEventListener("connected", ask);
    source.addEventListener("changed", ask);
    source.addEventListener("ended", ask);
    const stop = every(BACKSTOP_MS);
    return () => {
      source.close();
      stop();
    };
  }, [enabled, state, waiting, refresh, tableId]);

  return { snapshot, snapshotRef, refresh, run };
}
