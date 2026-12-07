// PATCH and DELETE /api/table-session/basket/[id]: change or remove one list row. A member may change
// only their own rows; the captain any. Nothing changes while the first order waits for the owner.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { removeBasketRow, updateBasketRow } from "@/lib/sessions/basket";
import { failed, fromResult, notFound, readJson, tableCookie, uuid } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

// `delta` is a step ("one more" is 1, "one less" is -1); `quantity` is an absolute total, kept for a page from before steps.
const updateSchema = z
  .object({
    quantity: z.number().optional(),
    delta: z.number().int().optional(),
    note: z.string().max(1000).nullable().optional(),
    // mark the row to take away (true) or to eat here (false)
    toGo: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.quantity !== undefined || v.delta !== undefined || v.note !== undefined || v.toGo !== undefined)
  .refine((v) => v.quantity === undefined || v.delta === undefined);

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const rowId = uuid.safeParse((await params).id);
  if (!rowId.success) return notFound();
  const body = await readJson(request, updateSchema);
  if (!body.ok) return body.response;
  try {
    return fromResult(await updateBasketRow({ cookieToken: await tableCookie(request), rowId: rowId.data, ...body.data }));
  } catch (error) {
    return failed(error);
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const rowId = uuid.safeParse((await params).id);
  if (!rowId.success) return notFound();
  try {
    return fromResult(await removeBasketRow({ cookieToken: await tableCookie(request), rowId: rowId.data }));
  } catch (error) {
    return failed(error);
  }
}
