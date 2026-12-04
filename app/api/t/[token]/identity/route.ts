// POST /api/t/[token]/identity: asked before "start" or "join". Hands the browser the token the next request will
// use, in an httpOnly cookie, so a start or join whose answer is lost does not leave a device no phone can claim.
// Creates nothing.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { failed, notFound, prepareIdentity, readJson, tableFor } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const table = await tableFor((await params).token);
  if (!table) return notFound();
  const body = await readJson(request, z.object({}).strict()); // a JSON body: another site's form cannot send one
  if (!body.ok) return body.response;
  try {
    return await prepareIdentity(request, table.tableId);
  } catch (error) {
    return failed(error);
  }
}
