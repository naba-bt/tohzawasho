"use client";

import { useEffect } from "react";

// Scrollbars stay hidden until something scrolls (app/globals.css): then that one box (or the page) gets
// `is-scrolling` and shows its thin bar, which fades from view again shortly after the scrolling stops.
export function QuietScrollbars() {
  useEffect(() => {
    const timers = new WeakMap<Element, number>();
    const onScroll = (event: Event) => {
      const box = event.target === document ? document.documentElement : event.target;
      if (!(box instanceof Element)) return;
      box.classList.add("is-scrolling");
      window.clearTimeout(timers.get(box));
      timers.set(box, window.setTimeout(() => box.classList.remove("is-scrolling"), 900));
    };
    // Scroll events do not bubble, so listen while they travel down to the box instead.
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);
  return null;
}
