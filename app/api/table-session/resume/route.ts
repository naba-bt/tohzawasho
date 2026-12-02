// POST /api/table-session/resume: the browser of a party whose table went idle asks the owner to
// continue the same tab. The name is asked here, at request time, and held on the request.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requestResume } from "@/lib/sessions/resume";
import { failed, fromResult, nameNoticeOf, nickname, readJson, tableCookie } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const body = await readJson(request, z.object({ nickname, tableId: z.string().uuid() }).strict());
  if (!body.ok) return body.response;
  try {
    return fromResult(
      await requestResume({
        cookieToken: await tableCookie(request),
        nickname: body.data.nickname,
        nameNotice: nameNoticeOf(request),
        tableId: body.data.tableId,
      }),
    );
  } catch (error) {
    return failed(error);
  }
}
