// POST /api/table-session/lines/[id]/cancel: cancel one line while it is still Sent. Allowed for the
// device that added the line and for the captain, even while ordering is paused.
import type { NextRequest } from "next/server";
import { cancelMyLine } from "@/lib/sessions/rounds";
import { failed, fromResult, notFound, tableCookie, uuid } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const lineId = uuid.safeParse((await params).id);
  if (!lineId.success) return notFound();
  try {
    return fromResult(await cancelMyLine({ cookieToken: await tableCookie(request), lineId: lineId.data }));
  } catch (error) {
    return failed(error);
  }
}
