"use client";

// "Sign up with Google instead of a password": a link under the signup form, shown only when the server says new
// restaurants may sign up with Google (GET /api/auth/providers).
import Link from "next/link";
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
    <p className="mt-4 text-center text-sm text-text">
      Prefer not to set a password?{" "}
      <Link href="/signup/google" className="font-medium text-primary-ink hover:underline">
        Sign up with Google
      </Link>
    </p>
  );
}
