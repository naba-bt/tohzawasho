import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// The same padding and the same left edge on every owner page. `narrow` keeps the left edge and limits
// the line length, for reading pages (Guide, Setup).
export function PageShell({
  children,
  narrow = false,
  wide = false,
  className,
}: {
  children: ReactNode;
  narrow?: boolean;
  /** A little more room, for a page with a column on each side of the content. */
  wide?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("mx-auto w-full px-4 pb-10 pt-2 sm:px-6", wide ? "max-w-[110rem]" : "max-w-6xl")}>
      <div className={cn("space-y-6", narrow && "max-w-3xl", className)}>{children}</div>
    </div>
  );
}
