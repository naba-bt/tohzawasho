import { cn } from "@/lib/utils";

const STEPS = ["You register", "We check your licence and email you", "You set up your menu and print the QR cards"];

/** Beside the sign-up form: where this step sits. `now` counts from 1. */
export default function WhatHappensNext({ now }: { now: number }) {
  return (
    <ol className="space-y-3 font-heading text-xl font-semibold tracking-[-0.015em] xl:text-2xl">
      {STEPS.map((step, i) => (
        <li
          key={step}
          aria-current={i + 1 === now ? "step" : undefined}
          className={cn("flex gap-4", i + 1 === now ? "text-white" : "text-copper-200")}
        >
          <span aria-hidden className="w-5 shrink-0 tabular-nums">
            {i + 1}
          </span>
          {step}
        </li>
      ))}
    </ol>
  );
}
