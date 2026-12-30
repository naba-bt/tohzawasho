import { Check, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

export interface Step {
  name: string;
  icon: LucideIcon;
}

const EASE = "duration-300 [transition-timing-function:cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none";

/** Where you are in a form that comes in steps. `now` counts from 1. A step that is done can be opened again. */
export default function StepBar({
  steps,
  now,
  onOpen,
  disabled,
}: {
  steps: readonly Step[];
  now: number;
  onOpen: (step: number) => void;
  disabled?: boolean;
}) {
  return (
    <nav aria-label="Steps" className="mb-5">
      <p aria-live="polite" className="sr-only">
        Step {now} of {steps.length}: {steps[now - 1].name}
      </p>
      <ol className="flex">
        {steps.map(({ name, icon: Icon }, i) => {
          const done = i + 1 < now;
          const current = i + 1 === now;
          const last = i === steps.length - 1;
          const look = (
            <>
              <span
                className={cn(
                  "relative grid size-11 place-items-center rounded-full transition-[background-color,color,box-shadow]",
                  EASE,
                  current && "bg-copper-700 text-white shadow-[0_0_0_4px_#F3E4D6]",
                  done && "bg-copper-100 text-copper-800 group-hover:bg-copper-200",
                  !current && !done && "bg-serve-strong/[0.05] text-[#756b64]"
                )}
              >
                <Icon aria-hidden className={cn("size-5 transition-[opacity,transform]", EASE, done && "scale-75 opacity-0")} strokeWidth={1.75} />
                <Check
                  aria-hidden
                  className={cn("absolute size-5 transition-[opacity,transform]", EASE, !done && "scale-75 opacity-0")}
                  strokeWidth={2.25}
                />
              </span>
              <span
                className={cn(
                  "mt-2 block whitespace-nowrap text-[0.8125rem]",
                  current ? "font-medium text-serve-strong" : "text-[#756b64]",
                  done && "group-hover:text-copper-800"
                )}
              >
                {name}
              </span>
            </>
          );
          return (
            <li key={name} aria-current={current ? "step" : undefined} className={cn("relative", !last && "flex-1")}>
              {!last && (
                <span aria-hidden className="absolute left-[3.375rem] right-2.5 top-[1.3125rem] h-0.5 overflow-hidden rounded-full bg-copper-100">
                  <span className={cn("block h-full origin-left bg-copper-700 transition-transform", EASE, !done && "scale-x-0")} />
                </span>
              )}
              {done ? (
                <button
                  type="button"
                  onClick={() => onOpen(i + 1)}
                  disabled={disabled}
                  aria-label={`Go back to: ${name}`}
                  className="group relative rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {look}
                </button>
              ) : (
                look
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
