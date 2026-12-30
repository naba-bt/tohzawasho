"use client";

// "Continue with Google" for the login page. It shows only when the server says Google sign-in is switched on
// (GET /api/auth/providers), and it explains why a sign-in came back (?error=…). Google is only for accounts that
// already exist and have linked Google from their account page; there is no sign-up through it here.
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/shadcn-button";
import { useProviders } from "@/components/auth/useProviders";
import AuthMessage from "@/components/auth/AuthMessage";
import { submitClass } from "@/components/auth/auth-styles";
import { GoogleIcon } from "@/components/auth/GoogleIcon";
import { STAFF_REFUSAL_MESSAGES } from "@/lib/plans/messages";

export const GOOGLE_ERROR_MESSAGES: Record<string, string> = {
  google_disabled: "Google sign-in is not available right now. Please use your password.",
  google_busy: "Too many attempts. Please wait a few minutes and try again.",
  google_denied: "Google sign-in was cancelled.",
  google_expired: "That Google sign-in expired or was already used. Please try again.",
  google_failed: "We could not confirm your Google account. Please try again, or use your password.",
  google_session: "Sign in again, then link your Google account from your account page.",
  google_not_linked:
    "This Google account is not linked to a Tohzawasho account. Sign in with your password, then link Google from your account page.",
  google_not_approved: "Your account is not approved yet.",
  google_not_allowed: "Google sign-in is not available for this account. Please use your password.",
  google_not_invited: "Google sign-up is not open yet. Ask for an invitation.",
  signup_invalid: "Your sign-up expired or was started in another browser. Please fill in the form again.",
  signup_email_mismatch: "You chose a different Google account than the email on the form. Use the same email address.",
  signup_account_exists: "An account with this email already exists. Sign in instead.",
  signup_google_in_use: "That Google account already belongs to another account here.",
  signup_unavailable: "Signing up with Google is not available right now. Please try again later.",
  recover_invalid: "That recovery link has expired or was already used. Ask for a new one.",
  recover_unavailable: "This account cannot be recovered right now. Please contact support.",
  recover_google_in_use: "That Google account already belongs to another account here. Use a different one.",
  invite_invalid: "That invitation link has expired, was cancelled or was already used. Ask for a new one.",
  invite_email_mismatch: "You signed in with a different Google account than the one that was invited. Use the invited email address.",
  invite_unavailable: "This invitation cannot be accepted right now. Ask the person who invited you.",
  invite_plan: "This restaurant's plan does not include restaurant admins right now. Ask the owner.",
  invite_account_exists: "An account with this email already exists. Sign in instead.",
  invite_google_in_use: "That Google account already belongs to another account here.",
  ...STAFF_REFUSAL_MESSAGES,
};

// When Google is the way in for owners and admins, an error must not send them to a password that no longer works.
const GOOGLE_ONLY_MESSAGES: Record<string, string> = {
  google_disabled: "Google sign-in is not available right now. Please try again in a few minutes.",
  google_failed: "We could not confirm your Google account. Please try again.",
  google_session: "Sign in again, then link your Google account from your account page.",
  google_not_linked: "This Google account is not linked to a Tohzawasho account. Use the Google account your invitation was sent to, or contact support.",
  google_not_allowed: "Google sign-in is not available for this account. Contact support.",
};

/** Why a Google sign-in came back, or good news after a sign-up. Reads the address, so the page wraps it in <Suspense>. */
export function SignInNotice({ leading = false }: { leading?: boolean }) {
  const params = useSearchParams();
  const errorCode = params.get("error") ?? "";
  const message = (leading ? GOOGLE_ONLY_MESSAGES[errorCode] : undefined) ?? GOOGLE_ERROR_MESSAGES[errorCode] ?? null;
  const notice = params.get("notice") === "signup_pending" ? "Thanks! Your email is confirmed and your request is waiting for approval. We will email you when it is approved." : null;

  return (
    <>
      {message && <AuthMessage tone="error">{message}</AuthMessage>}
      {notice && <AuthMessage tone="success">{notice}</AuthMessage>}
    </>
  );
}

/** The line with "or" between the form's own button and the Google one. */
export function OrLine() {
  return (
    <div className="mb-6 flex items-center gap-3 text-sm text-serve">
      <span className="h-px flex-1 bg-copper-200" />
      or
      <span className="h-px flex-1 bg-copper-200" />
    </div>
  );
}

/** `leading`: Google is the main way in (owners and admins have no password), so the button comes first, without an "or". */
export function GoogleSignIn({ leading = false }: { leading?: boolean }) {
  const { google: available } = useProviders();
  if (!available) return null;

  return (
    <div className={leading ? undefined : "mt-6"}>
      {!leading && <OrLine />}
      {/* A full page navigation: the server redirects on to Google. */}
      <Button asChild variant="outline" className={submitClass}>
        <a href="/api/auth/google/start">
          <GoogleIcon className="mr-1 !size-5" />
          Continue with Google
        </a>
      </Button>
    </div>
  );
}
