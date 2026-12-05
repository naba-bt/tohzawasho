"use client";

// The entrance every owner page shares (the Dashboard has its own, richer one): each section of the page (the header,
// the tabs, the list) fades up a little after the one before. It runs when the page opens, never again on a refresh.
// It follows the system "reduce motion" setting, where only the fade is kept. The page's header (PageHeader) stays still:
// it holds the alerts bell, which is the same on every page and must not slide in again with each one (its title still
// rises in letter by letter).

import { MotionConfig, motion } from "framer-motion";
import { Children, isValidElement, type ReactNode } from "react";
import { PageHeader } from "./page-header";
import { fadeUp, stagger } from "@/components/dashboard/motion";

export function PageMotion({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <MotionConfig reducedMotion="user">
      <motion.div variants={stagger} initial="hidden" animate="show" className={className}>
        {Children.map(children, (child) =>
          child === null || child === undefined || typeof child === "boolean" ? null : isValidElement(child) && child.type === PageHeader ? (
            child
          ) : (
            // `empty:hidden`: a section that renders nothing (a strip with nothing to show) leaves no gap behind.
            <motion.div variants={fadeUp} className="empty:hidden">
              {child}
            </motion.div>
          ),
        )}
      </motion.div>
    </MotionConfig>
  );
}
