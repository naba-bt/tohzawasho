// app/(auth)/signup/google/page.tsx
"use client";

// Sign up a new restaurant with Google instead of a password. The form comes first (business name, the email Google
// will confirm, phone, licence). It is saved as a draft, then the browser goes on to Google; the account is made, as
// pending, only when Google confirms the same email. See lib/auth/signup-drafts.ts.
import { authLinkClass, submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import AuthMessage from "@/components/auth/AuthMessage";
import FormContainer from "@/components/auth/FormContainer";
import WhatHappensNext from "@/components/auth/WhatHappensNext";
import FileField from "@/components/ui/FileField";
import InputField from "@/components/ui/InputField";
import { Button } from "@/components/ui/shadcn-button";
import { compressFileForUpload } from "@/lib/utils/file-compression";
import Link from "next/link";
import { useEffect, useState } from "react";

export default function GoogleSignupPage() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [fields, setFields] = useState({ businessName: "", email: "", phoneNumber: "" });
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/providers")
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { googleSignup?: boolean } | null) => {
        if (!cancelled) setAvailable(body?.googleSignup === true);
      })
      .catch(() => !cancelled && setAvailable(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, type, files, value } = e.target;
    if (type === "file") setFile(files?.[0] ?? null);
    else setFields((previous) => ({ ...previous, [name]: value }));
  };

  const submit = async () => {
    setError(null);
    if (!fields.businessName.trim() || !fields.email.trim() || !fields.phoneNumber.trim() || !file) {
      setError("Please fill in every field and add your business licence.");
      return;
    }
    setBusy(true);
    try {
      const body = new FormData();
      body.append("businessName", fields.businessName);
      body.append("email", fields.email);
      body.append("phoneNumber", fields.phoneNumber);
      body.append("licenseFile", await compressFileForUpload(file, "business-license"));
      const response = await fetch("/api/auth/signup/google", { method: "POST", body });
      const result = (await response.json().catch(() => null)) as { success?: boolean; error?: string; next?: string } | null;
      if (!response.ok || !result?.success || !result.next) {
        setError(result?.error ?? "Something went wrong. Please try again.");
        return;
      }
      window.location.assign(result.next); // a full page navigation: the server sends you on to Google
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  if (available === false) {
    return (
      <AuthLayout>
        <FormContainer title="Not available right now" subtitle="Signing up with Google is not open yet.">
          <Button asChild className={submitClass}>
            <Link href="/signup">Sign up with a password</Link>
          </Button>
        </FormContainer>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout aside={<WhatHappensNext now={1} />}>
      <FormContainer
        title="Register your restaurant"
        subtitle="Joenpa Lekso! Sign up with your Google account. You do not need a password."
      >
        {error && <AuthMessage tone="error">{error}</AuthMessage>}
        <InputField type="text" label="Business name" name="businessName" autoComplete="organization" value={fields.businessName} onChange={onChange} />
        <InputField
          type="email"
          label="Google email"
          name="email"
          autoComplete="email"
          hint="Choose this same Google account on the next screen."
          value={fields.email}
          onChange={onChange}
        />
        <InputField type="text" label="Phone number" name="phoneNumber" autoComplete="tel" inputMode="tel" value={fields.phoneNumber} onChange={onChange} />
        <FileField label="Business licence" name="licenseFile" file={file} onChange={onChange} hint="PDF, JPG or PNG" />
        <Button onClick={submit} disabled={busy || available === null} className={submitClass}>
          {busy ? "Please wait…" : "Continue with Google"}
        </Button>
        <p className="mt-8 border-t border-copper-200 pt-6 text-[0.9375rem] text-serve">
          Already have an account?{" "}
          <Link href="/login" className={authLinkClass}>
            Sign in
          </Link>
        </p>
      </FormContainer>
    </AuthLayout>
  );
}
