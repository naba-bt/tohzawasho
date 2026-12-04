// app/api/invites/restaurant-admin/route.ts: the owner invites, resends and revokes restaurant admins (plan phase 3).
import { NextRequest } from "next/server";
import { requirePermissionForRoute } from "@/lib/auth/roles";
import { handleInviteRequest, notSameOrigin } from "@/lib/auth/invite-routes";
import { isSameOrigin } from "@/lib/auth/origin";

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return notSameOrigin();
  const access = await requirePermissionForRoute("restaurant-admin:manage");
  return handleInviteRequest(request, access, "restaurant-admin");
}
