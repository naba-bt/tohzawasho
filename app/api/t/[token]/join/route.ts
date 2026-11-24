// POST /api/t/[token]/join: ask to join a table that already has a session (a name is required). The
// captain taps Allow; the owner can answer after 60 seconds.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requestJoin } from "@/lib/sessions/service";
import { failed, fromResult, nickname, notFound, readJson, tableCookie, tableFor } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const table = await tableFor((await params).token);
  if (!table) return notFound();
  const body = await readJson(request, z.object({ nickname }).strict());
  if (!body.ok) return body.response;
  try {
    return fromResult(await requestJoin({ ...table, nickname: body.data.nickname, cookieToken: await tableCookie(request, table.tableId) }), request.headers.has("X-Table-Id") ? table.tableId : undefined);
  } catch (error) {
    return failed(error);
  }
}
