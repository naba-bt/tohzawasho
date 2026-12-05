// The host of a bill ordered from phones (the current captain of its table session), so staff can tell tables apart by a name as
// well as a number. Read only: a name lives in table_session_devices.nickname and goes away when the session closes, so a
// bill with no live session, or one a waiter took, has none. As on the Guest ordering board (readOwnerPeople), a name is
// shown only when the guest gave it under the words that say the restaurant sees it (name_notice).
import { pool } from "@/lib/db";
import { OWNER_SEES_NAMES_FROM } from "@/lib/sessions/name-notice";

/** The host's name for each of these bills (bills with no named host are left out of the map). */
export async function readBillHosts(businessId: string, orderIds: string[]): Promise<Map<string, string>> {
  const hosts = new Map<string, string>();
  if (orderIds.length === 0) return hosts;
  const { rows } = await pool.query<{ order_id: string; nickname: string }>(
    // The live session of each bill and its current captain: the same guest the Guest ordering board names as host
    // (readOwnerPeople), so the two screens never name different people when the role has changed hands.
    `SELECT DISTINCT ON (s.order_id) s.order_id::text AS order_id, d.nickname
       FROM public.table_sessions s
       JOIN public.table_session_devices d ON d.id = s.captain_device_id
      WHERE s.business_id = $1 AND s.order_id = ANY($2::uuid[]) AND d.nickname IS NOT NULL AND d.name_notice >= $3
        AND s.status IN ('draft', 'awaiting_staff', 'open')
      ORDER BY s.order_id, s.created_at DESC`,
    [businessId, orderIds, OWNER_SEES_NAMES_FROM],
  );
  for (const row of rows) hosts.set(row.order_id, row.nickname);
  return hosts;
}
