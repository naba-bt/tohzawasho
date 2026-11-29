"use client";

/**
 * useOrderRealtime
 *
 * Listens to the server-sent events stream at /api/orders/stream and fires callbacks on order
 * INSERT and UPDATE. The server decides which business's orders are sent from the session
 * cookie, so `businessId` here only controls whether to subscribe (pass null to skip) and
 * resubscribes if it changes.
 *
 * Uses refs for callbacks so callers never need to stabilise them with
 * useCallback — the latest version is always called without re-subscribing.
 *
 * EventSource reconnects on its own after a network drop. Events fired while disconnected are
 * not replayed, so `onResync` is called when the stream comes back (its second "connected"), and when
 * the server says its own database listener came back ("resync"): the screen reads everything again.
 * The order page's background reconciliation still covers anything else.
 */

import { Order } from "@/lib/types/order";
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

export function useOrderRealtime({
  businessId,
  onInsert,
  onUpdate,
  onSessions,
  onStation,
  onResync,
}: UseOrderRealtimeOptions) {
  // Sync refs synchronously so the latest callback is always used
  // without ever needing to re-subscribe.
  const onInsertRef = useRef<((order: Order) => void) | undefined>(onInsert);
  const onUpdateRef = useRef<((order: Order) => void) | undefined>(onUpdate);
  const onSessionsRef = useRef<(() => void) | undefined>(onSessions);
  onInsertRef.current = onInsert;
  onUpdateRef.current = onUpdate;
  onSessionsRef.current = onSessions;
  const onStationRef = useRef<((event: StationSignal) => void) | undefined>(onStation);
  const onResyncRef = useRef<(() => void) | undefined>(onResync);
  // After each render (not during it), so the latest callback is used without a lint warning about refs.
  useEffect(() => {
    onStationRef.current = onStation;
    onResyncRef.current = onResync;
  });

  useEffect(() => {
    if (!businessId) return;

    const source = new EventSource("/api/orders/stream");
    let connectedBefore = false;

    const parse = (e: MessageEvent): Order | null => {
      try {
        return JSON.parse(e.data) as Order;
      } catch {
        return null;
      }
    };

    source.addEventListener("insert", (e) => {
      const order = parse(e as MessageEvent);
      if (order) onInsertRef.current?.(order);
    });
    source.addEventListener("update", (e) => {
      const order = parse(e as MessageEvent);
      if (order) onUpdateRef.current?.(order);
    });

    source.addEventListener("sessions", () => onSessionsRef.current?.());
    // The first "connected" is the stream opening; a later one is EventSource reconnecting after a drop.
    source.addEventListener("connected", () => {
      if (connectedBefore) onResyncRef.current?.();
      connectedBefore = true;
    });
    source.addEventListener("resync", () => onResyncRef.current?.());
    source.addEventListener("station", (e) => {
      try {
        onStationRef.current?.(JSON.parse((e as MessageEvent).data) as StationSignal);
      } catch {
        // a malformed signal is ignored; the screen's own refresh still catches up
      }
    });

    return () => source.close();
  }, [businessId]);
}
