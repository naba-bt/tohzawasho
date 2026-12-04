// GET /api/table-session/stream: server-sent events for ONE table session (plan 14.6). It carries no
// data at all: "changed" means "ask GET /api/table-session again", and that answer is checked against
// the cookie. So a signal can never show anyone another table's list, lines or names. Delivery is at
// least once and bursts are merged; the screen also refetches on reconnect and every 30 seconds.
//
// The stream outlives the request that admitted it, so membership is checked again every tick: a
// removed member, a closed or expired session, or a resume into a new session ends it with "ended" and
// the screen asks the server what is true now.
import type { NextRequest } from "next/server";
import { onRealtimeResync } from "@/lib/realtime/resync";
import { coalesce, subscribeToSessionChanges } from "@/lib/realtime/sessionChanges";
import { holdStream, streamTarget } from "@/lib/sessions/stream";
import { tableCookie } from "@/lib/sessions/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TICK_MS = 15_000;

export async function GET(request: NextRequest) {
  const cookieToken = await tableCookie(request);
  const target = await streamTarget(cookieToken);
  if (!target) return new Response("Unauthorized", { status: 401, headers: { "Cache-Control": "no-store" } });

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

      const changed = coalesce(() => write("event: changed\ndata: {}\n\n"));
      const unsubscribe = subscribeToSessionChanges({ businessId: target.businessId, tableId: target.tableId }, () => changed.call());
      // The server's database listener came back after a drop: a change may have been missed, so ask again.
      const unsubscribeResync = onRealtimeResync(() => changed.call());

      const tick = setInterval(async () => {
        let current: Awaited<ReturnType<typeof streamTarget>> = target;
        try {
          current = await streamTarget(cookieToken);
        } catch {
          // A database error is not a removal: keep the stream and look again next tick.
        }
        if (!current || current.sessionId !== target.sessionId) {
          write("event: ended\ndata: {}\n\n");
          cleanup();
          return;
        }
        write(":keepalive\n\n");
      }, TICK_MS);

      const release = holdStream(target.deviceId, {
        close: () => {
          write("event: ended\ndata: {}\n\n");
          cleanup();
        },
      });

      cleanup = () => {
        release();
        clearInterval(tick);
        changed.cancel();
        unsubscribe();
        unsubscribeResync();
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
