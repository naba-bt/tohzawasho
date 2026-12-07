"use client";

import { useEffect } from "react";
import { isPageStuck, OVERLAY_SELECTOR } from "@/lib/ui/stuck-page";

// A safety net for "I can scroll but nothing is clickable": see lib/ui/stuck-page.ts. When the page has been left with clicks
// switched off and no menu or dialog is open, it switches them back on and writes a warning to the console that says which
// page it was and what was clicked last, so the cause can be found and fixed at its source. It does nothing otherwise.
const SETTLE_MS = 700; // longer than a dialog's closing animation, so a dialog that is still closing is never cut short

export function PageUnlockGuard() {
  useEffect(() => {
    let timer: number | undefined;
    let lastClicked = "";

    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest("button,a,[role=menuitem]") : null;
      lastClicked = target ? (target.getAttribute("aria-label") ?? target.textContent ?? "").trim().slice(0, 40) : "";
    };

    const check = () => {
      timer = undefined;
      if (document.body.style.pointerEvents !== "none") return;
      const openOverlays = document.querySelectorAll(OVERLAY_SELECTOR).length;
      if (isPageStuck({ bodyPointerEvents: document.body.style.pointerEvents, openOverlays })) {
        document.body.style.pointerEvents = "";
        console.warn(`[page-unlock] The page was left unclickable with nothing open; cleared. Page: ${location.pathname}. Last clicked: "${lastClicked}".`);
        return;
      }
      timer = window.setTimeout(check, SETTLE_MS); // an overlay is open (or closing): look again until the lock is gone
    };

    const observer = new MutationObserver(() => {
      if (document.body.style.pointerEvents === "none" && timer === undefined) timer = window.setTimeout(check, SETTLE_MS);
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ["style"] });
    document.addEventListener("click", onClick, { capture: true });
    return () => {
      observer.disconnect();
      document.removeEventListener("click", onClick, { capture: true });
      window.clearTimeout(timer);
    };
  }, []);
  return null;
}
