"use client";

// The "prove it is you" part of the staff-credential dialogs. Wherever Google is on for the person's role they confirm with
// Google (a short-lived mark on this session, set when Google comes back); only where Google is off do they type a password.
import { CheckCircle2 } from "lucide-react";
import { useState } from "react";
import toast from "react-hot-toast";
import { GoogleIcon } from "@/components/auth/GoogleIcon";
import { Button } from "@/components/ui/shadcn-button";
import { Label } from "@/components/ui/label";

/** `linked`: the account has a Google account linked (only meaningful in "google" mode; without it Google cannot confirm anything). */
export type Confirmation = { mode: "password" | "google"; confirmed: boolean; linked?: boolean };

interface Props {
  confirmation: Confirmation;
  /** The password field, rendered by the caller so its look stays the same as before. */
  passwordField: React.ReactNode;
  passwordLabel: string;
  htmlFor: string;
}

export default function ConfirmIdentity({ confirmation, passwordField, passwordLabel, htmlFor }: Props) {
  const [busy, setBusy] = useState(false);

  if (confirmation.mode === "password") {
    return (
      <div className="space-y-2">
        <Label htmlFor={htmlFor}>{passwordLabel}</Label>
        {passwordField}
      </div>
    );
  }

  if (confirmation.confirmed) {
    return (
      <p role="status" className="flex items-center gap-2 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-700">
        <CheckCircle2 className="size-4 shrink-0" aria-hidden />
        Confirmed with Google. You can save this change.
      </p>
    );
  }

  if (confirmation.linked === false) {
    return (
      <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
        Link your Google account first, then you can change staff logins.{" "}
        <a href="/owner-dashboard/profile" className="font-medium underline underline-offset-2">
          Open your profile
        </a>
      </p>
    );
  }

  const confirm = async () => {
    setBusy(true);
    try {
      const response = await fetch("/api/auth/google/reauth", { method: "POST" });
      const body = (await response.json().catch(() => null)) as { success?: boolean; url?: string; error?: string } | null;
      if (!response.ok || !body?.success || !body.url) {
        toast.error(body?.error ?? "Could not start the confirmation. Please try again.");
        return;
      }
      window.location.assign(body.url); // a full page navigation: Google, then back to this page
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border bg-muted/30 p-3">
      <p className="text-sm text-muted-foreground">Your account signs in with Google, so confirm with Google before changing someone&apos;s login.</p>
      {/* Same button as "Continue with Google" on the login page. */}
      <Button type="button" variant="outline" className="w-full" onClick={confirm} disabled={busy}>
        <GoogleIcon />
        {busy ? "Opening Google…" : "Confirm with Google"}
      </Button>
    </div>
  );
}
