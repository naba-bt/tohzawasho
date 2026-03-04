"use client";

/**
 * useOrderRealtime
 *
 * Subscribes to Supabase Realtime postgres_changes on the `orders` table,
 * filtered to the current business. Fires callbacks on INSERT and UPDATE.
 *
 * Uses refs for callbacks so callers never need to stabilise them with
 * useCallback — the latest version is always called without re-subscribing.
 *
 * Auth note: we explicitly call `supabase.realtime.setAuth(access_token)`
 * before subscribing. Without this the realtime connection uses the anon key,
 * `auth.uid()` returns null inside RLS, and no events are delivered.
 */

import { createSupabaseClient } from "@/lib/supabase/client";
import { Order } from "@/lib/types/order";
import { useEffect, useRef } from "react";

interface UseOrderRealtimeOptions {
  /** The business_id to filter subscriptions to. Pass null to skip. */
  businessId: string | null;
  /** Fired when a new order row is inserted. */
  onInsert?: (order: Order) => void;
  /** Fired when an existing order row is updated. */
  onUpdate?: (order: Order) => void;
}

export function useOrderRealtime({
  businessId,
  onInsert,
  onUpdate,
}: UseOrderRealtimeOptions) {
  // Sync refs synchronously so the latest callback is always used
  // without ever needing to re-subscribe the channel.
  const onInsertRef = useRef<((order: Order) => void) | undefined>(onInsert);
  const onUpdateRef = useRef<((order: Order) => void) | undefined>(onUpdate);
  onInsertRef.current = onInsert;
  onUpdateRef.current = onUpdate;

  useEffect(() => {
    if (!businessId) return;

    // Guard against the cleanup running before getSession() resolves.
    // Without this, if businessId changes before the promise settles, a
    // channel is created and immediately orphaned (never removed).
    let cancelled = false;
    let removeChannel: () => void = () => {};

    const supabase = createSupabaseClient();

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (cancelled) return;

      // Inject the user JWT before subscribing. Without this, Supabase
      // Realtime evaluates RLS as the anon role (auth.uid() = null) and
      // silently drops every event.
      if (session?.access_token) {
        supabase.realtime.setAuth(session.access_token);
      }

      const channel = supabase
        .channel(`orders:business:${businessId}`)
        .on(
          "postgres_changes",
          // A single "*" subscription avoids the INSERT-specific RLS
          // evaluation inconsistency that silently drops INSERT events for
          // non-owner staff when the USING clause uses a UNION subquery.
          { event: "*", schema: "public", table: "orders" },
          (payload) => {
            const order = (payload.new ?? payload.old) as Order;
            if (!order || order.business_id !== businessId) return;

            if (payload.eventType === "INSERT") {
              onInsertRef.current?.(order);
            } else if (payload.eventType === "UPDATE") {
              onUpdateRef.current?.(order);
            }
          },
        )
        .subscribe((status, err) => {
          if (err) console.error("[useOrderRealtime] channel error:", err);
        });

      removeChannel = () => supabase.removeChannel(channel);
    });

    return () => {
      cancelled = true;
      removeChannel();
    };
  }, [businessId]);
}
