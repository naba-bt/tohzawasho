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

    let cancelled = false;
    let removeChannel: () => void = () => {};
    let activeToken: string | null = null;
    let lastRestartAt = 0;

    const supabase = createSupabaseClient();

    const startChannel = (token: string) => {
      if (cancelled) return;
      if (token === activeToken) return;

      activeToken = token;
      supabase.realtime.setAuth(token);

      // Replace any existing channel when token/business scope changes.
      removeChannel();

      const channel = supabase
        .channel(`orders:business:${businessId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "orders",
            filter: `business_id=eq.${businessId}`,
          },
          (payload) => {
            const order = (payload.new ?? payload.old) as Order;
            if (!order) return;

            if (payload.eventType === "INSERT") {
              onInsertRef.current?.(order);
            } else if (payload.eventType === "UPDATE") {
              onUpdateRef.current?.(order);
            }
          },
        )
        .subscribe((status, err) => {
          if (err) console.error("[useOrderRealtime] channel error:", err);

          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            console.warn("[useOrderRealtime] channel unstable:", status);

            // Throttle reconnect attempts to avoid tight reconnect loops.
            const now = Date.now();
            if (activeToken && now - lastRestartAt > 3000) {
              lastRestartAt = now;
              startChannel(activeToken);
            }
          }
        });

      removeChannel = () => {
        supabase.removeChannel(channel);
      };
    };

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (cancelled) return;
      const token = session?.access_token;
      if (token) startChannel(token);
    });

    const {
      data: { subscription: authSubscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled) return;

      if (
        event === "INITIAL_SESSION" ||
        event === "SIGNED_IN" ||
        event === "TOKEN_REFRESHED"
      ) {
        const token = session?.access_token;
        if (token) startChannel(token);
      }

      if (event === "SIGNED_OUT") {
        activeToken = null;
        removeChannel();
      }
    });

    return () => {
      cancelled = true;
      authSubscription.unsubscribe();
      removeChannel();
    };
  }, [businessId]);
}
