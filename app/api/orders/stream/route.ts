// app/api/orders/stream/route.ts
// Server-sent events for live order changes. The business comes from the session, never from
// the request, so a client can only ever receive its own business's orders.
import { cookies } from "next/headers";
import { queryOne } from "@/lib/db";
import { getContextByToken, getUserByToken, SESSION_COOKIE } from "@/lib/auth/session";
import { subscribeToOrderChanges } from "@/lib/realtime/orderChanges";
import { onRealtimeResync } from "@/lib/realtime/resync";
import { coalesce, subscribeToSessionChanges } from "@/lib/realtime/sessionChanges";
import { subscribeToStationEvents } from "@/lib/realtime/stationEvents";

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
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const user = token ? await getContextByToken(token) : null;
  if (!token || !user) return new Response("Unauthorized", { status: 401 });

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
      // A table started, was answered, closed or asked something: "ask again" and nothing else, so the
      // owner's screens refetch their cards. Names and lists never travel here.
      const sessionsChanged = coalesce(() => write("event: sessions\ndata: {}\n\n"));
      const unsubscribeSessions = subscribeToSessionChanges(
        { businessId, kinds: ["table_sessions", "table_access_requests", "waiter_calls"] },
        () => sessionsChanged.call(),
      );
      // A station announcement: ids only, and only for the station the account works. The kitchen hears the
      // kitchen, the bar the bar, the owner both and the restaurant-wide ones (a table's request); a waiter none.
      const station = user.role === "kitchen" || user.role === "bar" ? user.role : user.role === "restaurant-owner" ? null : undefined;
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
      // tick: logging out, suspending or rejecting the account, or a password change ends it.
      const keepAlive = setInterval(async () => {
        let stillValid = false;
        try {
          stillValid = (await getUserByToken(token)) !== null;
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
