"use client";

// The dashboard's motion, in one place so every card moves the same way: the page title rises in letter by letter,
// the cards come in one after another (a short rise and a slight scale), and list rows slide in after their card.
// Everything here respects the system "reduce motion" setting through the MotionConfig in DashboardMotion: movement
// is dropped and only fades are kept.

import { MotionConfig, motion, type Variants } from "framer-motion";
import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";

/** A quick start that settles slowly: what most things on the page use. */
export const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];
/** A sharper version, for the title letters and the chart bars. */
export const EASE_RISE: [number, number, number, number] = [0.16, 1, 0.3, 1];

/** The page and each group of cards: its children come in one after another. */
export const stagger: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.07, delayChildren: 0.1 } },
};

/** A card: rises a little and settles to full size. */
export const cardIn: Variants = {
  hidden: { opacity: 0, y: 28, scale: 0.985 },
  show: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.8, ease: EASE_OUT } },
};

/** A small piece of the page (the period control, the summary line): a short fade up. */
export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.55, ease: EASE_OUT } },
};

/** A row in a list, by its position: slides in from the right after its card has arrived. */
export const rowIn: Variants = {
  hidden: { opacity: 0, x: 16 },
  show: (i: number) => ({ opacity: 1, x: 0, transition: { duration: 0.5, ease: EASE_OUT, delay: 0.45 + i * 0.045 } }),
};

/** The whole page: reduced motion follows the system setting. */
export function DashboardMotion({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}

/** Our Card, able to take part in the stagger. `lift`: it rises a little under the pointer. */
const MCard = motion.create(Card);
export function MotionCard({ children, className, lift = false }: { children: ReactNode; className?: string; lift?: boolean }) {
  return (
    <MCard
      variants={cardIn}
      whileHover={lift ? { y: -4, transition: { duration: 0.45, ease: EASE_OUT } } : undefined}
      className={className}
    >
      {children}
    </MCard>
  );
}

/** The page title, rising into place letter by letter. A screen reader hears the word once, not letters. */
export function RiseTitle({ text, className }: { text: string; className?: string }) {
  let n = 0;
  return (
    <h1 aria-label={text} className={className}>
      {text.split(" ").map((word, wi) => (
        <span key={wi}>
          {wi > 0 ? " " : null}
          <span aria-hidden="true" className="-mb-[0.1em] inline-block overflow-hidden pb-[0.1em] align-top">
            {[...word].map((letter, li) => {
              const i = n++;
              return (
                <motion.span
                  key={li}
                  className="inline-block"
                  initial={{ y: "115%" }}
                  animate={{ y: "0%" }}
                  transition={{ duration: 0.85, ease: EASE_RISE, delay: 0.05 + i * 0.024 }}
                >
                  {letter}
                </motion.span>
              );
            })}
          </span>
        </span>
      ))}
    </h1>
  );
}
