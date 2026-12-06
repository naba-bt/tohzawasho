// POST /api/table-session/basket: add a dish to the shared list. Two portions of the same dish are two
// rows on purpose, so this always adds.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { addToBasket } from "@/lib/sessions/basket";
import { failed, fromResult, readJson, tableCookie, uuid } from "@/lib/sessions/http";

export const dynamic = "force-dynamic";

const addSchema = z
  .object({ menuItemId: uuid, sizeId: uuid, quantity: z.number(), note: z.string().max(1000).nullish(), requestKey: z.string().min(8).max(64).optional(), toGo: z.boolean().optional() })
  .strict();

export async function POST(request: NextRequest) {
  const body = await readJson(request, addSchema);
  if (!body.ok) return body.response;
  try {
    return fromResult(await addToBasket({ cookieToken: await tableCookie(request), ...body.data }));
  } catch (error) {
    return failed(error);
  }
}
