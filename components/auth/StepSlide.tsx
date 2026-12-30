"use client";

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { type ReactNode, useEffect, useRef } from "react";

/** One step of a form at a time. A new step comes from the side you are going to, and its first field is ready to type in. */
export default function StepSlide({ step, direction, children }: { step: number; direction: 1 | -1; children: ReactNode }) {
  const calm = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(step);

  // Not on the first view: a phone would open its keyboard over the page.
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    box.current?.querySelector<HTMLElement>(`[data-step="${step}"] input:not([hidden])`)?.focus({ preventScroll: true });
    if ((box.current?.getBoundingClientRect().top ?? 0) < 0) window.scrollTo({ top: 0 });
  }, [step]);

  const away = (d: number) => (calm ? "translateX(0px)" : `translateX(${d * 28}px)`);
  return (
    <div ref={box} className="relative">
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.div
          key={step}
          data-step={step}
          custom={direction}
          variants={{
            enter: (d: number) => ({ opacity: 0, transform: away(d) }),
            center: { opacity: 1, transform: "translateX(0px)" },
            exit: (d: number) => ({ opacity: 0, transform: away(-d), transition: { duration: 0.14 } }),
          }}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ duration: 0.26, ease: [0.23, 1, 0.32, 1] }}
          className="w-full"
        >
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
