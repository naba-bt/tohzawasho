// app/api/auth/google/link/route.ts
import { linkGoogleAccount } from "@/lib/auth/google/handlers";
import type { NextRequest } from "next/server";

export const POST = (request: NextRequest) => linkGoogleAccount(request);
