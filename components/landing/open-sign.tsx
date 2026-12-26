"use client";

import { BellRing } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import Link from "next/link";
import { type CSSProperties, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/shadcn-button";
import { cn } from "@/lib/utils";
import { DevicePicture } from "./device-frames";
import { Ground } from "./grounds";
import css from "./landing.module.css";
import { SCREENS } from "./screens";

// Orders of the made-up restaurant in the screens, with its real menu prices.
const TICKETS = [
  { table: "Table 4", dishes: ["1 × Kewa Datshi", "1 × Pork Momo, Large"], stamp: "Accepted" },
  { table: "Table 1", dishes: ["1 × Ema Datshi", "1 × Jasha Maru"], stamp: "Ready" },
  { table: "Table 5", dishes: ["1 × Beef Momo, Full", "2 × Masala Tea"], stamp: "Served" },
];

/** Three order tickets. Drag the top one away, or press it, and the next comes forward. */
function Tickets({ open }: { open: boolean }) {
  const [top, setTop] = useState(0);
  const calm = useReducedMotion();
  const dragged = useRef(false);
  const next = () => setTop((t) => (t + 1) % TICKETS.length);

  return (
    <div className="relative h-[13.5rem] w-[15.5rem]">
      {TICKETS.map((t, i) => {
        const place = (i - top + TICKETS.length) % TICKETS.length;
        const front = place === 0;
        return (
          <motion.button
            key={t.table}
            type="button"
            tabIndex={front ? 0 : -1}
            aria-hidden={!front}
            aria-label={`${t.table}: ${t.dishes.join(", ")}. ${open ? t.stamp : "Not sent yet"}. Show the next order`}
            onClick={() => {
              if (!dragged.current) next();
            }}
            drag={front && !calm ? "x" : false}
            dragSnapToOrigin
            dragElastic={0.6}
            dragMomentum={false}
            onDragStart={() => {
              dragged.current = true;
            }}
            onDragEnd={(_, info) => {
              if (Math.abs(info.offset.x) > 70 || Math.abs(info.velocity.x) > 500) next();
              // The click that ends a drag is not a press.
              window.setTimeout(() => (dragged.current = false), 0);
            }}
            initial={false}
            animate={{ y: place * 13, scale: 1 - place * 0.05, rotate: [3, -3, -8][place], zIndex: TICKETS.length - place }}
            transition={calm ? { duration: 0 } : { type: "spring", duration: 0.55, bounce: 0.2, zIndex: { duration: 0 } }}
            className={cn(
              "absolute inset-x-0 top-0 flex h-[11.75rem] touch-pan-y flex-col rounded-xl bg-white p-5 text-left text-serve-strong shadow-[0_0_0_1px_rgb(70_41_15/0.08),0_18px_36px_-16px_rgb(70_41_15/0.5)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              front && "cursor-grab active:cursor-grabbing"
            )}
          >
            <span className="flex items-baseline justify-between border-b border-dashed border-copper-200 pb-3">
              <span className="font-heading text-xl font-medium tracking-[-0.02em]">{t.table}</span>
              <span className="text-sm text-serve">4:15 pm</span>
            </span>
            {t.dishes.map((d) => (
              <span key={d} className="mt-2 block text-[0.9375rem] leading-snug">
                {d}
              </span>
            ))}
            <span
              aria-hidden
              className={cn(
                "absolute bottom-3 right-3 rounded-md border-2 border-copper-700 bg-white/90 px-2 py-0.5 font-heading text-sm font-bold uppercase tracking-wide text-copper-700 transition-[opacity,transform] duration-300 [transition-timing-function:cubic-bezier(0.3,1.3,0.5,1)] motion-reduce:transition-none",
                open ? "-rotate-6 opacity-100" : "rotate-6 scale-150 opacity-0"
              )}
              style={{ transitionDelay: open ? `${650 + place * 110}ms` : "0ms" }}
            >
              {t.stamp}
            </span>
          </motion.button>
        );
      })}
    </div>
  );
}

/**
 * The opening of the "For restaurants" page. The restaurant is closed and grey; the switch in the headline opens it, and the
 * colour spreads from there over the tickets and the screens. Left alone, it opens by itself.
 */
export function OpenSign() {
  const [open, setOpen] = useState(false);
  const touched = useRef(false);
  const root = useRef<HTMLElement>(null);
  const sign = useRef<HTMLButtonElement>(null);

  // The wave starts at the switch, wherever the headline has wrapped to.
  const set = (value: boolean) => {
    const r = root.current?.getBoundingClientRect();
    const s = sign.current?.getBoundingClientRect();
    if (r && s) {
      root.current!.style.setProperty("--x", `${s.left - r.left + s.width / 2}px`);
      root.current!.style.setProperty("--y", `${s.top - r.top + s.height / 2}px`);
    }
    setOpen(value);
  };

  useEffect(() => {
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => !touched.current && set(true), calm ? 0 : 1500);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <section ref={root} className="relative isolate overflow-hidden pt-32 lg:pt-36">
      <Ground tone="day" />
      <div className="mx-auto max-w-[82.5rem] px-5 text-center sm:px-8">
        <div className="relative">
          <h1
            className={cn(
              css.settle,
              "relative z-10 mx-auto text-[clamp(2rem,1rem+5.6vw,5.75rem)] font-medium leading-[1.04] tracking-[-0.04em] text-serve-strong"
            )}
          >
            <span className="sr-only">Your restaurant, open for orders</span>
            <span aria-hidden className="block">
              Your restaurant,
            </span>
            <span className="block whitespace-nowrap">
              <button
                ref={sign}
                type="button"
                role="switch"
                aria-checked={open}
                aria-label="Open the restaurant"
                onClick={() => {
                  touched.current = true;
                  set(!open);
                }}
                className={css.switch}
              />
              <span aria-hidden>pen for orders</span>
            </span>
          </h1>
          <p
            className={cn(css.rise, "relative z-10 mx-auto mt-5 max-w-[36rem] text-balance text-base leading-relaxed text-serve sm:text-lg")}
            style={{ animationDelay: "70ms" }}
          >
            Ordering software for restaurants, cafés and bars. Orders come in from the tables, and each person on your team sees
            the part that is theirs.
          </p>
          <div
            className={cn(css.rise, "relative z-10 mt-8 flex flex-wrap justify-center gap-3")}
            style={{ animationDelay: "140ms" }}
          >
            <Button asChild className={cn(css.sweep, "h-12 rounded-full px-6 text-base md:h-12")}>
              <Link href="/signup">Register your restaurant</Link>
            </Button>
            <Button asChild variant="outline" className="h-12 rounded-full border-transparent bg-white/75 px-6 shadow-none hover:bg-white text-base md:h-12">
              <Link href="/#pricing">See the prices</Link>
            </Button>
          </div>

          <div
            className={cn(css.rise, "absolute left-0 top-[52%] z-10 hidden xl:block")}
            style={{ animationDelay: "260ms" }}
          >
            <div className="flex -rotate-3 items-center gap-4 rounded-2xl bg-white py-4 pl-4 pr-6 text-left shadow-[0_0_0_1px_rgb(70_41_15/0.08),0_18px_36px_-16px_rgb(70_41_15/0.45)]">
              <span className="grid size-12 place-items-center rounded-xl bg-copper-100 text-copper-800">
                <BellRing aria-hidden className="size-6" strokeWidth={1.75} />
              </span>
              <span>
                <span className="block font-heading text-lg font-medium tracking-[-0.02em] text-serve-strong">Table 7</span>
                <span className="block text-[0.9375rem] text-serve">{open ? "Calling a waiter" : "Quiet"}</span>
              </span>
            </div>
          </div>
          <div
            className={cn(css.rise, "relative z-10 mt-12 flex justify-center xl:absolute xl:right-2 xl:top-[52%] xl:mt-0")}
            style={{ animationDelay: "330ms" }}
          >
            <Tickets open={open} />
          </div>
        </div>

        {/* The screens stand behind the next section, like on a shelf. */}
        <div
          className={cn(css.rise, "relative mx-auto -mb-[9%] mt-8 max-w-[66rem] px-[6%] xl:mt-16")}
          style={{ animationDelay: "210ms" } as CSSProperties}
        >
          <DevicePicture kind="tablet" screen={SCREENS.ordersRequest} first />
          <DevicePicture kind="phone" screen={SCREENS.guestMenu} first className="absolute -left-1 bottom-0 w-[21%] sm:left-0" />
          <DevicePicture kind="phone" screen={SCREENS.payment} first className="absolute -right-1 bottom-0 w-[21%] sm:right-0" />
        </div>
      </div>
      <div aria-hidden className={css.closed} data-open={open} />
    </section>
  );
}
