"use client";

// "Sign up with Google instead of a password": a link under the signup form, shown only when the server says new
// restaurants may sign up with Google (GET /api/auth/providers).
import Link from "next/link";
import { authLinkClass } from "@/components/auth/auth-styles";
import { useEffect, useState } from "react";

export function GoogleSignupLink() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/providers")
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { googleSignup?: boolean } | null) => {
        if (!cancelled) setAvailable(body?.googleSignup === true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  if (!available) return null;
  return (
    <p className="mt-6 text-[0.9375rem] text-serve">
      Prefer not to set a password?{" "}
      <Link href="/signup/google" className={authLinkClass}>
        Sign up with Google
      </Link>
    </p>
  );
}
