"use client";

// A reminder at the top of the dashboards for someone who may sign in with Google and has not linked an account yet.
// It shows only when the server says Google is on for their role and nothing is linked (GET /api/auth/google/status),
// goes away for the rest of the visit when closed, and never shows on the page where the link is made.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

const DISMISSED = "tzs_google_link_banner_dismissed";

export function GoogleLinkBanner() {
  const pathname = usePathname();
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (sessionStorage.getItem(DISMISSED)) return;
    let cancelled = false;
    fetch("/api/auth/google/status", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { configured?: boolean; eligible?: boolean; linked?: boolean } | null) => {
        if (!cancelled && body?.configured && body.eligible && !body.linked) setShow(true);
      })
      .catch(() => {}); // no banner is better than a broken page
    return () => {
      cancelled = true;
    };
  }, []);

  const platform = pathname.startsWith("/super-admin-dashboard");
  const target = platform ? "/super-admin-dashboard/account" : "/owner-dashboard/profile";
  if (!show || pathname === target) return null;

  return (
    <div role="status" className="mx-4 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <span>
        <strong className="font-medium">Link your Google account.</strong> Sign in without typing your password. Passwords for owners and admins will be switched off later, so linking now keeps you from being locked out.
      </span>
      <span className="flex items-center gap-3">
        <Link href={target} className="font-medium underline">
          Link now
        </Link>
        <button
          type="button"
          aria-label="Dismiss"
          className="text-amber-900/70 hover:text-amber-900"
          onClick={() => {
            sessionStorage.setItem(DISMISSED, "1");
            setShow(false);
          }}
        >
          ✕
        </button>
      </span>
    </div>
  );
}
