"use client";

// The page a person sees when a screen crashed and no closer error file handles it: the landing and sign-in pages, the
// bill, the menu preview (app/error.tsx) and the platform screens (app/super-admin-dashboard/error.tsx). The staff
// screens and the guest menus have their own, with their own words (app/owner-dashboard/error.tsx, MenuError).
//
// It says that something went wrong, never what: the message of an error can hold a query or a name. A person who has to
// report it can quote the reference (Next's digest), which is also in the server log next to the real error.
// A page from before a deploy is the one case with a known cause: it calls an action the new build no longer has (see
// lib/client/stale-build.ts), so that is said plainly, with a reload.

import { useEffect } from "react";
import HomeLink from "@/components/errors/HomeLink";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/errors/styles";
import { isStaleActionError, UPDATE_READY_BODY, UPDATE_READY_TITLE } from "@/lib/client/stale-build";

export default function ErrorScreen({
  error,
  retry,
  variant = "page",
}: {
  error: unknown;
  retry: () => void;
  /** "page": the whole screen. "panel": inside a dashboard's layout, so the sidebar stays on screen. */
  variant?: "page" | "panel";
}) {
  const old = isStaleActionError(error);
  const digest = (error as { digest?: unknown } | null)?.digest;
  const reference = typeof digest === "string" && digest ? digest : null;

  useEffect(() => {
    // For whoever looks into it; the person is told nothing technical.
    if (!old) console.error("Page crashed:", error);
  }, [error, old]);

  return (
    <div
      role="alert"
      className={
        variant === "page"
          ? "flex min-h-dvh flex-col items-center justify-center gap-3 bg-screen px-6 py-12 text-center"
          : "mx-auto flex max-w-lg flex-col items-center gap-3 px-6 py-16 text-center"
      }
    >
      <h1 className="text-2xl font-bold leading-tight text-text">{old ? UPDATE_READY_TITLE : "Something went wrong"}</h1>
      <p className="max-w-sm text-base leading-relaxed text-stone-600">
        {old ? UPDATE_READY_BODY : "This page could not be loaded. Try again, or go back to the home page."}
      </p>
      <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
        {old ? (
          <button type="button" onClick={() => window.location.reload()} className={PRIMARY_BUTTON}>
            Reload
          </button>
        ) : (
          <>
            <button type="button" onClick={retry} className={PRIMARY_BUTTON}>
              Try again
            </button>
            {variant === "page" && <HomeLink className={SECONDARY_BUTTON} />}
          </>
        )}
      </div>
      {reference && !old && <p className="mt-2 text-xs text-stone-500">Reference: {reference}</p>}
    </div>
  );
}
