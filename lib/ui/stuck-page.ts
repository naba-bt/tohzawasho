// lib/ui/stuck-page.ts
// A menu or dialog (Radix) sets `pointer-events: none` on <body> while it is open and puts it back when it closes. When a
// dialog is opened from a menu item, or one is removed in the middle of closing, the putting back can be missed: nothing is
// open any more, the page still scrolls, but no click lands anywhere. The page is "stuck" when the lock is on and nothing
// that could own it is open. Pure, so a test can use plain values (components/ui/page-unlock-guard.tsx reads the page).

/** What counts as an open overlay that may rightfully hold the lock. */
export const OVERLAY_SELECTOR = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]';

export function isPageStuck(input: { bodyPointerEvents: string; openOverlays: number }): boolean {
  return input.bodyPointerEvents === "none" && input.openOverlays === 0;
}
