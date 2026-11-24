// POST /api/table-session/members/[guestNumber]/remove: the captain removes a member they admitted
// themselves. (A member the owner or an earlier captain admitted can be removed only by the owner.)
import type { NextRequest } from "next/server";
import { z } from "zod";
import { removeMember } from "@/lib/sessions/service";
import { failed, fromResult, memberOf, notFound, reply, tableCookie } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ guestNumber: string }> }) {
  const guestNumber = z.coerce.number().int().min(1).max(10_000).safeParse((await params).guestNumber);
  if (!guestNumber.success) return notFound();
  try {
    const cookieToken = await tableCookie(request);
    const member = await memberOf(cookieToken);
    if (!member || !cookieToken) return reply({ ok: false, reason: "not_a_member" }, 401);
    return fromResult(
      await removeMember({ sessionId: member.session.id, guestNumber: guestNumber.data, by: { kind: "captain", cookieToken } }),
    );
  } catch (error) {
    return failed(error);
  }
}
