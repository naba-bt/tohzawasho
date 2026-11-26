"use client";

// What a staff screen shows when it crashed (issue #98). Before this, Next replaced the whole page with its
// own "This page couldn't load", with no word about why, and whatever was on the screen was gone. The usual
// cause after a deploy is a button that calls an action the new version no longer has (a page from the old
// build): that is said plainly, with a reload. The Add Order panel saves its cart, so a reload keeps it.

import { useEffect } from "react";
import { isStaleActionError, UPDATE_READY_BODY, UPDATE_READY_TITLE } from "@/lib/client/stale-build";

export default function StaffError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const old = isStaleActionError(error);

  useEffect(() => {
    // Not the old-build case: leave a trace in the browser console for whoever looks into it.
    if (!old) console.error("Staff screen crashed:", error);
  }, [error, old]);

  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center gap-3 px-6 py-16 text-center">
      <h1 className="text-xl font-semibold">{old ? UPDATE_READY_TITLE : "This screen stopped working"}</h1>
      <p className="text-sm text-muted-foreground">
        {old ? UPDATE_READY_BODY : "Reload it to carry on. Orders and payments that were already saved are not affected."}
      </p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="h-11 rounded-full bg-copper-700 px-6 text-sm font-bold text-white transition-colors hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
        >
          Reload
        </button>
        {!old && (
          <button
            type="button"
            onClick={reset}
            className="h-11 rounded-full px-5 text-sm font-semibold text-copper-900 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700"
          >
            Try again
          </button>
        )}
      </div>
    </div>
  );
}
