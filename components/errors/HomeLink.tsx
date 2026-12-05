"use client";

// The way out of an error or "not found" page: the visitor's own home (the dashboard of their role) when someone is
// signed in, the landing page when nobody is. The page around it stays static; only this link reads the session, so
// it shows "/" for a moment and then switches. The role-to-home answer is the one the proxy and the sign-in use.

import Link from "next/link";
import { useAuthProfile } from "@/components/AuthProvider";
import { homeFor } from "@/lib/auth/routing";
import { PRIMARY_BUTTON } from "@/components/errors/styles";

export default function HomeLink({ className = PRIMARY_BUTTON }: { className?: string }) {
  const { profile } = useAuthProfile();
  const home = profile?.status === "approved" ? homeFor(profile.role) : null;
  return (
    <Link href={home ?? "/"} className={className}>
      {home ? "Back to your dashboard" : "Go to the home page"}
    </Link>
  );
}
