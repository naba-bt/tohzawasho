"use client";

// "Continue with Google" for the login page. It shows only when the server says Google sign-in is switched on
// (GET /api/auth/providers), and it explains why a sign-in came back (?error=…). Google is only for accounts that
// already exist and have linked Google from their account page; there is no sign-up through it here.
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/shadcn-button";
import { useProviders } from "@/components/auth/useProviders";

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
  invite_account_exists: "An account with this email already exists. Sign in instead.",
  invite_google_in_use: "That Google account already belongs to another account here.",
};

// When Google is the way in for owners and admins, an error must not send them to a password that no longer works.
const GOOGLE_ONLY_MESSAGES: Record<string, string> = {
  google_disabled: "Google sign-in is not available right now. Please try again in a few minutes.",
  google_failed: "We could not confirm your Google account. Please try again.",
  google_session: "Sign in again, then link your Google account from your account page.",
  google_not_linked: "This Google account is not linked to a Tohzawasho account. Use the Google account your invitation was sent to, or contact support.",
  google_not_allowed: "Google sign-in is not available for this account. Contact support.",
};

/** `leading`: Google is the main way in (owners and admins have no password), so the button comes first, without an "or". */
export function GoogleSignIn({ leading = false }: { leading?: boolean }) {
  const { google: available } = useProviders();
  // Reads the address, so the login page wraps this in <Suspense>.
  const params = useSearchParams();
  const errorCode = params.get("error") ?? "";
  const message = (leading ? GOOGLE_ONLY_MESSAGES[errorCode] : undefined) ?? GOOGLE_ERROR_MESSAGES[errorCode] ?? null;
  const notice = params.get("notice") === "signup_pending" ? "Thanks! Your email is confirmed and your request is waiting for approval. We will email you when it is approved." : null;

  return (
    <>
      {message && (
        <div role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-600">
          {message}
        </div>
      )}
      {notice && (
        <div role="status" className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-700">
          {notice}
        </div>
      )}
      {available && (
        <div className={leading ? "mb-2" : "mt-6"}>
          {!leading && (
            <div className="mb-4 flex items-center gap-3 text-xs text-gray-500">
              <span className="h-px flex-1 bg-gray-200" />
              or
              <span className="h-px flex-1 bg-gray-200" />
            </div>
          )}
          {/* A full page navigation: the server redirects on to Google. */}
          <Button asChild variant="outline" className="w-full">
            <a href="/api/auth/google/start">
              <svg aria-hidden="true" viewBox="0 0 48 48" className="mr-2 h-4 w-4">
                <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.5 17.7 9.5 24 9.5z" />
                <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z" />
                <path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z" />
                <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.9 2.3-8.5 2.3-6.3 0-11.6-4-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
              </svg>
              Continue with Google
            </a>
          </Button>
        </div>
      )}
    </>
  );
}
