import { notifyAnalyticsUpdate, subscribe } from "@/lib/realtime/eventBus";
import { FORBIDDEN_MESSAGE, OWNER_ONLY, requireRole } from "@/lib/auth/roles";

// Revenue figures are for the owner. Anyone else, including a waiter of the same restaurant, is refused, and the
// role is read on every request, never from a cache.
async function resolveBusinessId(): Promise<{ businessId: string } | { status: 401 | 403 }> {
  const access = await requireRole(OWNER_ONLY);
  if (access.ok) return { businessId: access.businessId };
  return { status: access.error === FORBIDDEN_MESSAGE ? 403 : 401 };
}

export async function GET() {
  const resolved = await resolveBusinessId();
  if (!("businessId" in resolved)) {
    return new Response(resolved.status === 403 ? "Forbidden" : "Unauthorized", { status: resolved.status });
  }
  const { businessId } = resolved;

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
  const resolved = await resolveBusinessId();
  if (!("businessId" in resolved)) {
    return new Response(resolved.status === 403 ? "Forbidden" : "Unauthorized", { status: resolved.status });
  }
  const { businessId } = resolved;
  notifyAnalyticsUpdate(businessId);
  return new Response("ok", { status: 200 });
}
