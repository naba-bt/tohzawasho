// app/api/auth/google/status/route.ts
import { googleAccountStatus } from "@/lib/auth/google/handlers";

export const GET = () => googleAccountStatus();
