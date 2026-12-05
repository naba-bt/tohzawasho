// app/api/auth/google/callback/route.ts
import { handleGoogleCallback } from "@/lib/auth/google/handlers";
import type { NextRequest } from "next/server";

export const GET = (request: NextRequest) => handleGoogleCallback(request);
