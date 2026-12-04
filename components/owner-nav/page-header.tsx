import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// Every owner page starts with this: one h1 at one size, an optional line under it, an optional count
// beside it (outside the h1, so it is not read as part of the title), and actions on the right.
export function PageHeader({
  title,
  description,
  count,
  actions,
  className,
}: {
  title: string;
  description?: string;
  count?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-3", className)}>
      <div className="min-w-0 space-y-1">
        <div className="flex items-center gap-2.5">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {count !== undefined && count !== null && (
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-sm font-medium text-muted-foreground">
              {count}
            </span>
          )}
        </div>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
