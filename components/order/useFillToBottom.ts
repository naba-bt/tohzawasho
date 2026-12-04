"use client";

import { useEffect, type RefObject } from "react";

// Stretch a box down to the bottom of the screen (less `gap`, the page's bottom padding), so an empty panel fills the
// space instead of stopping halfway with blank page under it. It only sets a minimum height: content taller than the
// screen still grows the box. `fromParent`: measure where the box starts from its parent, for a box that sticks to the
// top while the page scrolls (its own position then moves). Off below `query`, and when `enabled` is false.
export function useFillToBottom(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  { query = "(min-width: 768px)", gap = 40, fromParent = false }: { query?: string; gap?: number; fromParent?: boolean } = {},
) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const wide = window.matchMedia(query);
    const fit = () => {
      if (!wide.matches) {
        el.style.minHeight = "";
        return;
      }
      const from = (fromParent && el.parentElement) || el;
      const top = from.getBoundingClientRect().top + window.scrollY;
      el.style.minHeight = `${Math.max(0, Math.round(window.innerHeight - top - gap))}px`;
    };
    fit();
    // Something above it can change height (a banner shown or closed, the tabs wrapping), so measure again then.
    const watch = new ResizeObserver(fit);
    watch.observe(document.body);
    window.addEventListener("resize", fit);
    wide.addEventListener("change", fit);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", fit);
      wide.removeEventListener("change", fit);
      el.style.minHeight = "";
    };
  }, [ref, enabled, query, gap, fromParent]);
}
