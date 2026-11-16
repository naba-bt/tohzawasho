// components/customer-menu/useSoldOut.ts
// Live sold-out state for an open menu. The page is cached for 15 minutes, so without this a
// "Sold out" change could take that long to show.
"use client";

import { useEffect, useState } from "react";
import { MenuItem } from "@/lib/types/menu";

// How often an open menu asks which dishes are sold out.
const AVAILABILITY_POLL_MS = 20_000;

/**
 * Sold-out ids from `/api/t/<token>/availability`; null until the first answer, so the cached
 * page is what shows meanwhile (and what keeps showing if the endpoint cannot be reached).
 */
export function useSoldOutIds(token?: string): Set<string> | null {
  const [soldOutIds, setSoldOutIds] = useState<Set<string> | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch(
          `/api/t/${encodeURIComponent(token)}/availability`,
          { cache: "no-store" },
        );
        if (!response.ok) return;
        const body = (await response.json()) as { soldOut?: unknown };
        if (!cancelled && Array.isArray(body.soldOut)) {
          setSoldOutIds(new Set(body.soldOut.map(String)));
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
  }, [token]);

  return soldOutIds;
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
