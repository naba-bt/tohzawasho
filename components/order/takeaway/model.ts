"use client";

// The takeaway orders on the Orders screen: what the server says is open (getTakeaways), kept fresh the way the table list
// is (a live event, the window coming back into view, and a slow poll), and the one-tap actions on them. Placing and
// changing a takeaway live in NewTakeawayPanel; the packaging list in PackagingListDialog.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelTakeaway,
  getPackagingOptions,
  getTakeaways,
  handOverTakeaway,
} from "@/lib/actions/takeaway/actions";
import { getCheckoutQuote, recordPayment } from "@/lib/actions/payment/actions";
import { updateItemStatus } from "@/lib/actions/order/actions";
import { attempt } from "@/lib/client/stale-build";
import { chargesFor, fromCents, toCents } from "@/lib/billing/money";
import type { OpenTakeaway, PackagingOptionRow } from "@/lib/orders/takeaway";
import type { BankName, ItemStatus } from "@/lib/types/order";

export * from "./bill";
import type { PackagingOption, Rates, Takeaway } from "./bill";

export const minutesSince = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));

let counter = 0;
/** A key for a line that exists only on this screen until it is saved. */
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++counter}`;

export type ActionResult = { ok: true } | { ok: false; error: string };
const CANT_REACH = "We could not reach the server. Look at the takeaway before you try again.";

const POLL_MS = 30_000;
const NO_RATES: Rates = { gst: 0, service: 0 };

/**
 * The open takeaways. `enabled` false (the server switch is off, or this person does not take takeaway orders): nothing is
 * read. `refresh` is for the page to call when a live event says a takeaway changed.
 */
export function useTakeaways(enabled: boolean) {
  const [takeaways, setTakeaways] = useState<Takeaway[]>([]);
  const [rates, setRates] = useState<Rates>(NO_RATES);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The reads are not queued, so an older answer can arrive after a newer one: only the newest one is used.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const mine = ++latest.current;
    const read = await attempt(() => getTakeaways());
    if (mine !== latest.current) return;
    if (!read.ok) {
      if (!read.stale) setError("Can't reach the server. The takeaways shown may be out of date.");
      return;
    }
    if (!read.value.success) {
      setError(read.value.error);
      return;
    }
    setError(null);
    setTakeaways(read.value.takeaways);
    setRates(read.value.rates);
    setLoaded(true);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const again = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = setInterval(again, POLL_MS);
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [enabled, refresh]);

  // Every action asks the server, then reads the list again so the screen shows what is really there.
  const run = useCallback(
    async (call: () => Promise<{ success: boolean; error?: string }>): Promise<ActionResult> => {
      const done = await attempt(call);
      if (!done.ok) return { ok: false, error: done.stale ? "This screen is out of date. Reload it to continue." : CANT_REACH };
      await refresh();
      return done.value.success ? { ok: true } : { ok: false, error: done.value.error ?? "That did not work." };
    },
    [refresh],
  );

  const handOver = useCallback((id: string) => run(() => handOverTakeaway({ order_id: id })), [run]);
  const cancel = useCallback((id: string) => run(() => cancelTakeaway({ order_id: id })), [run]);
  const setItemStatus = useCallback(
    (t: Takeaway, lineId: string, status: ItemStatus) => {
      const line = t.items.find((i) => i.line_id === lineId);
      if (!line) return Promise.resolve<ActionResult>({ ok: false, error: "That dish is no longer on the order." });
      return run(() => updateItemStatus({ order_id: t.id, line_id: lineId, menu_item_id: line.menu_item_id, size_id: line.size_id, status }));
    },
    [run],
  );

  /** Take the payment for the whole bill. `requestId` stays the same for one attempt, so pressing again never pays twice. */
  const pay = useCallback(
    (t: { id: string; phone: string }, how: { method: BankName; journal: string; requestId: string }) =>
      run(async () => {
        const quoted = await getCheckoutQuote(t.id);
        if (!quoted.success || !quoted.quote) return { success: false, error: quoted.error ?? "Could not read the bill" };
        const cash = how.method === "Cash";
        const result = await recordPayment({
          order_id: t.id,
          request_id: how.requestId,
          quote_fingerprint: quoted.quote.fingerprint,
          payment_mode: "pay_all",
          split_strategy: "none",
          participants: [
            {
              participant_id: crypto.randomUUID(),
              person_index: 1,
              phone_number: t.phone,
              bank_name: how.method,
              ...(cash ? {} : { journal_number: how.journal.trim() }),
              amount: quoted.quote.total,
            },
          ],
        });
        // The bill changed after it was read (a dish was added at the same moment): nothing was paid; look again.
        if (!result.success && result.code === "changed") {
          return { success: false, error: "The bill changed while you were paying. Check the total and try again." };
        }
        return result;
      }),
    [run],
  );

  return { takeaways, rates, loaded, error, refresh, handOver, cancel, setItemStatus, pay };
}

/** The owner's packaging list. `reload` after it was changed. */
export function usePackagingList(enabled: boolean) {
  const [list, setList] = useState<PackagingOption[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const read = await attempt(() => getPackagingOptions());
    if (!read.ok || !read.value.success) {
      setFailed(true);
      return;
    }
    setFailed(false);
    setList(read.value.options);
    setLoaded(true);
  }, [enabled]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  return { list, loaded, failed, reload };
}
