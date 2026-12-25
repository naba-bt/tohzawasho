"use client";

import { useEffect, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import * as z from "zod";
import { submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import AuthMessage from "@/components/auth/AuthMessage";
import FormContainer from "@/components/auth/FormContainer";
import InputField from "@/components/ui/InputField";
import { Button } from "@/components/ui/shadcn-button";
import PasswordStrengthIndicator from "@/components/ui/PasswordStrengthIndicator";
import toast from "react-hot-toast";

// Strong password validation schema
const strongPasswordValidation = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128, "Password must not exceed 128 characters")
  .refine(
    (password) => /[a-z]/.test(password),
    "Password must contain at least one lowercase letter"
  )
  .refine(
    (password) => /[A-Z]/.test(password),
    "Password must contain at least one uppercase letter"
  )
  .refine(
    (password) => /\d/.test(password),
    "Password must contain at least one number"
  )
  .refine(
    (password) => /[!@#$%^&*(),.?":{}|<>]/.test(password),
    'Password must contain at least one special character (!@#$%^&*(),.?":{}|<>)'
  );

const resetPasswordSchema = z
  .object({
    newPassword: strongPasswordValidation,
    confirmPassword: z.string(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Passwords don't match",
    path: ["confirmPassword"],
  });

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const resetToken = searchParams.get("token") || "";

  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState({
    newPassword: "",
    confirmPassword: "",
  });
  const [errors, setErrors] = useState<{
    newPassword?: string;
    confirmPassword?: string;
    general?: string;
  }>({});

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    // Clear error when user starts typing
    if (errors[name as keyof typeof errors]) {
      setErrors((prev) => ({ ...prev, [name]: undefined }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setErrors({});

    // Validate the form data
    try {
      resetPasswordSchema.parse(formData);
    } catch (error) {
      if (error instanceof z.ZodError) {
        const newErrors: Record<string, string> = {};
        const passwordErrors: string[] = [];

        error.errors.forEach((err) => {
          if (err.path) {
            const fieldName = err.path[0].toString();
            if (fieldName === "newPassword") {
              passwordErrors.push(err.message);
            } else {
              newErrors[fieldName] = err.message;
            }
          }
        });

        // One problem at a time, under the field. The whole list is in the field's hint.
        if (passwordErrors.length > 0) newErrors.newPassword = passwordErrors[0];

        setErrors(newErrors);
        setIsLoading(false);
        return;
      }
    }

    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          resetToken,
          newPassword: formData.newPassword,
          confirmPassword: formData.confirmPassword,
        }),
      });

      const data = await response.json();

      if (response.ok) {
        toast.success(
          "Password reset successfully! You can now sign in with your new password.",
          {
            position: "top-right",
          }
        );
        router.push("/signin");
      } else {
        if (data.errors) {
          setErrors(data.errors);
        } else {
          setErrors({
            general:
              data.error || "Failed to reset password. Please try again.",
          });
        }
      }
    } catch (error) {
      console.error("Reset password error:", error);
      setErrors({ general: "Something went wrong. Please try again." });
    } finally {
      setIsLoading(false);
    }
  };

  // Redirect if no token is present
  useEffect(() => {
    if (!resetToken) {
      router.push("/forgot-password");
    }
  }, [resetToken, router]);

  if (!resetToken) {
    return null; // or a loading spinner
  }

  return (
    <AuthLayout>
      <FormContainer title="Choose a new password" subtitle="You will use it the next time you sign in.">
        <form onSubmit={handleSubmit}>
          {errors.general && <AuthMessage tone="error">{errors.general}</AuthMessage>}

          <InputField
            type="password"
            label="New password"
            name="newPassword"
            autoComplete="new-password"
            hint="At least 8 characters, with a capital letter, a small letter, a number and a symbol."
            value={formData.newPassword}
            onChange={handleInputChange}
            error={errors.newPassword}
          />
          <PasswordStrengthIndicator password={formData.newPassword} className="mb-5" />

          <InputField
            type="password"
            label="Confirm new password"
            name="confirmPassword"
            autoComplete="new-password"
            value={formData.confirmPassword}
            onChange={handleInputChange}
            error={errors.confirmPassword}
          />

          <Button type="submit" className={submitClass} disabled={isLoading}>
            {isLoading ? "Saving..." : "Save the new password"}
          </Button>
        </form>
      </FormContainer>
    </AuthLayout>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <ResetPasswordForm />
    </Suspense>
  );
}
