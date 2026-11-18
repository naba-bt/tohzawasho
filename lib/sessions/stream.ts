// Who may hold the customer stream open (plan 14.6): an admitted, not blocked member of a live session
// that has not run out. A light read with no locks and no writes, so a stream can ask again every few
// seconds without touching the tables the customers are changing.

import { pool } from "@/lib/db";
import { deviceByToken } from "@/lib/sessions/service";

export type StreamTarget = { sessionId: string; businessId: string; tableId: string };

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
  return session ? { sessionId: session.id, businessId: session.business_id, tableId: session.table_id } : null;
}
