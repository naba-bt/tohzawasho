// POST /api/table-session/rounds/[id]/undo: the sender, or the captain, takes back a whole send. A
// large order still waiting for the owner is withdrawn; a placed one only within the undo window and
// before any line is started.
import type { NextRequest } from "next/server";
import { undoRound } from "@/lib/sessions/rounds";
import { failed, fromResult, notFound, tableCookie, uuid } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const submissionId = uuid.safeParse((await params).id);
  if (!submissionId.success) return notFound();
  try {
    return fromResult(await undoRound({ cookieToken: await tableCookie(request), submissionId: submissionId.data }));
  } catch (error) {
    return failed(error);
  }
}
