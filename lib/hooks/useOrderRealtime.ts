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
 * not replayed; the order page's background reconciliation covers that gap.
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
}

export function useOrderRealtime({
  businessId,
  onInsert,
  onUpdate,
  onSessions,
}: UseOrderRealtimeOptions) {
  // Sync refs synchronously so the latest callback is always used
  // without ever needing to re-subscribe.
  const onInsertRef = useRef<((order: Order) => void) | undefined>(onInsert);
  const onUpdateRef = useRef<((order: Order) => void) | undefined>(onUpdate);
  const onSessionsRef = useRef<(() => void) | undefined>(onSessions);
  onInsertRef.current = onInsert;
  onUpdateRef.current = onUpdate;
  onSessionsRef.current = onSessions;

  useEffect(() => {
    if (!businessId) return;

    const source = new EventSource("/api/orders/stream");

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

    return () => source.close();
  }, [businessId]);
}
