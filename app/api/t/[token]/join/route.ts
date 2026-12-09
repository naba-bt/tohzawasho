// POST /api/t/[token]/join: ask to join a table that already has a session (a name is required). The
// captain taps Allow; the owner can answer after 60 seconds (at once for "I'm new here" on a draft left behind).
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requestJoin } from "@/lib/sessions/service";
import { failed, issuedTokens, nameNoticeOf, nickname, readJson, seatedReply, tableCookie, tableOrReply } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const found = await tableOrReply((await params).token);
  if ("response" in found) return found.response;
  const { table } = found;
  // `newHere`: the phone said "I'm new here" on a draft that looked left behind; the server decides whether that holds
  const body = await readJson(request, z.object({ nickname, newHere: z.boolean().optional() }).strict());
  if (!body.ok) return body.response;
  try {
    const result = await requestJoin({
      ...table,
      nickname: body.data.nickname,
      newHere: body.data.newHere,
      nameNotice: nameNoticeOf(request),
      cookieToken: await tableCookie(request, table.tableId),
      issuedTokens: issuedTokens(request, table.tableId),
    });
    return seatedReply(request, table.tableId, result);
  } catch (error) {
    return failed(error);
  }
}
