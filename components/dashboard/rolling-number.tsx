"use client";

import { useEffect, useRef, useState } from "react";

// Counts from the number on screen to the new one, so a live payment visibly moves the number. With `countUp`, the
// first value counts up from zero when the page opens (after `delay` ms, so it starts as its card arrives).
export function RollingNumber({
  value,
  formatter,
  duration = 700,
  countUp = false,
  delay = 400,
}: {
  value: number;
  formatter: (value: number) => string;
  duration?: number;
  countUp?: boolean;
  delay?: number;
}) {
  // The server and the browser both start at the same number (zero when counting up), so the page hydrates cleanly.
  const [displayValue, setDisplayValue] = useState(countUp ? 0 : value);
  // What is on screen right now: a count interrupted by a newer value carries on from here, with no jump.
  const shownRef = useRef(countUp ? 0 : value);
  // Still waiting for the opening count (it is longer, and starts after `delay`).
  const firstRef = useRef(countUp);

  useEffect(() => {
    const show = (v: number) => {
      shownRef.current = v;
      setDisplayValue(v);
    };
    const startValue = shownRef.current;
    const endValue = value;

    if (startValue === endValue) {
      firstRef.current = false;
      return;
    }

    // People who ask for less motion get the new number straight away.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      firstRef.current = false;
      const frame = requestAnimationFrame(() => show(endValue));
      return () => cancelAnimationFrame(frame);
    }

    const first = firstRef.current;
    const length = first ? Math.max(duration, 1300) : duration;
    let frameId = 0;
    let startTime = 0;

    const step = (now: number) => {
      if (!startTime) startTime = now;
      const progress = Math.min((now - startTime) / length, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      show(startValue + (endValue - startValue) * eased);
      if (progress < 1) frameId = requestAnimationFrame(step);
    };

    // Marked done only once the count really starts, so React running this twice in development does not lose it.
    const timer = setTimeout(
      () => {
        firstRef.current = false;
        frameId = requestAnimationFrame(step);
      },
      first ? delay : 0,
    );
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frameId);
    };
  }, [value, duration, delay]);

  return <>{formatter(displayValue)}</>;
}
