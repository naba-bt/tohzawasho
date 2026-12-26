// app/(auth)/recover/page.tsx: where an account-recovery link lands (lib/auth/recovery.ts).
// Public on purpose, but it shows nothing without a live token. Whoever opens the link and signs in with a Google account
// gets the account, so the operator only hands it to a person they have verified.
import type { Metadata } from "next";
import { submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import FormContainer from "@/components/auth/FormContainer";
import { Button } from "@/components/ui/shadcn-button";
import Link from "next/link";
import { isGoogleConfigured, mayUseGoogle } from "@/lib/auth/google/config";
import { findOpenRecovery } from "@/lib/auth/recovery";
import StripTokenFromUrl from "./StripTokenFromUrl";

export const metadata: Metadata = { title: "Recover your account", referrer: "no-referrer" };

export default async function RecoverPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).token;
  const token = typeof raw === "string" ? raw : "";
  const recovery = token ? await findOpenRecovery(token) : null;

  if (!recovery || !isGoogleConfigured() || !mayUseGoogle(recovery.role)) {
    return (
      <AuthLayout>
        <FormContainer title="This link is not available" subtitle="It may have expired or already been used. Ask for a new one.">
          <Button asChild variant="outline" className={submitClass}>
            <Link href="/login">Go to sign in</Link>
          </Button>
        </FormContainer>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout>
      <StripTokenFromUrl />
      <FormContainer title="Recover your account" subtitle={`This reopens the account ${recovery.email}.`}>
        <p className="mb-6 text-balance leading-relaxed text-serve">
          Sign in with the Google account you want to use for it from now on. It replaces the one linked before.
        </p>
        {/* A full page navigation: the server checks the link again and sends you on to Google. */}
        <Button asChild className={submitClass}>
          <a href={`/api/auth/google/start?recover=${encodeURIComponent(token)}`}>Continue with Google</a>
        </Button>
      </FormContainer>
    </AuthLayout>
  );
}
