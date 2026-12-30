"use client";

// "Sign up with Google" under the first step of the signup form, for owners who do not want to set a password. It shows
// only when the server says new restaurants may sign up with Google (GET /api/auth/providers).
import Link from "next/link";
import { Button } from "@/components/ui/shadcn-button";
import { submitClass } from "@/components/auth/auth-styles";
import { GoogleIcon } from "@/components/auth/GoogleIcon";
import { OrLine } from "@/components/auth/GoogleSignIn";
import { useProviders } from "@/components/auth/useProviders";

export function GoogleSignupLink() {
  const { googleSignup: available } = useProviders();
  if (!available) return null;

  return (
    <div className="mt-6">
      <OrLine />
      <Button asChild variant="outline" className={submitClass}>
        <Link href="/signup/google">
          <GoogleIcon className="mr-1 !size-5" />
          Sign up with Google
        </Link>
      </Button>
    </div>
  );
}
