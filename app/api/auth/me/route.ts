// app/api/auth/me/route.ts
// Current user + profile for the client AuthProvider.
import { getEffectivePermissions } from "@/lib/auth/roles";
import { getSessionContext } from "@/lib/auth/session";
import { NextResponse } from "next/server";

export async function GET() {
  const ctx = await getSessionContext();
  // What they may do now, for screens: the defaults plus any granted permissions. A failure here must not sign anyone out.
  const effective = ctx ? await getEffectivePermissions().catch(() => null) : null;
  const response = NextResponse.json(
    ctx
      ? {
          user: { id: ctx.id, email: ctx.email },
          profile: {
            id: ctx.id,
            business_name: ctx.business_name,
            phone_number: ctx.phone_number ?? undefined,
            role: ctx.role,
            status: ctx.status,
            first_login: ctx.first_login,
            employer_business_id: ctx.employer_business_id ?? undefined,
            permissions: effective?.permissions,
          },
        }
      : { user: null, profile: null }
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}
