// app/(auth)/invite/page.tsx: where the link in an invitation e-mail lands.
// Public on purpose (the person has no account yet), but it shows nothing without a live token, and the token alone
// opens nothing: the account is made only when Google confirms the invited address (lib/auth/invites.ts).
import type { Metadata } from "next";
import { submitClass } from "@/components/auth/auth-styles";
import AuthLayout from "@/components/auth/AuthLayout";
import FormContainer from "@/components/auth/FormContainer";
import { Button } from "@/components/ui/shadcn-button";
import Link from "next/link";
import { isGoogleConfigured, mayUseGoogle } from "@/lib/auth/google/config";
import { findOpenInvite } from "@/lib/auth/invites";
import { isAdminRolesEnabled } from "@/lib/auth/permissions";

// The link carries a token: do not hand it to other sites in the Referer header.
export const metadata: Metadata = { title: "Invitation", referrer: "no-referrer" };

const ROLE_LABEL = { "restaurant-admin": "a restaurant admin", "platform-admin": "a platform admin" } as const;

export default async function InvitePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = (await searchParams).token;
  const token = typeof raw === "string" ? raw : "";
  const invite = token ? await findOpenInvite(token) : null;

  if (!invite) {
    return (
      <AuthLayout>
        <FormContainer title="This invitation is not available" subtitle="It may have expired, been cancelled or already been used. Ask the person who invited you to send a new one.">
          <Button asChild variant="outline" className={submitClass}>
            <Link href="/login">Go to sign in</Link>
          </Button>
        </FormContainer>
      </AuthLayout>
    );
  }

  if (!isGoogleConfigured() || !isAdminRolesEnabled() || !mayUseGoogle(invite.role)) {
    return (
      <AuthLayout>
        <FormContainer title="Invitations are not open right now" subtitle="Please try again later, or ask the person who invited you.">
          <Button asChild variant="outline" className={submitClass}>
            <Link href="/login">Go to sign in</Link>
          </Button>
        </FormContainer>
      </AuthLayout>
    );
  }

  const place = invite.businessName ? ` of ${invite.businessName}` : "";
  return (
    <AuthLayout>
      <FormContainer title="You were invited" subtitle={`You were invited as ${ROLE_LABEL[invite.role]}${place}.`}>
        <p className="mb-6 text-balance leading-relaxed text-serve">
          Sign in with the Google account for <strong>{invite.email}</strong>. A different Google account will not work.
        </p>
        {/* A full page navigation: the server checks the invitation again and sends you on to Google. */}
        <Button asChild className={submitClass}>
          <a href={`/api/auth/google/start?invite=${encodeURIComponent(token)}`}>Continue with Google</a>
        </Button>
      </FormContainer>
    </AuthLayout>
  );
}
