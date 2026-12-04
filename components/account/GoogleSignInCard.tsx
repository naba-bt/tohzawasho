"use client";

// Where an owner or super admin links a Google account to their own account. Asks for the password again before
// sending them to Google, and reports what happened when they come back (?google=…).
import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/shadcn-button";

interface Status {
  configured: boolean;
  eligible: boolean;
  linked: boolean;
  email: string | null;
}

const RESULTS: Record<string, { ok: boolean; text: string }> = {
  linked: { ok: true, text: "Google account linked. You can now sign in with Google." },
  in_use: { ok: false, text: "That Google account is already linked to another account." },
  already_linked: { ok: false, text: "This account already has a Google account linked." },
  not_allowed: { ok: false, text: "Google sign-in is not available for this account." },
};

export function GoogleSignInCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/google/status", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: Status | null) => {
        if (!cancelled && body) setStatus(body);
      })
      .catch(() => {}); // the card stays hidden

    const params = new URLSearchParams(window.location.search);
    const result = RESULTS[params.get("google") ?? ""];
    if (result) {
      (result.ok ? toast.success : toast.error)(result.text);
      window.history.replaceState(null, "", window.location.pathname); // do not repeat the message on reload
    }
    return () => {
      cancelled = true;
    };
  }, []);

  // Nothing to show when Google sign-in is off, or for a role that cannot use it.
  if (!status || !status.configured || !status.eligible) return null;

  const link = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/google/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const body = await response.json();
      if (!body.success || !body.url) {
        setError(body.error || "Could not start Google sign-in. Please try again.");
        setBusy(false);
        return;
      }
      window.location.assign(body.url); // on to Google; the callback brings the browser back here
    } catch {
      setError("Could not start Google sign-in. Please try again.");
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in with Google</CardTitle>
        <CardDescription>
          {status.linked
            ? `Linked to ${status.email}. You can sign in with Google or with your password.`
            : "Link a Google account to sign in without typing your password. You will be asked for your password once, to confirm it is you."}
        </CardDescription>
      </CardHeader>
      {!status.linked && (
        <CardContent>
          <form onSubmit={link} className="space-y-3">
            <label className="block text-sm" htmlFor="google-link-password">
              Your password
            </label>
            <input
              id="google-link-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="w-full rounded-lg border border-text/40 bg-[#FBFEF9] px-4 py-3 text-text focus:border-primary focus:outline-none"
            />
            {error && (
              <p role="alert" className="text-sm text-red-600">
                {error}
              </p>
            )}
            <Button type="submit" disabled={busy || !password} variant="outline">
              {busy ? "Opening Google..." : "Link Google account"}
            </Button>
          </form>
        </CardContent>
      )}
    </Card>
  );
}
