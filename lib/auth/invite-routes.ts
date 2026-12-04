// lib/auth/invite-routes.ts
// What the two invitation routes share. Each route file asks for ITS permission first (restaurant-admin:manage or
// platform-admin:manage) and hands the answer here; the role being invited comes from the route, never from the body.
//   POST { action: "create", email }   invite an e-mail address
//   POST { action: "resend", id }      a fresh link (the old one stops working)
//   POST { action: "revoke", id }      cancel an open invitation
// Same-origin only (lib/auth/origin.ts). Who may do what to which invitation is decided in lib/auth/invites.ts.
import { NextRequest, NextResponse } from "next/server";
import { createInvite, resendInvite, revokeInvite, type InvitableRole } from "@/lib/auth/invites";
import { deliverInvites } from "@/lib/auth/invite-delivery";
import type { Actor } from "@/lib/auth/accounts";

export type RouteAccess = { ok: true; userId: string; businessId: string; role: string } | { ok: false; response: NextResponse };

export const notSameOrigin = () => NextResponse.json({ success: false, error: "Request not allowed" }, { status: 403 });

export async function handleInviteRequest(request: NextRequest, access: RouteAccess, role: InvitableRole): Promise<NextResponse> {
  if (!access.ok) return access.response;
  const actor: Actor = { userId: access.userId, role: access.role, businessId: access.businessId };

  const body = (await request.json().catch(() => null)) as { action?: unknown; email?: unknown; id?: unknown } | null;
  if (!body || typeof body !== "object") return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 });
  const id = typeof body.id === "string" ? body.id : "";

  let outcome;
  if (body.action === "create") outcome = await createInvite(actor, { email: body.email, role });
  else if (body.action === "resend" && id) outcome = await resendInvite(actor, id);
  else if (body.action === "revoke" && id) outcome = await revokeInvite(actor, id);
  else return NextResponse.json({ success: false, error: "Invalid request" }, { status: 400 });

  if (!outcome.ok) return NextResponse.json({ success: false, error: outcome.error }, { status: 400 });
  if (body.action !== "revoke") await deliverInvites(3).catch((error) => console.error("[invites] send failed:", (error as Error).message));
  return NextResponse.json({ success: true });
}
