// components/customer-menu/useSoldOut.ts
// Live state for an open menu. The page is cached for 15 minutes, so without this a "Sold out" change, or the
// owner switching ordering on, off or to paused, or "Call a waiter" on or off, could take that long to show.
"use client";

import { useEffect, useState } from "react";
import { MenuItem } from "@/lib/types/menu";

// How often an open menu asks which dishes are sold out.
const AVAILABILITY_POLL_MS = 20_000;

export type LiveOrdering = {
  enabled: boolean;
  paused: boolean;
  /** Guests may call a waiter. */
  waiterCall: boolean;
  /** Guests may mark a dish to take away. */
  toGo: boolean;
};

/**
 * What an open menu learns from `/api/t/<token>/availability`: the sold-out ids, whether ordering from the
 * phone is on and paused, and whether the restaurant's menu is closed to guests altogether. The first two
 * are null until the first answer, so the cached page is what shows meanwhile (and what keeps showing if the
 * endpoint cannot be reached).
 */
export function useLiveMenu(token?: string, businessId?: string): { soldOutIds: Set<string> | null; ordering: LiveOrdering | null; unavailable: boolean } {
  const [soldOutIds, setSoldOutIds] = useState<Set<string> | null>(null);
  const [ordering, setOrdering] = useState<LiveOrdering | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    // A table's page asks by its token; the restaurant's own menu (view only, no table) asks by the restaurant and
    // learns only what is sold out (plan next-party 3.8).
    const url = token
      ? `/api/t/${encodeURIComponent(token)}/availability`
      : businessId
        ? `/api/r/${encodeURIComponent(businessId)}/availability`
        : null;
    if (!url) return;
    let cancelled = false;

    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) return;
        const body = (await response.json()) as { soldOut?: unknown; unavailable?: unknown; ordering?: { enabled?: unknown; paused?: unknown; waiterCall?: unknown; toGo?: unknown } };
        if (cancelled) return;
        setUnavailable(body.unavailable === true);
        if (Array.isArray(body.soldOut)) setSoldOutIds(new Set(body.soldOut.map(String)));
        if (body.ordering && typeof body.ordering.enabled === "boolean") {
          setOrdering({
            enabled: body.ordering.enabled,
            paused: body.ordering.paused === true,
            waiterCall: body.ordering.waiterCall === true,
            toGo: body.ordering.toGo === true,
          });
        }
      } catch {
        // Keep what is already on screen.
      }
    };

    load();
    const timer = setInterval(load, AVAILABILITY_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [token, businessId]);

  return { soldOutIds, ordering, unavailable };
}

/** Applies the live answer (when there is one) and lists sold-out dishes after available ones. */
export function withLiveAvailability(
  items: MenuItem[],
  soldOutIds: Set<string> | null,
): MenuItem[] {
  const live = soldOutIds
    ? items.map((item) => ({ ...item, isAvailable: !soldOutIds.has(item.id) }))
    : items;
  return [
    ...live.filter((item) => item.isAvailable !== false),
    ...live.filter((item) => item.isAvailable === false),
  ];
}
