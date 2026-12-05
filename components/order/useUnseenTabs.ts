"use client";

import { useEffect, useMemo, useState } from "react";

const sameSet = (a: ReadonlySet<string>, b: readonly string[]) => a.size === b.length && b.every((id) => a.has(id));

/**
 * Which tabs have something new the staff has not looked at yet, for the red dot.
 *
 * Each tab gives the ids of the things that need attention in it (a dish that became ready, a takeaway, a table that is
 * ready to pay). What is already there when the page first loads counts as seen. After that an id that was not there
 * before makes its tab "unseen" until that tab is opened. While a tab is open, whatever arrives in it counts as seen, and
 * on the All tab, which shows these sections itself, everything counts as seen: a dot on a tab only helps from another one.
 */
export function useUnseenTabs<K extends string>(items: Record<K, string[]>, active: string, loaded: boolean): ReadonlySet<K> {
  const [seen, setSeen] = useState<Record<K, Set<string>> | null>(null);

  useEffect(() => {
    if (!loaded) return;
    const keys = Object.keys(items) as K[];
    setSeen((prev) => {
      // The first load: everything there now has been seen.
      if (prev === null) return Object.fromEntries(keys.map((k) => [k, new Set(items[k])])) as Record<K, Set<string>>;
      // The tab(s) being looked at: what is there now has been seen.
      const looking = active === "all" ? keys : keys.filter((k) => k === active);
      const stale = looking.filter((k) => !sameSet(prev[k], items[k]));
      if (stale.length === 0) return prev;
      const next = { ...prev };
      for (const k of stale) next[k] = new Set(items[k]);
      return next;
    });
  }, [items, active, loaded]);

  return useMemo(() => {
    const unseen = new Set<K>();
    if (!seen) return unseen;
    for (const k of Object.keys(items) as K[]) {
      if (k === active || active === "all") continue;
      if (items[k].some((id) => !seen[k].has(id))) unseen.add(k);
    }
    return unseen;
  }, [items, seen, active]);
}
