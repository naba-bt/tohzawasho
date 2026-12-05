// /api/t/[token]/call: "Call a waiter" from a guest's phone (lib/sessions/waiter-call.ts decides everything).
//   GET     this phone's call, if any (open, someone on the way, or just ended)
//   POST    call (or join the table's open call); { clientRequestId }: a retry of the same request gets the same answer
//   DELETE  take this phone off the call; { clientRequestId }
// The phone is known by its call keys (waiter-call-http.ts): a phone with none must ask /call-identity first. Never
// cached, never a name in the answer.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { failed, readJson, reply, tableOrReply } from "@/lib/sessions/http";
import { cancelCall, placeCall, readGuestCall, type CallRefusal } from "@/lib/sessions/waiter-call";
import { callKeyHashes } from "@/lib/sessions/waiter-call-http";

export const dynamic = "force-dynamic";

const requestBody = z.object({ clientRequestId: z.string().min(8).max(64) }).strict();

const STATUS: Record<CallRefusal, number> = { switched_off: 403, cooldown: 429, limit: 429, not_found: 404 };

type Params = { params: Promise<{ token: string }> };

export async function GET(request: NextRequest, { params }: Params) {
  const found = await tableOrReply((await params).token);
  if ("response" in found) return found.response;
  const { table } = found;
  try {
    return reply({ ok: true, call: await readGuestCall({ tableId: table.tableId, keys: callKeyHashes(request, table.tableId) }) });
  } catch (error) {
    return failed(error);
  }
}

async function act(request: NextRequest, { params }: Params, run: typeof placeCall) {
  const found = await tableOrReply((await params).token);
  if ("response" in found) return found.response;
  const { table } = found;
  const body = await readJson(request, requestBody);
  if (!body.ok) return body.response;
  const keys = callKeyHashes(request, table.tableId);
  if (keys.length === 0) return reply({ ok: false, reason: "no_identity" }, 409);
  try {
    const result = await run({ tableId: table.tableId, keys, clientRequestId: body.data.clientRequestId });
    return result.ok ? reply(result) : reply(result, STATUS[result.reason]);
  } catch (error) {
    return failed(error);
  }
}

export const POST = (request: NextRequest, context: Params) => act(request, context, placeCall);
export const DELETE = (request: NextRequest, context: Params) => act(request, context, cancelCall);
