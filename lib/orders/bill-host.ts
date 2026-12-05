// Who started a bill from their phone (the captain of its table session), so staff can tell tables apart by a name as
// well as a number. Read only: a name lives in table_session_devices.nickname and goes away when the session closes, so a
// bill with no live session, or one a waiter took, has none.
import { pool } from "@/lib/db";

/** The host's name for each of these bills (bills with no named host are left out of the map). */
export async function readBillHosts(businessId: string, orderIds: string[]): Promise<Map<string, string>> {
  const hosts = new Map<string, string>();
  if (orderIds.length === 0) return hosts;
  const { rows } = await pool.query<{ order_id: string; nickname: string }>(
    `SELECT s.order_id::text AS order_id, d.nickname
       FROM public.table_sessions s
       JOIN public.table_session_devices d ON d.session_id = s.id AND d.role = 'captain'
      WHERE s.business_id = $1 AND s.order_id = ANY($2::uuid[]) AND d.nickname IS NOT NULL`,
    [businessId, orderIds],
  );
  for (const row of rows) hosts.set(row.order_id, row.nickname);
  return hosts;
}
