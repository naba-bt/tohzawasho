import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PageMotion } from "./page-motion";

// The same padding and the same left edge on every owner page, and the same width: wide screens use
// the room (up to 110rem) instead of leaving empty bands at the sides. `narrow` keeps the left edge and
// limits the line length, for reading pages (Guide, Setup).
// `animate` (on by default): the page's sections fade up one after another when it opens. Off for loading skeletons
// (the real page animates when it arrives) and for the Dashboard, which has its own entrance.
export function PageShell({
  children,
  narrow = false,
  animate = true,
  className,
}: {
  children: ReactNode;
  narrow?: boolean;
  animate?: boolean;
  className?: string;
}) {
  // A flex column with a gap, not space-y: a section that renders nothing (an idle banner, wrapped by PageMotion) is
  // hidden, and a gap skips hidden items, where space-y still added 24px above the title for each of them.
  const inner = cn("flex flex-col gap-6", narrow && "max-w-3xl", className);
  return (
    <div className="mx-auto w-full max-w-[110rem] px-4 pb-10 pt-2 sm:px-6">
      {animate ? <PageMotion className={inner}>{children}</PageMotion> : <div className={inner}>{children}</div>}
    </div>
  );
}
