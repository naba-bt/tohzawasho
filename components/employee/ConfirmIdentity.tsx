"use client";

// The "prove it is you" part of the staff-credential dialogs. A role that still has a password types it; a role that
// has moved to Google confirms with Google instead (a short-lived mark on this session, set when Google comes back).
import { useState } from "react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";
import { Label } from "@/components/ui/label";

export type Confirmation = { mode: "password" | "google"; confirmed: boolean };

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
    return <p className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-700">Confirmed with Google. You can save this change.</p>;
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
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">Your account signs in with Google, so confirm with Google before changing someone&apos;s login.</p>
      <Button type="button" variant="outline" onClick={confirm} disabled={busy}>
        {busy ? "Opening Google…" : "Confirm with Google"}
      </Button>
    </div>
  );
}
