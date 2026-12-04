// app/api/auth/google/reauth/route.ts: "confirm with Google" before a sensitive change, for an account that signs in with Google.
import { NextRequest } from "next/server";
import { startGoogleReauth } from "@/lib/auth/google/handlers";

export const POST = (request: NextRequest) => startGoogleReauth(request);
