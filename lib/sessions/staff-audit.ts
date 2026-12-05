// lib/sessions/staff-audit.ts
// The audit record of an owner or admin's decision at a table (docs/plans/audit-logging.md, 5.2): closing it, answering a
// request, taking a guest off, cancelling an order, writing a bill off. Each session service calls this inside its own
// transaction right where it already writes its table_session_events row, so the decision and its record commit together
// (a record that cannot be written stops the decision). A guest's own action is never recorded here (plan 5.4).
//
// It looks up the table's number itself, from whichever of the table, the group or the bill the service has at hand, so
// the record reads "closed Table 4" and carries no id the owner cannot see. No guest name, phone or device is ever passed.
import type { AuditContext } from "@/lib/audit/envelope";
import { recordAudit, type Queryable } from "@/lib/audit/record";

interface Reader extends Queryable {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rowCount: number | null; rows: R[] }>;
}

export type TableRef = { tableId: string } | { sessionId: string } | { orderId: string };

async function tableOf(db: Reader, ref: TableRef): Promise<{ id: string | null; number: string | null }> {
  const sql =
    "tableId" in ref
      ? `SELECT t.id, t.table_number FROM public.restaurant_tables t WHERE t.id = $1`
      : "sessionId" in ref
        ? `SELECT t.id, t.table_number FROM public.table_sessions s JOIN public.restaurant_tables t ON t.id = s.table_id WHERE s.id = $1`
        : `SELECT t.id, t.table_number FROM public.orders o JOIN public.restaurant_tables t ON t.id = o.table_id WHERE o.id = $1`;
  const value = "tableId" in ref ? ref.tableId : "sessionId" in ref ? ref.sessionId : ref.orderId;
  const { rows } = await db.query<{ id: string; table_number: string }>(sql, [value]);
  return { id: rows[0]?.id ?? null, number: rows[0]?.table_number ?? null };
}

export async function recordTableEvent(
  db: Reader,
  audit: AuditContext,
  action: string,
  ref: TableRef,
  extra: {
    /** Past tense, as the sentence reads: "accepted", "declined". */
    decision?: string;
    changes?: Record<string, unknown>;
    detail?: Record<string, unknown>;
    /** When the event is about the bill rather than the table (order.cancel). */
    target?: { type: string; id: string };
  } = {},
): Promise<void> {
  const table = await tableOf(db, ref);
  const label = table.number ? `Table ${table.number}` : "a table";
  await recordAudit(db, audit, {
    action,
    target: extra.target ? { ...extra.target, label } : { type: "table", id: table.id, label },
    changes: extra.changes,
    detail: { table: table.number, ...(extra.decision ? { decision: extra.decision } : {}), ...extra.detail },
  });
}
