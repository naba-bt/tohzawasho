"use client";

// What a guest sees when the menu page could not be loaded (the database did not answer): a plain message and a
// button to try again. Used by the table's menu (/t/<token>) and the restaurant's menu (/menu/<id>); the owner's
// screens have their own (app/owner-dashboard/error.tsx). Without it Next shows its own generic error page.
//
// The page fails in a Server Component, so the button calls retry(), which asks the server for the page again.
// reset() would only re-render the failed result without fetching it (Next 16.3+, file-conventions/error).

import { useEffect } from "react";

export default function MenuError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    // For whoever looks into it; the guest is told nothing technical.
    console.error("Menu page could not be loaded:", error);
  }, [error]);

  return (
    <main role="alert" className="font-menu flex min-h-dvh flex-col items-center justify-center gap-3 bg-screen px-6 text-center">
      <h1 className="text-xl font-extrabold leading-tight tracking-[-0.02em] text-text">Something went wrong</h1>
      <p className="max-w-xs text-[0.9375rem] leading-relaxed text-stone-600">The menu could not be loaded. Please try again.</p>
      <button
        type="button"
        onClick={retry}
        className="mt-3 flex h-12 items-center justify-center rounded-full bg-copper-700 px-8 text-base font-bold text-white transition-colors hover:bg-copper-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-copper-700 focus-visible:ring-offset-2"
      >
        Try again
      </button>
    </main>
  );
}
