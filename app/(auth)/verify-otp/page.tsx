"use client";

import { useState, useEffect, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { authLinkClass, submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import AuthMessage from "@/components/auth/AuthMessage";
import FormContainer from "@/components/auth/FormContainer";
import { Button } from "@/components/ui/shadcn-button";
import { controlClass } from "@/components/ui/field-styles";
import Link from "next/link";
import toast from "react-hot-toast";

function VerifyOTPForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const contact = searchParams.get("contact") || "";
  const [otpCode, setOtpCode] = useState<string[]>(["", "", "", "", "", ""]);
  const [timer, setTimer] = useState(300); // 5 minutes = 300 seconds
  const [canResend, setCanResend] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Timer for OTP expiry (5 minutes)
  useEffect(() => {
    if (timer > 0 && !canResend) {
      const interval = setInterval(() => {
        setTimer((prevTimer) => prevTimer - 1);
      }, 1000);
      return () => clearInterval(interval);
    } else if (timer === 0 && !canResend) {
      setCanResend(true);
      toast.error("OTP has expired. Please request a new code.");
    }
  }, [timer, canResend]);

  // Format timer display
  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  const handleResendOtp = async () => {
    if (canResend) {
      setLoading(true);
      const loadingToast = toast.loading("Resending verification code...");

      try {
        const response = await fetch("/api/auth/forgot-password", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ email: contact }),
        });

        const result = await response.json();
        toast.dismiss(loadingToast);

        if (result.success) {
          toast.success("New verification code sent!");
          setTimer(300); // Reset to 5 minutes
          setCanResend(false);
          setOtpCode(["", "", "", "", "", ""]);
          setError(null);
        } else {
          toast.error(result.error || "Failed to resend code");
        }
      } catch (error) {
        toast.dismiss(loadingToast);
        console.error("Error resending OTP:", error);
        toast.error("Failed to resend code. Please try again.");
      } finally {
        setLoading(false);
      }
    }
  };

  const handleInputChange = (index: number, value: string) => {
    // Only allow numbers and limit to 1 character
    if (value && !/^\d$/.test(value)) {
      return;
    }

    const newOtpCode = [...otpCode];
    newOtpCode[index] = value;
    setOtpCode(newOtpCode);

    // Clear error when user starts typing
    if (error) setError(null);

    // Auto-advance to next field if current field has a value
    if (value && index < 5) {
      // Use setTimeout to ensure the current input is updated first
      setTimeout(() => {
        const nextInput = document.getElementById(`otp-${index + 1}`);
        nextInput?.focus();
      }, 10);
    }

    // If all fields are filled, auto-submit after a brief delay
    if (value && index === 5 && newOtpCode.every((digit) => digit)) {
      setTimeout(() => {
        handleSubmit(newOtpCode.join(""));
      }, 100);
    }
  };

  // Handle backspace navigation between fields
  const handleKeyDown = (index: number, e: React.KeyboardEvent) => {
    if (e.key === "Backspace") {
      if (otpCode[index] === "" && index > 0) {
        // If current field is empty and backspace is pressed, move to previous field
        const prevInput = document.getElementById(`otp-${index - 1}`);
        prevInput?.focus();
      } else {
        // Clear current field
        const newOtpCode = [...otpCode];
        newOtpCode[index] = "";
        setOtpCode(newOtpCode);
        if (error) setError(null);
      }
    }
    // Handle arrow key navigation
    else if (e.key === "ArrowLeft" && index > 0) {
      const prevInput = document.getElementById(`otp-${index - 1}`);
      prevInput?.focus();
    } else if (e.key === "ArrowRight" && index < 5) {
      const nextInput = document.getElementById(`otp-${index + 1}`);
      nextInput?.focus();
    }
  };

  // Handle paste functionality
  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const pastedData = e.clipboardData
      .getData("text")
      .replace(/\D/g, "")
      .slice(0, 6);

    if (pastedData.length === 6) {
      const newOtpCode = pastedData.split("");
      setOtpCode(newOtpCode);
      if (error) setError(null);

      // Focus the last input
      setTimeout(() => {
        const lastInput = document.getElementById(`otp-5`);
        lastInput?.focus();
      }, 10);
    }
  };

  const handleSubmit = async (otp?: string) => {
    const otpToSubmit = otp || otpCode.join("");

    if (otpToSubmit.length !== 6) {
      setError("Please enter the complete 6-digit code");
      return;
    }

    setLoading(true);
    setError(null);
    const loadingToast = toast.loading("Verifying code...");

    try {
      const response = await fetch("/api/auth/verify-reset-otp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: contact, otp: otpToSubmit }),
      });

      const result = await response.json();
      toast.dismiss(loadingToast);

      if (result.success) {
        toast.success("Code verified successfully!");
        router.push(
          `/reset-password?token=${encodeURIComponent(result.resetToken)}`
        );
      } else {
        toast.error(result.error || "Invalid code");
        setError(result.error || "Invalid code");

        // Clear OTP fields on error
        setOtpCode(["", "", "", "", "", ""]);
        // Focus first input
        const firstInput = document.getElementById("otp-0");
        firstInput?.focus();
      }
    } catch (error) {
      toast.dismiss(loadingToast);
      console.error("Verify OTP error:", error);
      const errorMessage = "An unexpected error occurred. Please try again.";
      toast.error(errorMessage);
      setError(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    handleSubmit();
  };

  return (
    <AuthLayout>
      <FormContainer
        title="Type the code we sent"
        subtitle={
          <>
            Look for a 6-digit code in the inbox of{" "}
            <strong className="break-words font-semibold text-serve-strong">{contact || "your email address"}</strong>.
          </>
        }
      >
        <form onSubmit={handleFormSubmit}>
          {error && <AuthMessage tone="error">{error}</AuthMessage>}

          <fieldset>
            <legend className="sr-only">6-digit code</legend>
            <div className="grid grid-cols-6 gap-2 sm:gap-3">
              {[0, 1, 2, 3, 4, 5].map((index) => (
                <input
                  key={index}
                  id={`otp-${index}`}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={1}
                  aria-label={`Digit ${index + 1} of 6`}
                  aria-invalid={error ? true : undefined}
                  className={controlClass(error, "h-14 px-0 text-center text-xl font-semibold tabular-nums")}
                  value={otpCode[index]}
                  onChange={(e) => handleInputChange(index, e.target.value)}
                  onKeyDown={(e) => handleKeyDown(index, e)}
                  onPaste={handlePaste}
                  onFocus={(e) => e.target.select()}
                  autoFocus={index === 0}
                  disabled={loading}
                  autoComplete="one-time-code"
                />
              ))}
            </div>
          </fieldset>

          <div className="my-6 flex min-h-11 items-center text-[0.9375rem] text-serve">
            {timer > 0 ? (
              <p>
                The code works for <span className="font-semibold tabular-nums text-serve-strong">{formatTime(timer)}</span> more.
                After that you can ask for a new one.
              </p>
            ) : (
              <button
                type="button"
                onClick={handleResendOtp}
                disabled={loading}
                className={`${authLinkClass} min-h-11 disabled:opacity-60`}
              >
                {loading ? "Sending..." : "Send a new code"}
              </button>
            )}
          </div>

          <Button type="submit" className={submitClass} disabled={loading || otpCode.join("").length !== 6}>
            {loading ? "Checking..." : "Continue"}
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

export default function VerifyOTPPage() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <VerifyOTPForm />
    </Suspense>
  );
}
