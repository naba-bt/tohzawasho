// components/customer-menu/useDragToClose.ts
// Pull a bottom sheet down to close it, as on a phone's own sheets. The sheet follows the finger;
// let go far enough (or flick) and it slides away, otherwise it springs back. Inside the sheet's
// scrolling area the pull only starts once that area is scrolled to the top, so reading a long
// sheet still scrolls normally. Mark that area with `data-sheet-scroll`.
"use client";

import { useCallback, useEffect, useRef } from "react";

/** A pull this far (share of the sheet's height, at most 160px) closes it on release. */
const CLOSE_SHARE = 0.25;
const CLOSE_MAX_PX = 160;
/** A flick this fast (px per ms) closes it whatever the distance. */
const FLICK_SPEED = 0.6;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

export function useDragToClose(onClose: () => void) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // A callback ref: listeners go on when the sheet mounts and come off when it unmounts.
  return useCallback((sheet: HTMLElement | null) => {
    if (!sheet) return;
    // Phones only: a centred card on a wide screen isn't a sheet.
    if (!window.matchMedia("(pointer: coarse)").matches) return;

    let startY = 0;
    let startTime = 0;
    let dy = 0;
    let dragging = false;
    let canDrag = false;

    const scroller = () => sheet.querySelector<HTMLElement>("[data-sheet-scroll]");

    const setY = (y: number, animate: boolean) => {
      sheet.style.transition = animate ? `transform 260ms ${EASE}` : "none";
      sheet.style.transform = y > 0 ? `translate3d(0, ${y}px, 0)` : "";
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      startY = e.touches[0].clientY;
      startTime = e.timeStamp;
      dy = 0;
      dragging = false;
      // Starting in the scrolling area only counts once that area is at its top.
      const area = scroller();
      const inArea = area?.contains(e.target as Node) ?? false;
      canDrag = !inArea || (area?.scrollTop ?? 0) <= 0;
    };

    const onMove = (e: TouchEvent) => {
      if (!canDrag || e.touches.length !== 1) return;
      dy = e.touches[0].clientY - startY;
      if (!dragging) {
        // Upward first: the guest is scrolling, not closing.
        if (dy < -4) {
          canDrag = false;
          return;
        }
        // Claim a downward pull from its first pixel: left alone, iPhone starts its elastic
        // bounce in the scrolling area and the content slides down inside the sheet instead.
        if (dy > 0) e.preventDefault();
        if (dy < 8) return;
        dragging = true;
        startY += 8; // no jump when the pull begins
        dy -= 8;
      }
      e.preventDefault(); // the sheet moves, not the page or the list
      setY(Math.max(0, dy), false);
    };

    const onEnd = (e: TouchEvent) => {
      if (!dragging) return;
      dragging = false;
      const speed = dy / Math.max(1, e.timeStamp - startTime);
      const far = dy > Math.min(CLOSE_MAX_PX, sheet.offsetHeight * CLOSE_SHARE);
      if (far || speed > FLICK_SPEED) {
        sheet.style.transition = `transform 220ms ${EASE}`;
        sheet.style.transform = "translate3d(0, 100%, 0)";
        window.setTimeout(() => {
          // It is already off screen: skip the dialog's own slide-out so it doesn't jump back.
          sheet.style.animation = "none";
          onCloseRef.current();
        }, 200);
      } else {
        setY(0, true);
      }
    };

    sheet.addEventListener("touchstart", onStart, { passive: true });
    sheet.addEventListener("touchmove", onMove, { passive: false });
    sheet.addEventListener("touchend", onEnd);
    sheet.addEventListener("touchcancel", onEnd);
    return () => {
      sheet.removeEventListener("touchstart", onStart);
      sheet.removeEventListener("touchmove", onMove);
      sheet.removeEventListener("touchend", onEnd);
      sheet.removeEventListener("touchcancel", onEnd);
    };
  }, []);
}

/** The small bar at the top of a sheet that says it can be pulled down. */
export const sheetHandleClass = "mx-auto block h-1.5 w-10 rounded-full";
