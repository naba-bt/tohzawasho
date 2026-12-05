"use client";

// The way out of an error or "not found" page: the visitor's own home (the dashboard of their role) when someone is
// signed in, the landing page when nobody is. The page around it stays static; only this link reads the session.
// Until the session answers the link is held back (same size, invisible), so it never shows "Go to the home page" for a
// moment and then switches under a finger. If the answer takes more than a couple of seconds the home page link appears
// anyway: the way out must not depend on the session check.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuthProfile } from "@/components/AuthProvider";
import { homeFor } from "@/lib/auth/routing";
import { PRIMARY_BUTTON } from "@/components/errors/styles";

const WAIT_MS = 2500;

export default function HomeLink({ className = PRIMARY_BUTTON }: { className?: string }) {
  const { profile, loading } = useAuthProfile();
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setGaveUp(true), WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  if (loading && !gaveUp) {
    return (
      <span aria-hidden="true" className={`${className} invisible`}>
        Go to the home page
      </span>
    );
  }

  const home = profile?.status === "approved" ? homeFor(profile.role) : null;
  return (
    <Link href={home ?? "/"} className={className}>
      {home ? "Back to your dashboard" : "Go to the home page"}
    </Link>
  );
}
