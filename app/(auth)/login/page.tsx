// app/(auth)/login/page.tsx
"use client";

import { authLinkClass, submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import AuthMessage from "@/components/auth/AuthMessage";
import FormContainer from "@/components/auth/FormContainer";
import { useAuth } from "@/components/AuthProvider";
import { GoogleSignIn, SignInNotice } from "@/components/auth/GoogleSignIn";
import { useProviders } from "@/components/auth/useProviders";
import InputField from "@/components/ui/InputField";
import { Button } from "@/components/ui/shadcn-button";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useState } from "react";
import toast from "react-hot-toast";

export default function LoginPage() {
  const router = useRouter();
  const { refreshSession } = useAuth();
  const providers = useProviders();
  // Owners and admins have moved to Google: it leads, and the password form is only for staff and the platform team.
  const googleFirst = providers.loaded && providers.google && !providers.passwordSignup;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formData, setFormData] = useState({
    identifier: "", // email OR username
    password: "",
  });

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const loadingToast = toast.loading("Signing you in...");

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          emailOrPhone: formData.identifier.trim(),
          password: formData.password,
        }),
      });
      const result = await response.json();

      toast.dismiss(loadingToast);

      if (!result.success) {
        const msg = result.error || "Login failed. Please try again.";
        toast.error(msg);
        setError(msg);
        setLoading(false);
        return;
      }

      toast.success("Welcome back! Redirecting...");
      // The provider still holds the signed-out state from page load; refresh it first or the
      // dashboard's route guard sees no user and sends us straight back to /login.
      await refreshSession();
      setTimeout(() => router.push(result.redirectUrl || "/"), 1000);
    } catch (err) {
      console.error("Login error:", err);
      toast.dismiss(loadingToast);
      toast.error("An unexpected error occurred. Please try again.");
      setError("An unexpected error occurred. Please try again.");
      setLoading(false);
    }
  };

  const passwordForm = (
    <form onSubmit={handleSubmit}>
      {error && <AuthMessage tone="error">{error}</AuthMessage>}

      <InputField
        type="text"
        label={googleFirst ? "Username or email" : "Email or username"}
        name="identifier"
        autoComplete="username"
        value={formData.identifier}
        onChange={handleChange}
        error={error && formData.identifier === "" ? "This field is required" : undefined}
      />

      <InputField
        type="password"
        label="Password"
        name="password"
        autoComplete="current-password"
        value={formData.password}
        onChange={handleChange}
        error={error && formData.password === "" ? "This field is required" : undefined}
      />

      <Button type="submit" disabled={loading} className={submitClass}>
        {loading ? "Signing in..." : "Sign in"}
      </Button>

      {/* A reset code only means something while some role besides staff still has a password. */}
      {providers.passwordForOthers && (
        <p className="mt-3">
          <Link href="/forgot-password" className={`${authLinkClass} inline-flex min-h-11 items-center text-[0.9375rem]`}>
            Forgot password?
          </Link>
        </p>
      )}

      {!googleFirst && <GoogleSignIn />}
    </form>
  );

  return (
    <AuthLayout>
      <FormContainer
        title="Sign in"
        subtitle={
          googleFirst
            ? "Owners and admins sign in with Google."
            : "Owners use their email. Waiters, kitchen and bar use the username they were given."
        }
      >
        <Suspense fallback={null}>
          <SignInNotice leading={googleFirst} />
        </Suspense>

        {googleFirst ? (
          <>
            <GoogleSignIn leading />
            <details className="mt-6 rounded-lg border border-copper-200 p-4" open={!!error}>
              <summary className="cursor-pointer rounded-sm font-medium text-serve-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                Sign in with a password
              </summary>
              <p className="mb-5 mt-1 text-sm text-serve">For staff (waiter, kitchen, bar) and the platform team.</p>
              {passwordForm}
            </details>
          </>
        ) : (
          passwordForm
        )}

        <p className="mt-8 border-t border-copper-200 pt-6 text-[0.9375rem] text-serve">
          New here?{" "}
          <Link href="/signup" className={authLinkClass}>
            Register your restaurant
          </Link>
        </p>
      </FormContainer>
    </AuthLayout>
  );
}
