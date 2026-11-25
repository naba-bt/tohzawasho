// GET /api/staff/session-board: the owner's requests and live tables, what the Requests tab refreshes (audit F14/#128).
import { getSessionBoard } from "@/lib/actions/session/actions";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await getSessionBoard(), { headers: { "Cache-Control": "no-store" } });
}
