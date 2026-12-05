"use client";

// Which sign-in methods the server offers (GET /api/auth/providers), for the login and password-reset pages. Until the
// answer arrives, and if it never does, everything defaults to "password works", so staff are never shown a page
// with no way to sign in.
import { useEffect, useState } from "react";

export interface Providers {
  loaded: boolean;
  google: boolean;
  googleSignup: boolean;
  /** A new restaurant owner may sign up and sign in with a password. False once owners have moved to Google. */
  passwordSignup: boolean;
  /** Any role other than staff (waiter, kitchen, bar) may still use a password, so "forgot password" still means something. */
  passwordForOthers: boolean;
}

const DEFAULT: Providers = { loaded: false, google: false, googleSignup: false, passwordSignup: true, passwordForOthers: true };

export function useProviders(): Providers {
  const [providers, setProviders] = useState<Providers>(DEFAULT);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/providers", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: Partial<Providers> | null) => {
        if (cancelled || !body) return;
        setProviders({
          loaded: true,
          google: body.google === true,
          googleSignup: body.googleSignup === true,
          passwordSignup: body.passwordSignup !== false,
          passwordForOthers: body.passwordForOthers !== false,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return providers;
}
