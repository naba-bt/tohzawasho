"use client";

import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { ReactNode } from "react";
import { useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

const ring = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring";

// The top of the sidebar: the restaurant's logo and name, and the button that folds the sidebar away. The button
// lives here, beside what it moves, rather than in the page's top bar.
//  - Open: a small "collapse" button at the right of the name.
//  - Folded to icons: the logo itself is the way back. Under the pointer or keyboard it shows the "expand" icon.
//  - On a phone the sidebar is a panel over the page; the same button closes it (the top bar's menu button opens it).
// Ctrl+B / Cmd+B does the same from anywhere.
export function SidebarBrand({ logo, name, detail }: { logo: ReactNode; name: string; detail: string }) {
  const { state, isMobile, toggleSidebar } = useSidebar();
  const folded = state === "collapsed" && !isMobile;

  if (folded) {
    return (
      <button
        type="button"
        onClick={toggleSidebar}
        aria-label="Expand sidebar"
        title="Expand sidebar (Ctrl+B)"
        className={cn("group/brand relative mx-auto flex size-8 shrink-0 items-center justify-center rounded-md", ring)}
      >
        {/* The logo at icon size, so it sits inside the slim strip like the page icons under it. */}
        <span className="transition-opacity duration-150 group-hover/brand:opacity-0 group-focus-visible/brand:opacity-0 [&>div]:size-8 [&>div]:rounded-md [&_svg]:size-4">
          {logo}
        </span>
        <span
          aria-hidden="true"
          className="absolute inset-0 grid place-items-center rounded-md bg-sidebar-accent text-sidebar-accent-foreground opacity-0 transition-opacity duration-150 group-hover/brand:opacity-100 group-focus-visible/brand:opacity-100"
        >
          <PanelLeftOpen className="size-4" />
        </span>
      </button>
    );
  }

  return (
    <div className="flex items-center gap-3 px-2">
      {logo}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* A long name takes a second line rather than being cut short by the button beside it. Two lines and the
            type still fit the header's fixed height. */}
        <span className="line-clamp-2 break-words text-base font-bold leading-tight" title={name}>
          {name}
        </span>
        <span className="text-xs text-muted-foreground">{detail}</span>
      </div>
      <button
        type="button"
        onClick={toggleSidebar}
        aria-label={isMobile ? "Close menu" : "Collapse sidebar"}
        title={isMobile ? "Close menu" : "Collapse sidebar (Ctrl+B)"}
        className={cn(
          "-mr-1 grid size-11 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground md:size-8",
          ring,
        )}
      >
        <PanelLeftClose className="size-[1.125rem]" aria-hidden="true" />
      </button>
    </div>
  );
}
