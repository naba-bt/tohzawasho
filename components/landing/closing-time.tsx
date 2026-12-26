"use client";

import { useRef } from "react";

import { Ground } from "./grounds";
import css from "./landing.module.css";
import { pinned, useScrollScene } from "./use-scroll-scene";

const LINE = "block text-balance font-heading text-[clamp(2.5rem,1rem+6.4vw,7rem)] font-medium leading-[1] tracking-[-0.04em] [word-spacing:0.08em]";
const PLACE = "absolute inset-0 mx-auto flex max-w-[82.5rem] flex-col justify-center gap-[0.35em] px-5 sm:px-8";

/** Evening falls: a dark disc grows from the left until the whole window is night, and the second half of the sentence is in it. */
export function ClosingTime() {
  const section = useRef<HTMLElement>(null);
  const night = useRef<HTMLDivElement>(null);

  useScrollScene(section, pinned, (p) => {
    if (!night.current) return;
    // The disc stands still for a moment at both ends, so each sentence can be read.
    const t = p === null ? 1 : Math.min(Math.max((p - 0.12) / 0.62, 0), 1);
    const eased = t * t * (3 - 2 * t);
    // Until the disc has reached the bar at the top of the page, the bar is still in daylight.
    night.current.toggleAttribute("data-forming", t < 0.55);
    night.current.style.clipPath = t >= 1 ? "" : `circle(${eased * 128}vmax at -12% 54%)`;
  });

  return (
    <section ref={section} className={css.closing}>
      <div className="sticky top-0 isolate h-[100svh] overflow-hidden">
        <Ground tone="mist" />
        <p aria-hidden className={PLACE}>
          <span className={`${LINE} max-w-[11ch] text-serve-strong`}>The last table has paid.</span>
          <span className={`${LINE} invisible max-w-[13ch]`}>Your day is already added up.</span>
        </p>
        <div ref={night} className="absolute inset-0 isolate bg-[#2b1a0f] text-white">
          <Ground tone="night" />
          <h2 className={PLACE}>
            <span className={`${LINE} max-w-[11ch]`}>The last table has paid.</span>{" "}
            <span className={`${LINE} max-w-[13ch] text-copper-200`}>Your day is already added up.</span>
          </h2>
        </div>
      </div>
    </section>
  );
}
