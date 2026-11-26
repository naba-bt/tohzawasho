"use client";

// "An update is ready" (audit F01, issue #98). Shown on every staff screen once this page is known to be from
// an older build (lib/client/stale-build.ts): a button that calls the server fails, and the screen would
// otherwise just stop updating. It is mounted once, in the staff layout, and also catches a failed call that
// no screen handled itself (an unhandled rejection), so a screen that does nothing special still gets the banner.
// It only tells and offers a reload: nothing reloads by itself, because a person may be in the middle of
// typing, and the Add Order panel's cart is saved and given back after the reload.

import { useEffect, useSyncExternalStore } from "react";
import { isStaleBuild, noteIfStale, subscribeStaleBuild, UPDATE_READY_BODY, UPDATE_READY_TITLE } from "@/lib/client/stale-build";

export default function UpdateNotice() {
  const stale = useSyncExternalStore(subscribeStaleBuild, isStaleBuild, () => false);

  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => void noteIfStale(event.reason);
    const onError = (event: ErrorEvent) => void noteIfStale(event.error);
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onError);
    return () => {
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onError);
    };
  }, []);

  if (!stale) return null;
  return (
    <div
      role="alert"
      className="fixed inset-x-0 top-0 z-[60] flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b border-copper-300 bg-copper-100 px-4 py-3 text-sm text-primary-ink shadow-sm"
    >
      <p className="max-w-prose">
        <strong className="font-semibold">{UPDATE_READY_TITLE}.</strong> {UPDATE_READY_BODY}
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="h-10 rounded-full bg-copper-700 px-5 text-sm font-bold text-white transition-colors hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
      >
        Reload
      </button>
    </div>
  );
}
