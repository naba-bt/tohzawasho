// app/(auth)/signup/google/page.tsx
"use client";

// Sign up a new restaurant with Google instead of a password. The form comes first (business name, the email Google
// will confirm, phone, licence). It is saved as a draft, then the browser goes on to Google; the account is made, as
// pending, only when Google confirms the same email. See lib/auth/signup-drafts.ts.
import { authLinkClass, submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import AuthMessage from "@/components/auth/AuthMessage";
import { focusFirstError } from "@/components/auth/focus-first-error";
import FormContainer from "@/components/auth/FormContainer";
import { type FieldErrors, stepErrors } from "@/components/auth/signup-steps";
import StepBar from "@/components/auth/StepBar";
import StepButtons from "@/components/auth/StepButtons";
import StepSlide from "@/components/auth/StepSlide";
import FileField from "@/components/ui/FileField";
import InputField from "@/components/ui/InputField";
import { Button } from "@/components/ui/shadcn-button";
import { compressFileForUpload } from "@/lib/utils/file-compression";
import { FileText, KeyRound, Store } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

const STEPS = [
  {
    id: "restaurant",
    name: "Restaurant",
    icon: Store,
    title: "Register your restaurant",
    subtitle: "Joenpa Lekso! Guests will see this name on your menu.",
    next: "Next",
  },
  {
    id: "google",
    name: "Google",
    icon: KeyRound,
    title: "Which Google account is yours?",
    subtitle: "You will sign in with it, so you do not need a password.",
    next: "Next",
  },
  {
    id: "licence",
    name: "Licence",
    icon: FileText,
    title: "Add your business licence",
    subtitle: "We check it before we open your account.",
    next: "Continue with Google",
  },
] as const;

export default function GoogleSignupPage() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [fields, setFields] = useState({ businessName: "", email: "", phoneNumber: "" });
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(1);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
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
    setFieldErrors((old) => ({ ...old, [type === "file" ? "licenseFile" : name]: undefined }));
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

  const current = STEPS[step - 1];

  const open = (to: number) => {
    setDirection(to > step ? 1 : -1);
    setFieldErrors({});
    setError(null);
    setStep(to);
  };

  const next = (form: HTMLFormElement) => {
    if (busy) return;
    const errors = stepErrors(current.id, { ...fields, licenseFile: file });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      focusFirstError(form);
      return;
    }
    if (step < STEPS.length) open(step + 1);
    else void submit();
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
    <AuthLayout
      cardName={fields.businessName}
      foot={
        <>
          Have an account?{" "}
          <Link href="/login" className={authLinkClass}>
            Sign in
          </Link>
        </>
      }
    >
        <StepBar steps={STEPS} now={step} onOpen={open} disabled={busy} />
        {error && <AuthMessage tone="error">{error}</AuthMessage>}
        <StepSlide step={step} direction={direction}>
          <FormContainer title={current.title} subtitle={current.subtitle}>
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                next(e.currentTarget);
              }}
            >
              {current.id === "restaurant" && (
                <>
                  <InputField
                    type="text"
                    label="Business name"
                    name="businessName"
                    autoComplete="organization"
                    value={fields.businessName}
                    onChange={onChange}
                    error={fieldErrors.businessName}
                  />
                  <InputField
                    type="text"
                    label="Phone number"
                    name="phoneNumber"
                    autoComplete="tel"
                    inputMode="tel"
                    value={fields.phoneNumber}
                    onChange={onChange}
                    error={fieldErrors.phoneNumber}
                  />
                </>
              )}
              {current.id === "google" && (
                  <InputField
                    type="email"
                    label="Google email"
                    name="email"
                    autoComplete="email"
                    hint="Choose this same account when Google asks."
                    value={fields.email}
                    onChange={onChange}
                    error={fieldErrors.email}
                  />
              )}
              {current.id === "licence" && (
                <FileField
                  label="Business licence"
                  name="licenseFile"
                  file={file}
                  onChange={onChange}
                  onRemove={() => setFile(null)}
                  hint="PDF, JPG or PNG"
                  error={fieldErrors.licenseFile}
                />
              )}
              <StepButtons
                label={current.next}
                last={step === STEPS.length}
                busy={busy && "Please wait…"}
                disabled={available === null}
                onBack={step > 1 ? () => open(step - 1) : undefined}
              />
            </form>
          </FormContainer>
        </StepSlide>
    </AuthLayout>
  );
}
