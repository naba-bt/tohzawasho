import type { ReactNode } from "react";
import { RiseTitle } from "@/components/dashboard/motion";
import { cn } from "@/lib/utils";
import { BellSlot } from "./pinned-bell";

// Every owner page starts with this: one h1 at one size, an optional line under it, an optional count
// beside it (outside the h1, so it is not read as part of the title), and actions on the right, then the alerts bell.
export function PageHeader({
  title,
  description,
  count,
  actions,
  className,
  rise = true,
}: {
  title: string;
  description?: string;
  count?: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** The title rises in letter by letter when the page opens. Off for loading skeletons. */
  rise?: boolean;
}) {
  const titleClass = "font-heading text-2xl font-semibold tracking-tight";
  return (
    <div data-page-header="" className={cn("flex flex-wrap items-start justify-between gap-3", className)}>
      {/* flex-1 from an 18rem start: the line under the title wraps before the actions drop below it */}
      <div className="min-w-0 flex-1 basis-72 space-y-1">
        <div className="flex items-center gap-2.5">
          {rise ? <RiseTitle text={title} className={titleClass} /> : <h1 className={titleClass}>{title}</h1>}
          {count !== undefined && count !== null && (
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-sm font-medium text-muted-foreground">
              {count}
            </span>
          )}
        </div>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {/* The buttons, then the bell. From 768px, with a line under the title, they sit 6px lower: centred on the title
          and the line's first row (a 56px band), so the header reads as one band. A fixed offset, not items-center, so a
          line that wraps to two rows doesn't pull them down with it. A page with no buttons still has the bell here. */}
      <div
        className={cn(
          "flex max-w-full shrink-0 flex-wrap items-center gap-2",
          !actions && "hidden md:flex",
          description && "md:mt-1.5",
        )}
      >
        {actions}
        {/* The alerts bell's spot, from 768px (below that the phone's top bar has it): the dashboard's one bell is shown
            here (PinnedBell, owner-dashboard layout), so it sits right after the buttons and moves with them. */}
        <BellSlot />
      </div>
    </div>
  );
}
