// lib/audit/record.ts
// Writing audit events (docs/plans/audit-logging.md, section 7). Two ways, chosen by whether the change can share a
// transaction:
//
//   recordAudit(client, ctx, event)      INSIDE the change's transaction. The change and its record commit or roll back
//                                        together, and a failed audit write stops the change. Mandatory for money,
//                                        accounts, permissions and platform decisions.
//   recordAuditAfter(ctx, event)         After the response, for changes that go through the pgrest client and cannot join
//                                        a transaction. BEST EFFORT and possibly lossy: a crash before the callback, or a
//                                        lost container log, leaves no record. A failed insert logs the sanitized
//                                        envelope to stdout so it can be replayed (replayAuditEnvelope).
//
// Both build the same sanitized envelope first (lib/audit/envelope.ts); nothing else reaches the table or stdout.
import { keyedHash } from "@/lib/audit/hash";
import { after } from "next/server";
import { pool } from "@/lib/db";
import {
  AuditError,
  buildEnvelope,
  envelopeFromUnknown,
  type AuditContext,
  type AuditEnvelope,
  type AuditEventInput,
} from "@/lib/audit/envelope";

/** Anything with a `query` that returns a row count: a pool client inside a transaction, or the pool itself. */
export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rowCount: number | null }>;
}

/** How long each category is kept (plan section 10). The daily prune job (phase 5) reads these. */
export const AUDIT_RETENTION = { auditMonths: 24, securityDays: 90 } as const;

const INSERT_COLUMNS = `event_id, at, category, action, outcome, actor_id, actor_role, actor_label, business_id,
  target_type, target_id, target_label, changes, detail, request_id, ip, user_agent`;

/** Insert one envelope. `idempotent` makes a repeat of the same event_id a no-op, for derived ids and replay. */
export async function insertEnvelope(db: Queryable, e: AuditEnvelope, idempotent: boolean): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO public.audit_log (${INSERT_COLUMNS})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15, $16, $17)
     ${idempotent ? "ON CONFLICT (event_id) DO NOTHING" : ""}`,
    [
      e.eventId, e.at, e.category, e.action, e.outcome, e.actorId, e.actorRole, e.actorLabel, e.businessId,
      e.targetType, e.targetId, e.targetLabel, JSON.stringify(e.changes), JSON.stringify(e.detail), e.requestId, e.ip, e.userAgent,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Record an event in the caller's transaction. Throws (AuditError for a refused event, or the database's own error) and
 * so rolls the change back: never wrap it in a try/catch that swallows the failure for a fail-closed path.
 * Returns false only when an event with a supplied `eventId` was already recorded.
 */
export async function recordAudit(client: Queryable, ctx: AuditContext, event: AuditEventInput): Promise<boolean> {
  const envelope = buildEnvelope(ctx, event);
  return insertEnvelope(client, envelope, event.eventId !== undefined);
}

type Scheduler = (task: () => Promise<void>) => void;

/**
 * The line written to stderr when an insert fails after the response, so the event can be replayed. It is the sanitized
 * envelope WITHOUT the client address and user agent: container logs rotate by size, not by age, so a line there can
 * outlive the 90 days a security row is kept. A replayed security event comes back without an address (everything else,
 * including the event id and time, is kept).
 */
export function fallbackLine(envelope: AuditEnvelope): string {
  return JSON.stringify({ audit_write_failed: { ...envelope, ip: null, userAgent: null } });
}

/**
 * Record an event after the response. Best effort: it never throws and never delays the response. A refused event logs
 * its action and a code, never the payload. Capture `ctx` BEFORE calling (request APIs are not available inside after()
 * in every place), which is what auditContextFrom already does. `schedule` is for tests and scripts.
 */
export function recordAuditAfter(ctx: AuditContext, event: AuditEventInput, schedule: Scheduler = after): void {
  let envelope: AuditEnvelope;
  try {
    envelope = buildEnvelope(ctx, event);
  } catch (error) {
    console.error(JSON.stringify({ audit_refused: error instanceof AuditError ? error.code : "unexpected", action: event.action }));
    return;
  }
  const idempotent = event.eventId !== undefined;
  const write = async () => {
    try {
      await insertEnvelope(pool, envelope, idempotent);
    } catch {
      console.error(fallbackLine(envelope));
    }
  };
  try {
    schedule(write);
  } catch {
    // Outside a request (a script): run it now, still without letting a failure escape.
    void write();
  }
}

/**
 * A repeatable event id for an event that must appear once per key (plan section 7): the first 128 bits of a KEYED hash
 * (lib/audit/hash.ts) over `action|part1|part2|...`, formatted as a UUID (version and variant bits set so it is a valid
 * one). The same inputs give the same id, so inserting with ON CONFLICT (event_id) DO NOTHING keeps one row. The inputs
 * are hashed, never stored, and cannot be tested against the stored id without the server's key (an e-mail address and a
 * lockout time would otherwise be guessable).
 */
export function derivedEventId(action: string, parts: ReadonlyArray<string | number>): string {
  const hex = keyedHash("event-id", [action, ...parts].join("|")).slice(0, 32).split("");
  hex[12] = "5"; // version
  hex[16] = "89ab"[parseInt(hex[16], 16) % 4]; // variant
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** The minute number, for a fixed-bucket event such as access.denied (one row per actor and permission per minute). */
export const minuteBucket = (at: Date = new Date()): number => Math.floor(at.getTime() / 60_000);

export type ReplayResult = "inserted" | "duplicate" | "expired" | "rejected";

/**
 * Put a captured fallback line back into the table. The line is validated again through the same builder (so it cannot
 * carry more than a fresh event could), keeps its event id and original time, is skipped when it is already past its
 * retention, and inserting it twice leaves one row.
 */
export async function replayAuditEnvelope(db: Queryable, raw: unknown, now: Date = new Date()): Promise<ReplayResult> {
  let envelope: AuditEnvelope;
  try {
    envelope = envelopeFromUnknown(raw);
  } catch {
    return "rejected";
  }
  const cutoff = new Date(now);
  if (envelope.category === "audit") cutoff.setUTCMonth(cutoff.getUTCMonth() - AUDIT_RETENTION.auditMonths);
  else cutoff.setUTCDate(cutoff.getUTCDate() - AUDIT_RETENTION.securityDays);
  if (new Date(envelope.at) < cutoff) return "expired";
  return (await insertEnvelope(db, envelope, true)) ? "inserted" : "duplicate";
}
