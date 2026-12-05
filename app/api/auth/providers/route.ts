// app/api/auth/providers/route.ts
// Which sign-in methods the login page may offer. A yes/no for each; nothing about the settings behind it.
import { isGoogleConfigured } from "@/lib/auth/google/config";
import { mayUsePassword, passwordForNonStaff } from "@/lib/auth/password-policy";
import { googleSignupAvailable } from "@/lib/auth/signup-drafts";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export const GET = () => NextResponse.json({ google: isGoogleConfigured(), googleSignup: googleSignupAvailable(), passwordSignup: mayUsePassword("restaurant-owner"), passwordForOthers: passwordForNonStaff() });
