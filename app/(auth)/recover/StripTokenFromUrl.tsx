"use client";

import { useEffect } from "react";

// The recovery token is in the address the person opened. Once the page has it, take it out of the address bar and the
// history entry, so it is not left in a screenshot, a shared screen or the browser's history. The button already has it.
// (The first request still carries it: the link has to, and the page sends no referrer.)
export default function StripTokenFromUrl() {
  useEffect(() => {
    if (window.location.search) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);
  return null;
}
