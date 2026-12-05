"use client";

import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

// The alerts bell from 768px (owner-dashboard layout). It is one bell for the whole dashboard, so it keeps its count and
// its list while moving between pages, but it is shown in the page's own header: the last item of the header's button
// row (BellSlot, in PageHeader), so it sits right after the buttons and moves with them (beside the title, or on the row
// below it when the buttons wrap). A page without that spot shows it at the top right.
//
// The spot says it is there only once its page has loaded (a layout effect, after the page is matched to the server's
// HTML, but before the screen is drawn): a bell put into it while that matching runs would not be in the server's HTML,
// and the page would be thrown away and drawn again. Before the screen is drawn, so the bell appears with the header.
//
// Between two pages there is a moment with no header (the old one has gone, the new page is loading). The bell then stays
// exactly where the old header had it, so it neither jumps nor blinks; before any header has been seen, top right.

const slots: HTMLElement[] = []; // the newest last: a page's header replaces its loading skeleton's
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const currentSlot = () => slots[slots.length - 1] ?? null;

// Where the bell last was, from the page's top right corner (the inset the dashboard's pages sit in).
let lastSpot: { top: number; right: number } | null = null;
const remember = (el: HTMLElement) => {
  const inset = document.getElementById("main-content")?.parentElement;
  const bell = el.firstElementChild ?? el;
  const box = bell.getBoundingClientRect();
  if (!inset || box.width === 0) return;
  const frame = inset.getBoundingClientRect();
  lastSpot = { top: Math.round(box.top - frame.top), right: Math.round(frame.right - box.right) };
};

export function BellSlot() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    slots.push(el);
    changed();
    return () => {
      // Still on the screen here (React runs this before taking the header away): note where the bell was.
      remember(el);
      slots.splice(slots.indexOf(el), 1);
      changed();
    };
  }, []);
  return <div ref={ref} className="hidden md:flex" />;
}

export function PinnedBell({ children }: { children: ReactNode }) {
  const slot = useSyncExternalStore(subscribe, currentSlot, () => null);
  if (slot) return createPortal(children, slot);
  return (
    <div className="absolute right-6 top-3.5 z-20 hidden md:block" style={lastSpot ?? undefined}>
      {children}
    </div>
  );
}
