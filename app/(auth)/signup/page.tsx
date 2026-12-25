// app/(auth)/signup/page.tsx
"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { AnimatePresence } from "framer-motion";
import { submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import AuthMessage from "@/components/auth/AuthMessage";
import FormContainer from "@/components/auth/FormContainer";
import WhatHappensNext from "@/components/auth/WhatHappensNext";
import { Button } from "@/components/ui/shadcn-button";
import FirstStepSignup from "./FirstStepSignup";
import SecondStepSignup from "./SecondStepSignup";
import {
  slideVariants,
  slideTransition,
  useStepNavigation,
} from "@/lib/framer-motion/utils";
import type { SignupFormData } from "@/lib/validations/auth/signup";
import { signupAction } from "@/lib/actions/auth/actions";
import { useRouter } from "next/navigation";
import { compressFileForUpload } from "@/lib/utils/file-compression";

export default function SignupPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [direction, setDirection] = useState(0);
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

  const { handleNext, handleBack } = useStepNavigation(setStep, setDirection);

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

  // Show success message if registration was successful
  if (successMessage) {
    return (
      <AuthLayout aside={<WhatHappensNext now={2} />}>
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
    <AuthLayout aside={<WhatHappensNext now={1} />}>
      <div className="relative">
        {error && <AuthMessage tone="error">{error}</AuthMessage>}
        <AnimatePresence mode="popLayout" initial={false} custom={direction}>
          {step === 1 ? (
            <FirstStepSignup
              key="step1"
              formData={formData}
              handleChange={handleChange}
              handleNext={handleNext}
              direction={direction}
              slideVariants={slideVariants}
              slideTransition={slideTransition}
            />
          ) : (
            <SecondStepSignup
              key="step2"
              formData={formData}
              handleChange={handleChange}
              handleBack={handleBack}
              handleSubmit={handleSubmit}
              pending={isPending}
              direction={direction}
              slideVariants={slideVariants}
              slideTransition={slideTransition}
            />
          )}
        </AnimatePresence>
      </div>
    </AuthLayout>
  );
}
