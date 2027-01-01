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
import { openReopeningSource } from "@/lib/client/reopening-source";
import type { BasketView } from "@/lib/sessions/basket";
import type { ElsewhereOrder } from "@/lib/sessions/elsewhere";
import type { ResumeOffer } from "@/lib/sessions/resume";
import type { MemberView } from "@/lib/sessions/service";
import type { TableOrderView } from "@/lib/sessions/table-order";
import type { RecordedVisitAnswer } from "@/lib/sessions/visit";
import { callApi, REQUEST_TIMEOUT_MS } from "./tableSessionApi";
import {
  browserTabStore,
  forgetLeftTable,
  leftTableFor,
  loadVisit,
  navigationType,
  returnedToLeftTable,
  saveVisit,
  visitToRecord,
  visitToSend,
} from "./visitNote";

export type SessionSnapshot = {
  view: MemberView;
  /** Only for a member of the table. */
  basket: BasketView | null;
  order: TableOrderView | null;
  /** Only for a browser that is at no table: whether its closed table can be continued. */
  resume: ResumeOffer | null;
  /** Only for a browser that is at no table here: the other tables where this phone already has an order (a notice, never a block). */
  elsewhere: ElsewhereOrder[];
  /** The visit this tab recorded is over (plan next-party 3.8): the screen thanks the guests and leaves the table. */
  visitEnded?: RecordedVisitAnswer;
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
  // Set once the visit this tab recorded is over (plan next-party 3.8): from then on nothing at the table is read or
  // changed by this tab.
  const endedRef = useRef(false);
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

  // The tab is on a table it left: stop using the table and thank the guests (nothing else is applied or read).
  const markEnded = useCallback((ended: RecordedVisitAnswer): SessionSnapshot => {
    endedRef.current = true;
    const left: SessionSnapshot = {
      ...(snapshotRef.current ?? { view: { state: "none" }, basket: null, order: null, resume: null, elsewhere: [] }),
      visitEnded: ended,
    };
    snapshotRef.current = left;
    setSnapshot(left);
    return left;
  }, []);

  // Set when the browser brings this page back from its memory (the Back button): such a page may show a table the tab left.
  const restoredRef = useRef(false);

  // Back, forward or a restored page at a table this tab already left: it leaves again at once. A link typed or scanned
  // again ("navigate", "reload") is a new visit, so the table is forgotten there.
  const leaveIfReturned = useCallback((): SessionSnapshot | null => {
    const store = browserTabStore();
    const navigation = navigationType();
    const left = leftTableFor(store, tableId);
    const returned = returnedToLeftTable({ navigation, restored: restoredRef.current, left });
    if (returned) return markEnded({ ended: true, businessId: returned.businessId, tableNumber: returned.tableNumber });
    if (left && navigation !== "back_forward" && !restoredRef.current) forgetLeftTable(store, tableId);
    return null;
  }, [tableId, markEnded]);

  const refresh = useCallback(async (): Promise<SessionSnapshot | null> => {
    if (endedRef.current) return snapshotRef.current;
    const returned = leaveIfReturned();
    if (returned) return returned;
    if (inflight.current > 0) return snapshotRef.current; // the last change asks again when it is done
    const ticket = ++asked.current;
    const mark = epoch.current;
    // The visit this tab was in at this table, so the server can say whether it is over (never the cookie's).
    const visit = visitToSend(loadVisit(browserTabStore()), tableId);
    const result = await callApi("/api/table-session", "GET", undefined, tableId, REQUEST_TIMEOUT_MS, visit ? { "X-Visit-Id": visit } : undefined);
    const ended = result.ok ? (result.recordedVisit as RecordedVisitAnswer | undefined) : undefined;
    if (ended?.ended) {
      // Before anything else at the table is used: the guests are thanked, and nothing of this answer is applied
      // (onApplied is not called, so no dish waiting to be added is added).
      return markEnded(ended);
    }
    if (!result.ok || !result.view) return snapshotRef.current;
    if (ticket !== asked.current || inflight.current > 0 || epoch.current !== mark) return snapshotRef.current;
    const next: SessionSnapshot = {
      view: result.view as MemberView,
      basket: (result.basket as BasketView | undefined) ?? null,
      order: (result.order as TableOrderView | undefined) ?? null,
      resume: (result.resume as ResumeOffer | undefined) ?? null,
      elsewhere: (result.elsewhere as ElsewhereOrder[] | undefined) ?? [],
    };
    // Let in at this table: this is the visit the tab is in now.
    const record = visitToRecord(next.view as { state: string; tableId?: string; visitId?: string }, tableId);
    if (record) saveVisit(browserTabStore(), record);
    const before = snapshotRef.current;
    snapshotRef.current = next;
    setSnapshot(next);
    appliedRef.current?.(before, next);
    return next;
  }, [tableId, markEnded, leaveIfReturned]);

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
    // The browser brought this page back from its memory (Back button): ask again at once, so a table this tab left leaves.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      restoredRef.current = true;
      void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
    };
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
    const ask = () => void refresh();
    const stream = openReopeningSource(`/api/table-session/stream?tableId=${encodeURIComponent(tableId)}`, (source) => {
      source.addEventListener("connected", ask);
      source.addEventListener("changed", ask);
      source.addEventListener("ended", ask);
    });
    const stop = every(BACKSTOP_MS);
    return () => {
      stream.close();
      stop();
    };
  }, [enabled, state, waiting, refresh, tableId]);

  // Read at the moment of a call, not from the last render: a change made in the instant the visit ended is stopped too.
  const hasEnded = useCallback(() => endedRef.current, []);

  return { snapshot, snapshotRef, refresh, run, hasEnded, visitEnded: snapshot?.visitEnded ?? null };
}
