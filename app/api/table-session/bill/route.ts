// POST /api/table-session/bill: ask the owner for the bill, or take the request back (plan 14.5).
// Body: { "withdraw": true } takes it back; { } asks. Allowed while ordering is paused.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { setBillRequest } from "@/lib/sessions/bill";
import { failed, fromResult, readJson, tableCookie } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

const billSchema = z.object({ withdraw: z.boolean().optional() }).strict();

export async function POST(request: NextRequest) {
  const body = await readJson(request, billSchema);
  if (!body.ok) return body.response;
  try {
    return fromResult(await setBillRequest({ cookieToken: tableCookie(request), request: body.data.withdraw !== true }));
  } catch (error) {
    return failed(error);
  }
}
