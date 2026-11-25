// GET /api/staff/order-page: the tables with their orders, what the Orders page refreshes (audit F14/#128).
import { getOrderPageBootstrap } from "@/lib/actions/order/actions";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await getOrderPageBootstrap(), { headers: { "Cache-Control": "no-store" } });
}
