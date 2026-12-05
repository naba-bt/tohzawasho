"use client";

import { useEffect } from "react";
import { useSidebar } from "@/components/ui/sidebar";

// On a tablet (768 to 1023px wide) the open sidebar takes a third of the screen, which squeezes the page beside it into
// a narrow column. So there it starts as the slim row of icons; the menu button still opens it in full.
export function TabletSidebarDefault() {
  const { setOpen } = useSidebar();
  useEffect(() => {
    if (window.matchMedia("(min-width: 768px) and (max-width: 1023.98px)").matches) setOpen(false);
    // Only when the dashboard first loads: after that the sidebar is where the person put it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
