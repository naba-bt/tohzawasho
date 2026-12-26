// app/(auth)/signup/page.tsx
"use client";

import { FileText, KeyRound, Store } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { authLinkClass, submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import AuthMessage from "@/components/auth/AuthMessage";
import { focusFirstError } from "@/components/auth/focus-first-error";
import FormContainer from "@/components/auth/FormContainer";
import { GoogleSignupLink } from "@/components/auth/GoogleSignupLink";
import { type FieldErrors, stepErrors } from "@/components/auth/signup-steps";
import StepBar from "@/components/auth/StepBar";
import StepButtons from "@/components/auth/StepButtons";
import StepSlide from "@/components/auth/StepSlide";
import FileField from "@/components/ui/FileField";
import InputField from "@/components/ui/InputField";
import PasswordStrengthIndicator from "@/components/ui/PasswordStrengthIndicator";
import { Button } from "@/components/ui/shadcn-button";
import type { SignupFormData } from "@/lib/validations/auth/signup";
import { signupAction } from "@/lib/actions/auth/actions";
import { useRouter } from "next/navigation";
import { compressFileForUpload } from "@/lib/utils/file-compression";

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
    id: "account",
    name: "Account",
    icon: KeyRound,
    title: "Make your account",
    subtitle: "We write to this email when your account is open.",
    next: "Next",
  },
  {
    id: "licence",
    name: "Licence",
    icon: FileText,
    title: "Add your business licence",
    subtitle: "We check it before we open your account.",
    next: "Send",
  },
] as const;

export default function SignupPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [formData, setFormData] = useState<SignupFormData>({
    businessName: "",
    email: "",
    phoneNumber: "",
    password: "",
    confirmPassword: "",
    licenseFile: null,
  });

  const open = (to: number) => {
    setDirection(to > step ? 1 : -1);
    setFieldErrors({});
    setError(null);
    setStep(to);
  };

  // Once owners have moved to Google (PASSWORD_LOGIN_ROLES), the password form is not offered: go to the Google one.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/providers")
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { googleSignup?: boolean; passwordSignup?: boolean } | null) => {
        if (!cancelled && body?.passwordSignup === false && body.googleSignup) router.replace("/signup/google");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [router]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, type, files } = e.target;
    // A field that is being corrected loses its message; the button checks the step again.
    setFieldErrors((old) => ({ ...old, [name]: undefined }));

    if (type === "file" && files && files.length > 0) {
      const file = files[0];
      setFormData((prevData) => ({
        ...prevData,
        [name]: file,
      }));
    } else {
      const { value } = e.target;
      setFormData((prevData) => ({
        ...prevData,
        [name]: value,
      }));
    }
  };

  const handleSubmit = () => {
    startTransition(async () => {
      try {
        setError(null);

        // Create FormData for the API call
        const submitFormData = new FormData();
        submitFormData.append("businessName", formData.businessName);
        submitFormData.append("email", formData.email);
        submitFormData.append("phoneNumber", formData.phoneNumber);
        submitFormData.append("password", formData.password);
        submitFormData.append("confirmPassword", formData.confirmPassword);

        // Compress license file if provided
        if (formData.licenseFile) {
          try {
            const compressedFile = await compressFileForUpload(
              formData.licenseFile,
              "business-license"
            );
            submitFormData.append("licenseFile", compressedFile);
          } catch (compressionError) {
            setError(
              compressionError instanceof Error
                ? compressionError.message
                : "Failed to process license file. Please try a smaller file or convert to JPG/PNG."
            );
            return;
          }
        }

        const result = await signupAction(submitFormData);

        if (!result.success) {
          if (result.errors) {
            // Handle validation errors
            const errorMessages = Object.values(result.errors).flat();
            setError(errorMessages.join(", "));
          } else {
            setError(result.error || "Registration failed");
          }
          return;
        }

        // Success! Show success message
        setSuccessMessage(result.message || "Registration successful!");

        // Redirect to login after 3 seconds
        setTimeout(() => {
          router.push("/login");
        }, 3000);
      } catch (err) {
        console.error("Submission error:", err);
        setError("An unexpected error occurred. Please try again.");
      }
    });
  };

  const current = STEPS[step - 1];

  const next = (form: HTMLFormElement) => {
    if (isPending) return;
    const errors = stepErrors(current.id, formData);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      focusFirstError(form);
      return;
    }
    if (step < STEPS.length) open(step + 1);
    else handleSubmit();
  };

  // Show success message if registration was successful
  if (successMessage) {
    return (
      <AuthLayout cardName={formData.businessName}>
        <FormContainer title="Your registration is in" subtitle="Kadrinchey La! We will take you to the sign-in page in a moment.">
          <AuthMessage tone="success">{successMessage}</AuthMessage>
          <Button asChild variant="outline" className={submitClass}>
            <Link href="/login">Go to sign in</Link>
          </Button>
        </FormContainer>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      cardName={formData.businessName}
      foot={
        <>
          Have an account?{" "}
          <Link href="/login" className={authLinkClass}>
            Sign in
          </Link>
        </>
      }
    >
        <StepBar steps={STEPS} now={step} onOpen={open} disabled={isPending} />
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
                    value={formData.businessName}
                    onChange={handleChange}
                    error={fieldErrors.businessName}
                  />
                  <InputField
                    type="text"
                    label="Phone number"
                    name="phoneNumber"
                    autoComplete="tel"
                    inputMode="tel"
                    value={formData.phoneNumber}
                    onChange={handleChange}
                    error={fieldErrors.phoneNumber}
                  />
                </>
              )}
              {current.id === "account" && (
                <>
                  <InputField
                    type="email"
                    label="Email"
                    name="email"
                    autoComplete="email"
                    value={formData.email}
                    onChange={handleChange}
                    error={fieldErrors.email}
                  />
                  <div className="grid sm:grid-cols-2 sm:gap-x-4">
                    <InputField
                      type="password"
                      label="Password"
                      name="password"
                      autoComplete="new-password"
                      describedBy="password-rules"
                      value={formData.password}
                      onChange={handleChange}
                      error={fieldErrors.password}
                    />
                    <InputField
                      type="password"
                      label="Type it again"
                      name="confirmPassword"
                      autoComplete="new-password"
                      value={formData.confirmPassword}
                      onChange={handleChange}
                      error={fieldErrors.confirmPassword}
                    />
                  </div>
                  <PasswordStrengthIndicator id="password-rules" password={formData.password} className="-mt-1" />
                </>
              )}
              {current.id === "licence" && (
                <FileField
                  label="Business licence"
                  name="licenseFile"
                  file={formData.licenseFile}
                  onChange={handleChange}
                  onRemove={() => setFormData((old) => ({ ...old, licenseFile: null }))}
                  hint="A photo or a PDF"
                  error={fieldErrors.licenseFile}
                />
              )}
              <StepButtons
                label={current.next}
                last={step === STEPS.length}
                busy={isPending && "Sending…"}
                onBack={step > 1 ? () => open(step - 1) : undefined}
              />
            </form>
            {step === 1 && <GoogleSignupLink />}
          </FormContainer>
        </StepSlide>
    </AuthLayout>
  );
}
