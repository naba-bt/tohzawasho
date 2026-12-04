"use client";

/**
 * useOrderRealtime
 *
 * Listens to the staff live stream (/api/orders/stream) and fires callbacks on order INSERT and UPDATE. The server
 * decides which business's orders are sent from the session cookie, so `businessId` here only controls whether to
 * subscribe (pass null to skip) and resubscribes if it changes.
 *
 * Every user of this hook in a tab shares ONE connection (lib/client/staff-stream.ts) instead of opening its own.
 *
 * Uses refs for callbacks so callers never need to stabilise them with useCallback: the latest version is always
 * called without re-subscribing.
 *
 * Events fired while the stream was down are not replayed, so `onResync` is called when the stream comes back, and
 * when the server says its own database listener came back ("resync"): the screen reads everything again. The order
 * page's background reconciliation still covers anything else.
 */

import { Order } from "@/lib/types/order";
import { subscribeStaffStream } from "@/lib/client/staff-stream";
import { useEffect, useRef } from "react";

interface UseOrderRealtimeOptions {
  /** The business_id to subscribe for. Pass null to skip. */
  businessId: string | null;
  /** Fired when a new order row is inserted. */
  onInsert?: (order: Order) => void;
  /** Fired when an existing order row is updated. */
  onUpdate?: (order: Order) => void;
  /**
   * Fired when a table session or a customer request changed. The event carries nothing: the screen
   * asks the server again (the owner's actions), which is where the data is checked.
   */
  onSessions?: () => void;
  /**
   * Fired when the station was announced something (a batch closed). The event has ids only; it can arrive
   * more than once (delivery is at least once), so `id` is what a screen deduplicates by.
   */
  onStation?: (event: StationSignal) => void;
  /** Changes may have been missed (a reconnect, here or on the server): read everything again. */
  onResync?: () => void;
}

export type StationSignal = { id: string; kind: string; station: "kitchen" | "bar" | null; batch_id: string | null };

type Callbacks = Omit<UseOrderRealtimeOptions, "businessId">;

const parse = <T,>(data: string): T | null => {
  try {
    return JSON.parse(data) as T;
  } catch {
    return null;
  }
};

export function useOrderRealtime({ businessId, ...callbacks }: UseOrderRealtimeOptions) {
  const latest = useRef<Callbacks>(callbacks);
  // After each render (not during it), so the latest callbacks are used without re-subscribing.
  useEffect(() => {
    latest.current = callbacks;
  });

  useEffect(() => {
    if (!businessId) return;
    return subscribeStaffStream(({ type, data }) => {
      const on = latest.current;
      if (type === "insert" || type === "update") {
        const order = parse<Order>(data);
        if (!order) return;
        if (type === "insert") on.onInsert?.(order);
        else on.onUpdate?.(order);
      } else if (type === "sessions") {
        on.onSessions?.();
      } else if (type === "station") {
        // a malformed signal is ignored; the screen's own refresh still catches up
        const signal = parse<StationSignal>(data);
        if (signal) on.onStation?.(signal);
      } else if (type === "resync") {
        on.onResync?.();
      }
    });
  }, [businessId]);
}
