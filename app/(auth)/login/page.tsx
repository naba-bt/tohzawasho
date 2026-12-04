// app/(auth)/login/page.tsx
"use client";

import AuthLayout from "@/components/auth/AuthLayout";
import FormContainer from "@/components/auth/FormContainer";
import { useAuth } from "@/components/AuthProvider";
import { GoogleSignIn } from "@/components/auth/GoogleSignIn";
import InputField from "@/components/ui/InputField";
import { Button } from "@/components/ui/shadcn-button";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useState } from "react";
import toast from "react-hot-toast";

export default function LoginPage() {
  const router = useRouter();
  const { refreshSession } = useAuth();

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

  return (
    <AuthLayout>
      <FormContainer
        title="Login to Your Account"
        subtitle="Welcome back! Please enter your details"
      >
        <form onSubmit={handleSubmit}>
          <InputField
            type="text"
            placeholder="Email address or username"
            label="Email or Username"
            name="identifier"
            value={formData.identifier}
            onChange={handleChange}
            error={
              error && formData.identifier === ""
                ? "This field is required"
                : undefined
            }
          />

          <InputField
            type="password"
            placeholder="Enter Password"
            label="Password"
            name="password"
            value={formData.password}
            onChange={handleChange}
            error={
              error && formData.password === ""
                ? "This field is required"
                : undefined
            }
          />

          {error && (
            <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-600 rounded-md text-sm">
              {error}
            </div>
          )}

          <Link
            href="/forgot-password"
            className="block text-right text-primary-ink mb-4 text-sm hover:underline"
          >
            Forgot password?
          </Link>

          <Button type="submit" disabled={loading} className="w-full">
            {loading ? (
              <>
                <div className="animate-spin mr-2 h-4 w-4 border-2 border-white border-t-transparent rounded-full"></div>
                Signing in...
              </>
            ) : (
              "Login"
            )}
          </Button>

          <Suspense fallback={null}>
            <GoogleSignIn />
          </Suspense>

          <p className="text-center mt-6 text-sm text-gray-600">
            Don&apos;t have an account?{" "}
            <Link
              href="/signup"
              className="text-primary-ink font-medium hover:underline"
            >
              Sign up
            </Link>
          </p>
        </form>
      </FormContainer>
    </AuthLayout>
  );
}
