import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// The same padding and the same left edge on every owner page. `narrow` keeps the left edge and limits
// the line length, for reading pages (Guide, Setup).
export function PageShell({
  children,
  narrow = false,
  className,
}: {
  children: ReactNode;
  narrow?: boolean;
  className?: string;
}) {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-10 pt-2 sm:px-6">
      <div className={cn("space-y-6", narrow && "max-w-3xl", className)}>{children}</div>
    </div>
  );
}
