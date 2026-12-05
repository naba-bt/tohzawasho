// app/api/auth/google/start/route.ts
import { startGoogleSignIn } from "@/lib/auth/google/handlers";
import type { NextRequest } from "next/server";

export const GET = (request: NextRequest) => startGoogleSignIn(request);
