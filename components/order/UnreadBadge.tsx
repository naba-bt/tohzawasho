"use client";

import { useEffect, useRef } from "react";

// The unread count on a table row. It pulses once when the number changes, then stays still: a
// badge that keeps bouncing pulls the eye away from the work. Nothing moves for people who ask for
// reduced motion.
export default function UnreadBadge({ count }: { count: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef(count);

  useEffect(() => {
    const el = ref.current;
    if (!el || previous.current === count) return;
    previous.current = count;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (typeof el.animate !== "function") return;
    el.animate(
      [
        { transform: "scale(1)" },
        { transform: "scale(1.3)", offset: 0.4 },
        { transform: "scale(1)" },
      ],
      { duration: 300, easing: "ease-out" },
    );
  }, [count]);

  if (count <= 0) return null;

  return (
    <span
      ref={ref}
      aria-label={`${count} unread`}
      className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold leading-none text-white"
    >
      {count > 9 ? "9+" : count}
    </span>
  );
}
