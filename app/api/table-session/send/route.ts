// POST /api/table-session/send: place the reviewed list. The first send of a table (the captain's, and
// the owner decides) and later rounds (the table is open) are different rules, so the session's own
// status picks the service; both re-check it under their locks, so a status that changed in between
// is answered, never mis-applied. `clientRequestId` makes a retry after a lost answer safe.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { sendFirstOrder } from "@/lib/sessions/first-order";
import { readSendStatus, sendRound } from "@/lib/sessions/rounds";
import { readMemberView } from "@/lib/sessions/service";
import { failed, fromResult, readJson, tableCookie, uuid } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

const sendSchema = z
  .object({
    // `unitPrice` and `rates`: what the guest was shown. A page from before this leaves them out.
    rows: z.array(z.object({ id: uuid, version: z.number().int(), unitPrice: z.number().finite().min(0).optional() }).strict()).max(100),
    clientRequestId: z.string().min(1).max(100),
    rates: z.object({ gst: z.number().finite().min(0).max(100), service: z.number().finite().min(0).max(100) }).strict().optional(),
  })
  .strict();

// GET /api/table-session/send?clientRequestId=...: what became of a send whose answer never arrived. Read-only.
export async function GET(request: NextRequest) {
  try {
    const clientRequestId = request.nextUrl.searchParams.get("clientRequestId") ?? "";
    return fromResult(await readSendStatus({ cookieToken: await tableCookie(request), clientRequestId }));
  } catch (error) {
    return failed(error);
  }
}

export async function POST(request: NextRequest) {
  const body = await readJson(request, sendSchema);
  if (!body.ok) return body.response;
  try {
    const cookieToken = await tableCookie(request);
    const view = await readMemberView(cookieToken);
    const send = view.state === "member" && view.status === "open" ? sendRound : sendFirstOrder;
    return fromResult(await send({ cookieToken, ...body.data }));
  } catch (error) {
    return failed(error);
  }
}
