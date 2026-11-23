// POST /api/table-session/join-requests/[id]/respond: the captain allows or declines a join. (Giving the
// table to another phone is the owner's, by a server action.)
import type { NextRequest } from "next/server";
import { z } from "zod";
import { decideJoinRequest } from "@/lib/sessions/service";
import { failed, fromResult, notFound, readJson, reply, tableCookie, uuid } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const requestId = uuid.safeParse((await params).id);
  if (!requestId.success) return notFound();
  const body = await readJson(request, z.object({ decision: z.enum(["allow", "decline"]) }).strict());
  if (!body.ok) return body.response;
  try {
    const cookieToken = await tableCookie(request);
    if (!cookieToken) return reply({ ok: false, reason: "not_a_member" }, 401);
    return fromResult(
      await decideJoinRequest({ requestId: requestId.data, decision: body.data.decision, by: { kind: "captain", cookieToken } }),
    );
  } catch (error) {
    return failed(error);
  }
}
