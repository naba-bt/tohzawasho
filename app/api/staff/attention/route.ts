// GET /api/staff/attention: what is waiting for the signed-in staff member (lib/staff/attention.ts). Read by the staff
// app's alert centre on every live signal and every 15 seconds. Ids, kinds, table numbers and times only; the business
// and the role always come from the session.
import { currentPlan } from "@/lib/auth/current-plan";
import { holdsPermission, requirePermission } from "@/lib/auth/roles";
import { readAttention, type AttentionRole } from "@/lib/staff/attention";

export const dynamic = "force-dynamic";

// With every answer, also a refusal: a screen that was open when the plan changed learns it here and loads its page again, which
// sends the person where the new plan has their home (docs/plans/subscription-plans.md, 9.10). Null when it could not be read.
const planNow = () => currentPlan().catch(() => null);

const noStore = { "Cache-Control": "no-store" };

export async function GET() {
  // Someone who answers tables' calls but does not see orders (a Basic restaurant's owner, docs/plans/subscription-plans.md
  // 9.3) gets the calls and nothing else.
  const seesOrders = await holdsPermission("order:view");
  const access = seesOrders ? await requirePermission("order:view") : await requirePermission("waiter-call:answer");
  if (!access.ok) return Response.json({ success: false, error: access.error, plan: await planNow() }, { status: 403, headers: noStore });
  try {
    // Requests that only someone who may answer them can act on: the owner and a restaurant admin, and a waiter the
    // owner has allowed (session:answer). Kitchen and bar never get any.
    const answersRequests = seesOrders && (await requirePermission("session:answer")).ok;
    const items = await readAttention({ businessId: access.businessId, userId: access.userId, role: access.role as AttentionRole, answersRequests, seesOrders });
    return Response.json({ success: true, items, plan: await planNow() }, { headers: noStore });
  } catch (error) {
    console.error("Error reading what is waiting:", error);
    return Response.json({ success: false, error: "Failed to read what is waiting" }, { status: 500, headers: noStore });
  }
}
