// POST /api/t/[token]/draft: the first Add at a table with no live session (or, with `newGroup`, beside a group that has
// finished eating). Starts the draft (a name is
// required) and hands the browser its table cookie; it is the captain. Scanning alone never calls it.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { startDraft } from "@/lib/sessions/service";
import { failed, issuedTokens, nameNoticeOf, nickname, readJson, seatedReply, tableCookie, tableOrReply } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const found = await tableOrReply((await params).token);
  if ("response" in found) return found.response;
  const { table } = found;
  // `newGroup`: the phone answered Yes to "New at Table 1?" (plan next-party 3.2); the server decides again
  const body = await readJson(request, z.object({ nickname, newGroup: z.boolean().optional() }).strict());
  if (!body.ok) return body.response;
  try {
    const result = await startDraft({
      ...table,
      nickname: body.data.nickname,
      newGroup: body.data.newGroup,
      nameNotice: nameNoticeOf(request),
      cookieToken: await tableCookie(request, table.tableId),
      issuedTokens: issuedTokens(request, table.tableId),
    });
    return seatedReply(request, table.tableId, result);
  } catch (error) {
    return failed(error);
  }
}
