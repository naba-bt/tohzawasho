// app/api/invites/platform-admin/route.ts: the super admin invites, resends and revokes platform admins (plan phase 3).
import { NextRequest } from "next/server";
import { requirePermissionForRoute } from "@/lib/auth/roles";
import { handleInviteRequest, notSameOrigin } from "@/lib/auth/invite-routes";
import { isSameOrigin } from "@/lib/auth/origin";

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return notSameOrigin();
  const access = await requirePermissionForRoute("platform-admin:manage");
  return handleInviteRequest(request, access, "platform-admin");
}
