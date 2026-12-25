// app/api/orders/stream/route.ts
// Server-sent events for live order changes. The business comes from the session, never from
// the request, so a client can only ever receive its own business's orders.
import { cookies } from "next/headers";
import { holdsPermission, requirePermission } from "@/lib/auth/roles";
import { isRole } from "@/lib/auth/permissions";
import { getUserByToken, SESSION_COOKIE } from "@/lib/auth/session";
import { isEnforced } from "@/lib/plans/enforced";
import { planRefusal } from "@/lib/plans/features";
import { readPlanAccess } from "@/lib/plans/subscription";
import { subscribeToOrderChanges } from "@/lib/realtime/orderChanges";
import { onRealtimeResync } from "@/lib/realtime/resync";
import { coalesce, subscribeToSessionChanges } from "@/lib/realtime/sessionChanges";
import { subscribeToStationEvents } from "@/lib/realtime/stationEvents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  // Someone who answers tables' calls but does not see orders (a Basic restaurant's owner, docs/plans/subscription-plans.md
  // 9.3) hears only that a call changed: never an order, a request or a station.
  const seesOrders = await holdsPermission("order:view");
  const access = seesOrders ? await requirePermission("order:view") : await requirePermission("waiter-call:answer");
  if (!token || !access.ok) return new Response("Unauthorized", { status: 401 });
  const { businessId, role } = access;

  // Does the restaurant's plan still give exactly what this stream was opened with? Everyone in a restaurant sees orders, so
  // only the plan can change that. If it did, in either direction, the stream ends and the screen opens the right one.
  const planIsTheSame = async (): Promise<boolean> => {
    if (!isEnforced() || !isRole(role)) return true;
    const plan = await readPlanAccess(businessId);
    const seesOrdersNow = planRefusal(plan, role, "order:view") === null;
    return seesOrdersNow === seesOrders && (seesOrdersNow || planRefusal(plan, role, "waiter-call:answer") === null);
  };

  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      const write = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const unsubscribe = seesOrders
        ? subscribeToOrderChanges(businessId, ({ op, order }) => {
            write(`event: ${op.toLowerCase()}\ndata: ${JSON.stringify(order)}\n\n`);
          })
        : () => {};
      // A table started, was answered, closed or asked something: "ask again" and nothing else, so the
      // owner's screens refetch their cards. Names and lists never travel here.
      const sessionsChanged = coalesce(() => write("event: sessions\ndata: {}\n\n"));
      const unsubscribeSessions = subscribeToSessionChanges(
        { businessId, kinds: seesOrders ? ["table_sessions", "table_access_requests", "waiter_calls"] : ["waiter_calls"] },
        () => sessionsChanged.call(),
      );
      // A station announcement: ids only, and only for the station the account works. The kitchen hears the
      // kitchen, the bar the bar, the owner and a restaurant admin both and the restaurant-wide ones (a table's request); a waiter none.
      const station =
        !seesOrders ? undefined : role === "kitchen" || role === "bar" ? role : role === "restaurant-owner" || role === "restaurant-admin" ? null : undefined;
      const unsubscribeStation =
        station === undefined
          ? () => {}
          : subscribeToStationEvents({ businessId, station }, (event) => {
              write(`event: station\ndata: ${JSON.stringify({ id: event.id, kind: event.kind, station: event.station, batch_id: event.batchId })}\n\n`);
            });
      // The server's database listener came back after a drop: changes may have been missed, so the screen reads
      // everything again (useOrderRealtime's onResync).
      const unsubscribeResync = onRealtimeResync(() => write("event: resync\ndata: {}\n\n"));
      // The stream outlives the request that authorised it, so check the session again on every
      // tick: logging out, suspending or rejecting the account, a password change or a change of plan ends it.
      const keepAlive = setInterval(async () => {
        let stillValid = false;
        try {
          stillValid = (await getUserByToken(token)) !== null && (await planIsTheSame());
        } catch {
          // A database error is not a logout: keep the stream and try again next tick.
          stillValid = true;
        }
        if (!stillValid) {
          cleanup();
          return;
        }
        write(":keepalive\n\n");
      }, 15000);

      cleanup = () => {
        clearInterval(keepAlive);
        sessionsChanged.cancel();
        unsubscribeSessions();
        unsubscribeStation();
        unsubscribeResync();
        unsubscribe();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      request.signal.addEventListener("abort", cleanup);
      write("event: connected\ndata: {}\n\n");
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      Connection: "keep-alive",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
