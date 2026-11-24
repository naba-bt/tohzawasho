"use client";

import { useEffect, useRef, useState } from "react";

// Counts from the previous value to the new one, so a live payment visibly moves the number.
export function RollingNumber({
  value,
  formatter,
  duration = 700,
}: {
  value: number;
  formatter: (value: number) => string;
  duration?: number;
}) {
  const [displayValue, setDisplayValue] = useState(value);
  const previousValueRef = useRef(value);

  useEffect(() => {
    const startValue = previousValueRef.current;
    const endValue = value;

    if (startValue === endValue) {
      const frame = requestAnimationFrame(() => setDisplayValue(endValue));
      return () => cancelAnimationFrame(frame);
    }

    // People who ask for less motion get the new number straight away.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      previousValueRef.current = endValue;
      const frame = requestAnimationFrame(() => setDisplayValue(endValue));
      return () => cancelAnimationFrame(frame);
    }

    let frameId = 0;
    const startTime = performance.now();

    const animate = (now: number) => {
      const progress = Math.min((now - startTime) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayValue(startValue + (endValue - startValue) * eased);

      if (progress < 1) {
        frameId = requestAnimationFrame(animate);
      } else {
        previousValueRef.current = endValue;
      }
    };

    frameId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frameId);
  }, [value, duration]);

  return <>{formatter(displayValue)}</>;
}
