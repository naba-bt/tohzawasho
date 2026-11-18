// Who may hold the customer stream open (plan 14.6): an admitted, not blocked member of a live session
// that has not run out. A light read with no locks and no writes, so a stream can ask again every few
// seconds without touching the tables the customers are changing.

import { pool } from "@/lib/db";
import { deviceByToken } from "@/lib/sessions/service";

export type StreamTarget = { sessionId: string; deviceId: string; businessId: string; tableId: string };

export async function streamTarget(cookieToken: string | undefined): Promise<StreamTarget | null> {
  const device = await deviceByToken(pool, cookieToken);
  if (!device || !device.session_id || device.blocked) return null;
  if (device.role !== "captain" && device.role !== "member") return null;
  const { rows } = await pool.query<{ id: string; business_id: string; table_id: string }>(
    `SELECT s.id, s.business_id, s.table_id
       FROM public.table_sessions s
      WHERE s.id = $1 AND s.status <> 'closed' AND NOT public.table_session_expired(s)`,
    [device.session_id],
  );
  const session = rows[0];
  return session ? { sessionId: session.id, deviceId: device.id, businessId: session.business_id, tableId: session.table_id } : null;
}

// How many streams one browser may hold open. Each runs a membership check every 15 seconds, so an
// unlimited number would let one cookie multiply that load. Two or three tabs are normal; when a browser
// opens one more, the OLDEST is closed (it reconnects if its tab is still there), so a lost connection
// the server has not noticed yet never locks the person out.
export const MAX_STREAMS_PER_DEVICE = 4;

type Open = { close: () => void };
const g = globalThis as unknown as { openCustomerStreams?: Map<string, Open[]> };
const open = (g.openCustomerStreams ??= new Map<string, Open[]>());

// Registers a stream and returns how to forget it. Counts are per server process, like the LISTEN fan-out.
export function holdStream(deviceId: string, stream: Open): () => void {
  const list = open.get(deviceId) ?? [];
  list.push(stream);
  open.set(deviceId, list);
  while (list.length > MAX_STREAMS_PER_DEVICE) list.shift()?.close();
  return () => {
    const now = open.get(deviceId);
    if (!now) return;
    const rest = now.filter((s) => s !== stream);
    if (rest.length) open.set(deviceId, rest);
    else open.delete(deviceId);
  };
}

export const openStreamCount = (deviceId: string) => open.get(deviceId)?.length ?? 0;
