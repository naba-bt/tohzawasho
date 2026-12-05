// app/(auth)/signup/google/page.tsx
"use client";

// Sign up a new restaurant with Google instead of a password. The form comes first (business name, the email Google
// will confirm, phone, licence). It is saved as a draft, then the browser goes on to Google; the account is made, as
// pending, only when Google confirms the same email. See lib/auth/signup-drafts.ts.
import AuthLayout from "@/components/auth/AuthLayout";
import FormContainer from "@/components/auth/FormContainer";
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
          <Button asChild className="w-full">
            <Link href="/signup">Sign up with a password</Link>
          </Button>
        </FormContainer>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <FormContainer title="Joenpa Lekso!" subtitle="Sign up with your Google account. No password needed.">
        <div className="w-full">
          {error && (
            <div role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-600">
              {error}
            </div>
          )}
          <InputField type="text" placeholder="Enter Business Name" label="Business Name" name="businessName" value={fields.businessName} onChange={onChange} />
          <InputField type="email" placeholder="The email of your Google account" label="Google email" name="email" value={fields.email} onChange={onChange} />
          <InputField type="text" placeholder="Enter Phone Number" label="Phone Number" name="phoneNumber" value={fields.phoneNumber} onChange={onChange} />
          <InputField type="file" label="Business licence (PDF, JPG or PNG)" name="licenseFile" onChange={onChange} />
          <Button onClick={submit} disabled={busy || available === null} className="w-full py-3 lg:py-4 mt-2 text-base font-medium">
            {busy ? "Please wait…" : "Continue with Google"}
          </Button>
          <p className="mt-6 mb-4 text-center text-sm text-text">
            You must choose the Google account that uses this email. Your request is then reviewed before you can sign in.
          </p>
          <p className="text-center text-sm text-text">
            Already have an account?{" "}
            <Link href="/login" className="font-medium text-primary-ink hover:underline">
              Log In
            </Link>
          </p>
        </div>
      </FormContainer>
    </AuthLayout>
  );
}
