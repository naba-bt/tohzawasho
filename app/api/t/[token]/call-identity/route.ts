// POST /api/t/[token]/call-identity: asked before "Call a waiter". Hands the browser the key its call will use, in an
// httpOnly cookie of its own (lib/sessions/waiter-call-http.ts), so a call whose answer is lost still belongs to this
// phone. Creates nothing.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { failed, readJson, tableOrReply } from "@/lib/sessions/http";
import { prepareCallIdentity } from "@/lib/sessions/waiter-call-http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const found = await tableOrReply((await params).token);
  if ("response" in found) return found.response;
  const { table } = found;
  const body = await readJson(request, z.object({}).strict()); // a JSON body: another site's form cannot send one
  if (!body.ok) return body.response;
  try {
    return prepareCallIdentity(request, table.tableId);
  } catch (error) {
    return failed(error);
  }
}
