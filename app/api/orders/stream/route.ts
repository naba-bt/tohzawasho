// app/api/orders/stream/route.ts
// Server-sent events for live order changes. The business comes from the session, never from
// the request, so a client can only ever receive its own business's orders.
import { queryOne } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { subscribeToOrderChanges } from "@/lib/realtime/orderChanges";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function resolveBusinessId(userId: string): Promise<string | null> {
  const owned = await queryOne<{ id: string }>(
    "SELECT id FROM business_information WHERE user_id = $1",
    [userId],
  );
  if (owned) return owned.id;

  const profile = await queryOne<{ employer_business_id: string | null }>(
    "SELECT employer_business_id FROM user_profiles WHERE id = $1",
    [userId],
  );
  return profile?.employer_business_id ?? null;
}

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return new Response("Unauthorized", { status: 401 });

  const businessId = await resolveBusinessId(user.id);
  if (!businessId) return new Response("Unauthorized", { status: 401 });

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

      const unsubscribe = subscribeToOrderChanges(businessId, ({ op, order }) => {
        write(`event: ${op.toLowerCase()}\ndata: ${JSON.stringify(order)}\n\n`);
      });
      const keepAlive = setInterval(() => write(":keepalive\n\n"), 15000);

      cleanup = () => {
        clearInterval(keepAlive);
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
