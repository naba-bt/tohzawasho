"use client";

// Drag a card (or one dish of a card) to the next column or back to the one before, on the station screen. Forward does
// what the card's button does (New to Preparing is Start, Preparing to Ready is Ready); back fixes a dish started or
// finished by mistake after its Undo has gone. One column at a time; Ready has nowhere further (Served is a tap).
//
// Pointer events, not the browser's drag and drop, so a finger on a tablet works the same as a mouse. A mouse drags
// after it moves a few pixels. A finger has to hold still for a moment first: a quick swipe still scrolls the column,
// so nobody moves a dish by scrolling. While a drag is on, the columns' touchmove is cancelled so the page does not
// scroll under the finger (`dropArea` registers that listener, which has to exist before the touch starts).

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { GripVertical } from "lucide-react";

export type Column = "new" | "preparing" | "ready";

type Active<P> = { key: string; targets: Column[]; label: string; payload: P; x: number; y: number; over: Column | null };

const HOLD_MS = 350;
const MOUSE_SLOP = 6;
const TOUCH_SLOP = 10;

export function useCardDrag<P>(enabled: boolean, onDrop: (payload: P, column: Column) => void) {
  const [active, setActive] = useState<Active<P> | null>(null);
  const activeRef = useRef<Active<P> | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const area = useRef<HTMLElement | null>(null);
  // the screen's drop handler, kept current without making draggable() change every render
  const dropped = useRef(onDrop);
  useEffect(() => {
    dropped.current = onDrop;
  });

  const set = (next: Active<P> | null) => {
    activeRef.current = next;
    setActive(next);
  };

  useEffect(() => () => cleanup.current?.(), []);

  // The columns' container: while a drag is on, a finger moving does not scroll it.
  const dropArea = useCallback((el: HTMLElement | null) => {
    if (area.current) area.current.removeEventListener("touchmove", stopScroll);
    area.current = el;
    if (el) el.addEventListener("touchmove", stopScroll, { passive: false });
    function stopScroll(e: TouchEvent) {
      if (activeRef.current) e.preventDefault();
    }
  }, []);

  // Props for something that can be dragged: a card, or one dish in a card. `targets` are the columns it may land on.
  const draggable = (key: string, targets: Column[], label: string, payload: P) => ({
    "data-drag-key": key,
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || e.button !== 0 || activeRef.current || targets.length === 0) return;
      if ((e.target as HTMLElement).closest("button, a, input, textarea, select")) return;
      e.stopPropagation(); // a dish inside a card drags on its own, not the whole card
      cleanup.current?.();
      const startX = e.clientX;
      const startY = e.clientY;
      const touch = e.pointerType !== "mouse";
      let started = false;
      let holdTimer: ReturnType<typeof setTimeout> | null = null;

      const overTarget = (x: number, y: number): Column | null => {
        const col = (document.elementFromPoint(x, y)?.closest("[data-drop]") as HTMLElement | null)?.dataset.drop as Column | undefined;
        return col && targets.includes(col) ? col : null;
      };
      const start = (x: number, y: number) => {
        started = true;
        navigator.vibrate?.(15);
        set({ key, targets, label, payload, x, y, over: overTarget(x, y) });
      };
      const move = (ev: PointerEvent) => {
        const far = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (!started) {
          if (touch) {
            if (far > TOUCH_SLOP) stop(); // a swipe: let it scroll
          } else if (far > MOUSE_SLOP) start(ev.clientX, ev.clientY);
          return;
        }
        set({ ...activeRef.current!, x: ev.clientX, y: ev.clientY, over: overTarget(ev.clientX, ev.clientY) });
      };
      const up = (ev: PointerEvent) => {
        const now = activeRef.current;
        const column = started && now ? overTarget(ev.clientX, ev.clientY) : null;
        stop();
        if (now && column) dropped.current(now.payload, column);
      };
      const noMenu = (ev: Event) => ev.preventDefault();
      // after a drag, the click that ends it must not reach the card
      const noClick = (ev: Event) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      function stop() {
        if (holdTimer) clearTimeout(holdTimer);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", stop);
        window.removeEventListener("contextmenu", noMenu);
        if (started) {
          window.addEventListener("click", noClick, { capture: true, once: true });
          setTimeout(() => window.removeEventListener("click", noClick, { capture: true }), 0);
        }
        cleanup.current = null;
        if (activeRef.current) set(null);
      }
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", stop);
      window.addEventListener("contextmenu", noMenu);
      if (touch) holdTimer = setTimeout(() => start(startX, startY), HOLD_MS);
      cleanup.current = stop;
    },
  });

  // What follows the finger: the dish's name.
  const ghost = active ? (
    <div
      aria-hidden
      className="pointer-events-none fixed z-50 flex -translate-x-1/2 -translate-y-[130%] items-center gap-2 whitespace-nowrap rounded-lg bg-gray-900 px-3 py-2 text-base font-semibold text-white shadow-xl"
      style={{ left: active.x, top: active.y }}
    >
      <GripVertical className="size-4" />
      {active.label}
    </div>
  ) : null;

  return {
    dropArea,
    draggable,
    ghost,
    /** The key being dragged, so its card can fade while it is carried. */
    dragging: active?.key ?? null,
    /** While a drag is on: the columns it may land on, the one under the finger, and what is carried. */
    drop: active ? { targets: active.targets, over: active.over, payload: active.payload } : null,
  };
}
