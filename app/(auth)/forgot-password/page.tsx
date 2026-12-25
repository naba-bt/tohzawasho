"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { authLinkClass, submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import AuthMessage from "@/components/auth/AuthMessage";
import FormContainer from "@/components/auth/FormContainer";
import InputField from "@/components/ui/InputField";
import { Button } from "@/components/ui/shadcn-button";
import Link from "next/link";
import toast from "react-hot-toast";
import { useProviders } from "@/components/auth/useProviders";

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const providers = useProviders();
  // Owners, admins and the platform team have no password to reset; staff passwords are reset by their manager.
  const nothingToReset = providers.loaded && !providers.passwordForOthers;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    // Show loading toast
    const loadingToast = toast.loading("Sending verification code...");

    try {
      const response = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email }),
      });

      const result = await response.json();

      // Dismiss loading toast
      toast.dismiss(loadingToast);

      if (result.success) {
        // Show success toast
        toast.success("Verification code sent to your email!");

        // Redirect to OTP verification page
        router.push(`/verify-otp?contact=${encodeURIComponent(email)}`);
      } else {
        // Show error toast
        toast.error(result.error || "Failed to send verification code");
        setError(result.error || "Failed to send verification code");
      }
    } catch (error) {
      // Dismiss loading toast
      toast.dismiss(loadingToast);

      console.error("Forgot password error:", error);
      const errorMessage = "An unexpected error occurred. Please try again.";
      toast.error(errorMessage);
      setError(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  if (nothingToReset) {
    return (
      <AuthLayout>
        <FormContainer
          title="No password to reset"
          subtitle="Owners and admins sign in with Google. If you are staff (waiter, kitchen, bar), ask your manager to reset your password."
        >
          <Button asChild className={submitClass}>
            <Link href="/login">Back to sign in</Link>
          </Button>
        </FormContainer>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <FormContainer
        title="Forgot your password?"
        subtitle="Type the email address of your account. We will send it a 6-digit code."
      >
        <form onSubmit={handleSubmit}>
          {error && <AuthMessage tone="error">{error}</AuthMessage>}

          <InputField
            type="email"
            label="Email"
            name="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />

          <Button type="submit" className={submitClass} disabled={loading || !email.trim()}>
            {loading ? "Sending..." : "Send the code"}
          </Button>
        </form>
        <p className="mt-8 border-t border-copper-200 pt-6 text-[0.9375rem] text-serve">
          Remember your password?{" "}
          <Link href="/login" className={authLinkClass}>
            Sign in
          </Link>
        </p>
      </FormContainer>
    </AuthLayout>
  );
}
