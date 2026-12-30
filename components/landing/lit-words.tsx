"use client";

import { useRef } from "react";

import { passing, useScrollScene } from "./use-scroll-scene";

/** A sentence that lights up word by word while it comes up the page. Without motion it is simply there. */
export function LitWords({ children, className }: { children: string; className?: string }) {
  const box = useRef<HTMLParagraphElement>(null);
  const words = children.split(" ");

  useScrollScene(box, passing, (p) => {
    const spans = box.current?.children;
    if (!spans) return;
    for (let i = 0; i < spans.length; i++) {
      // Each word takes the time of three, so the light runs over the line instead of jumping from word to word.
      const lit = p === null ? 1 : Math.min(Math.max((p * (spans.length + 3) - i) / 3, 0), 1);
      (spans[i] as HTMLElement).style.opacity = lit === 1 ? "" : String(0.36 + lit * 0.64);
    }
  });

  return (
    <p ref={box} className={className}>
      {words.map((word, i) => (
        <span key={i}>
          {word}
          {i < words.length - 1 && " "}
        </span>
      ))}
    </p>
  );
}
