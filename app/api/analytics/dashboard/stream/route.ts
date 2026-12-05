// app/api/analytics/dashboard/stream/route.ts
// The dashboard's "something changed, fetch again" pings. Only a person who may see the analytics can listen or
// trigger one: the ping carries no figures, but a kitchen or bar login has no business knowing when revenue moves.
import { requirePermissionForRoute } from "@/lib/auth/roles";
import { notifyAnalyticsUpdate, subscribe } from "@/lib/realtime/eventBus";

export async function GET() {
  const access = await requirePermissionForRoute("analytics:view");
  if (!access.ok) return access.response;
  const { businessId } = access;

  const stream = new ReadableStream({
    start(controller) {
      const unsubscribe = subscribe(businessId, controller);

      return () => {
        unsubscribe();
      };
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      Connection: "keep-alive",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}

// Optional: endpoint to manually trigger (useful for future webhooks/testing)
export async function POST() {
  const access = await requirePermissionForRoute("analytics:view");
  if (!access.ok) return access.response;
  notifyAnalyticsUpdate(access.businessId);
  return new Response("ok", { status: 200 });
}
