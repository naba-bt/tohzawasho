"use client";

import { useEffect, useRef, type RefObject } from "react";

/** Scenes that move with the scroll run for everyone who did not ask for less motion. */
const MOVES = "(prefers-reduced-motion: no-preference)";

/** 0 when a tall section reaches the top of the window, 1 when its end reaches the bottom: the time its pinned stage stands still. */
export const pinned = (box: DOMRect, window: number) => -box.top / Math.max(box.height - window, 1);

/** 0 when the top of a box is at 88% of the window's height, 1 when its end has come up to the middle. */
export const passing = (box: DOMRect, window: number) =>
  (window * 0.88 - box.top) / Math.max(window * 0.38 + box.height, 1);

/**
 * Draws a scene from the page's own scroll. The scroll is never taken over: only the picture follows it, a little softened, so
 * the steps of a mouse wheel do not show. Nothing runs while the box is far away or the picture has caught up.
 *
 * `draw(null)` means: no motion here (a small window, or less motion wanted). Put everything back to how the page was sent.
 */
export function useScrollScene(
  box: RefObject<HTMLElement | null>,
  progress: (box: DOMRect, window: number) => number,
  draw: (p: number | null) => void,
  when: string = MOVES
) {
  const latest = useRef(draw);
  useEffect(() => {
    latest.current = draw;
  });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wanted = window.matchMedia(when);
    let near = false;
    let frame = 0;
    let last = 0;
    let shown = NaN;

    const tick = (now: number) => {
      frame = 0;
      if (!wanted.matches) return;
      const target = Math.min(Math.max(progress(el.getBoundingClientRect(), window.innerHeight), 0), 1);
      const dt = Math.min(now - last, 50) / 1000;
      last = now;
      const left = target - shown;
      shown = Number.isNaN(shown) || Math.abs(left) < 0.0003 ? target : shown + left * (1 - Math.exp(-dt * 12));
      latest.current(shown);
      if (shown !== target) frame = requestAnimationFrame(tick);
    };
    const wake = () => {
      if (frame || !near || !wanted.matches) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const change = () => {
      shown = NaN;
      if (wanted.matches) wake();
      else latest.current(null);
    };

    const seen = new IntersectionObserver(
      ([entry]) => {
        // Coming back after a jump: start at the right place instead of running there.
        if (entry.isIntersecting && !near) shown = NaN;
        near = entry.isIntersecting;
        wake();
      },
      { rootMargin: "25% 0px" }
    );
    seen.observe(el);
    window.addEventListener("scroll", wake, { passive: true });
    window.addEventListener("resize", change);
    wanted.addEventListener("change", change);
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      window.removeEventListener("scroll", wake);
      window.removeEventListener("resize", change);
      wanted.removeEventListener("change", change);
    };
  }, [box, progress, when]);
}
