// A phone that already has an order at another table (audit F19, issue #131).
//
// A phone holds one cookie per table (PR #93, the decision of 2026-11-23), so scanning Table 2 after ordering at Table 1
// starts a separate session and a separate bill, and nothing told the guest. This reads the phone's OTHER tables' cookies
// and lists the tables where it still has an order, so the table it is looking at can say so before it asks for a name.
// It only informs: nothing is blocked, because a host may order for two tables. Cookies are per browser, so a second
// browser or a private window looks like a new person (threat T18): a nudge, not a control.
//
// Listed, and only for the same restaurant as the table scanned:
//   - the phone's place at that table is a captain's or a member's (a visitor who only asked to join has nothing there)
//     and the device is not blocked;
//   - the session is not a test session, and its table is still active;
//   - and either its first order was sent and the owner has not answered it yet (awaiting_staff), or the session is
//     live over a tab that is still unpaid, or it closed as idle in the last 6 hours (the resume window) over a tab
//     that is still unpaid and has something on it. Paid, written off, reset, moved away, or a draft that sent
//     nothing: not listed.
// The phone that is AT the table on screen (a party staff moved there) is not "elsewhere".

import { pool } from "@/lib/db";
import { RESUME_WINDOW_HOURS } from "@/lib/sessions/resume";
import { deviceByToken } from "@/lib/sessions/service";

/** What became of the order at the other table, in the words the guest is told. */
export type ElsewhereState = "waiting_owner" | "preparing" | "ready" | "served";

export type ElsewhereOrder = { tableNumber: string; tableToken: string; state: ElsewhereState };

type Row = { table_number: string; public_token: string; status: string; line_states: string[] };

// The tab the session sat over, still unpaid and with something on it (a cancelled line is not something).
const LIVE_TAB = `EXISTS (SELECT 1 FROM public.orders o
                          WHERE o.id = s.order_id AND o.business_id = s.business_id AND o.table_id = s.table_id AND o.payment_status = 'pending')
                  AND EXISTS (SELECT 1 FROM public.order_items li WHERE li.order_id = s.order_id AND li.status <> 'cancelled')`;

const stateOf = (status: string, lines: string[]): ElsewhereState => {
  if (status === "awaiting_staff") return "waiting_owner";
  if (lines.some((l) => l === "pending" || l === "preparing")) return "preparing";
  if (lines.includes("ready")) return "ready";
  return "served";
};

/** `cookieTokens`: the phone's cookies for OTHER tables (at most a few). `tableId`: the table on screen. */
export async function readElsewhere(cookieTokens: string[], tableId: string): Promise<ElsewhereOrder[]> {
  if (cookieTokens.length === 0) return [];
  const here = await pool.query<{ business_id: string }>(`SELECT business_id FROM public.restaurant_tables WHERE id = $1`, [tableId]);
  const businessId = here.rows[0]?.business_id;
  if (!businessId) return [];
  const found: ElsewhereOrder[] = [];
  const seen = new Set<string>();
  for (const token of cookieTokens) {
    const device = await deviceByToken(pool, token);
    if (!device || device.blocked || !device.session_id) continue;
    if (device.role !== "captain" && device.role !== "member") continue;
    if (device.table_id === tableId || seen.has(device.session_id)) continue;
    const { rows } = await pool.query<Row>(
      `SELECT t.table_number, t.public_token, s.status,
              coalesce((SELECT array_agg(li.status) FROM public.order_items li WHERE li.order_id = s.order_id AND li.status <> 'cancelled'), '{}') AS line_states
         FROM public.table_sessions s
         JOIN public.restaurant_tables t ON t.id = s.table_id
        WHERE s.id = $1 AND s.business_id = $2 AND s.table_id <> $3
          AND NOT s.is_test AND t.is_active AND t.archived_at IS NULL
          AND (
               (s.status = 'awaiting_staff' AND NOT public.table_session_expired(s))
            OR (s.status = 'open' AND s.first_sent_at IS NOT NULL AND NOT public.table_session_expired(s) AND ${LIVE_TAB})
            OR (s.status = 'closed' AND s.close_reason = 'idle' AND s.first_sent_at IS NOT NULL
                AND s.last_activity_at > now() - make_interval(hours => $4) AND ${LIVE_TAB})
          )`,
      [device.session_id, businessId, tableId, RESUME_WINDOW_HOURS],
    );
    const row = rows[0];
    if (!row) continue;
    seen.add(device.session_id);
    found.push({ tableNumber: row.table_number, tableToken: row.public_token, state: stateOf(row.status, row.line_states) });
  }
  return found;
}
