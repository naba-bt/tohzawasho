// lib/audit/envelope.ts
// Builds the ONE sanitized record an audit event becomes, before it goes anywhere (docs/plans/audit-logging.md, section 6).
// The database insert and the stdout fallback both accept only this envelope, so a secret that never gets into it cannot
// leak by either route. Pure: no database, no Next imports, so it is tested without mocks.
//
//   - The action must be registered (lib/audit/events.ts). An unknown action is refused, never stored.
//   - `changes` and `detail` keep only the keys the registry lists for the action, nested values are limited to simple
//     shapes, and any key that looks like a credential is dropped at every depth, even inside a value.
//   - Strings are stripped of control characters and cut; the whole of each object is held to 4 KB.
//   - IP and user agent are kept for security events only; for audit events they are forced to null (the database has a
//     CHECK for the same rule).
//   - Errors say which rule failed, never what the payload was.
import { isIP } from "node:net";
import { randomUUID } from "node:crypto";
import { eventDef, type AuditCategory, type EventDef } from "@/lib/audit/events";

export const ENVELOPE_VERSION = 1;
export const MAX_JSON_BYTES = 4096;
export const MAX_STRING = 200;
export const MAX_LABEL = 120;
export const MAX_USER_AGENT = 200;

export type Outcome = "success" | "denied" | "failed";
const OUTCOMES: readonly Outcome[] = ["success", "denied", "failed"];

/** Who did it, and from where. Built once per request by lib/audit/context.ts; services receive it as an argument. */
export interface AuditContext {
  actorId: string | null;
  actorRole: string | null;
  actorLabel: string | null;
  /** The signed-in user's restaurant. An event may name a different subject restaurant (see AuditEventInput.businessId). */
  businessId: string | null;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
}

/** For work nobody signed in for (the tick, a script). Records no actor, and says why. */
export function systemAuditContext(reason: string): AuditContext {
  return { actorId: null, actorRole: "system", actorLabel: `system: ${reason}`, businessId: null, requestId: null, ip: null, userAgent: null };
}

export type Primitive = string | number | boolean | null;

export interface AuditEventInput {
  action: string;
  outcome?: Outcome;
  target?: { type?: string; id?: string | number | null; label?: string | null };
  /** `{ price: { from: 120, to: 140 } }`, or `{ changed: true }`. Only keys the registry lists survive. */
  changes?: Record<string, unknown>;
  detail?: Record<string, unknown>;
  /** The restaurant the event is about, when it is not the actor's own (a platform admin acting on a restaurant). */
  businessId?: string | null;
  /** Set to make the event idempotent (derived ids, replay). Otherwise one is generated. */
  eventId?: string;
  /** The original event time. Defaults to now; replay passes the stored time. */
  at?: Date | string;
}

export interface AuditEnvelope {
  v: typeof ENVELOPE_VERSION;
  eventId: string;
  at: string;
  category: AuditCategory;
  action: string;
  outcome: Outcome;
  actorId: string | null;
  actorRole: string | null;
  actorLabel: string | null;
  businessId: string | null;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  changes: Record<string, unknown>;
  detail: Record<string, unknown>;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
}

export type AuditErrorCode = "unknown_action" | "bad_outcome" | "bad_id" | "bad_time" | "bad_envelope";

/** A refusal to record. The message carries the rule, never the payload. */
export class AuditError extends Error {
  constructor(readonly code: AuditErrorCode, readonly action?: string) {
    super(`audit event refused: ${code}`);
    this.name = "AuditError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Anything that looks like a credential. Applied to keys at every depth INSIDE a value; top-level keys are held to the
// registry's allowlist instead (a test keeps secret-looking names out of that list).
export const SECRET_KEY = /pass(word|wd|phrase)?|token|secret|hash|\botp\b|authorization|cookie|credential|api[-_]?key|private|bearer|\bpin\b/i;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

const cleanText = (value: string, max: number) => value.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);

function label(value: unknown, max = MAX_LABEL): string | null {
  if (typeof value !== "string") return null;
  const text = cleanText(value, max);
  return text === "" ? null : text;
}

function id(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") throw new AuditError("bad_id");
  return cleanText(value, 100) || null;
}

function uuid(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !UUID.test(value)) throw new AuditError("bad_id");
  return value.toLowerCase();
}

function primitive(value: unknown): Primitive | undefined {
  if (value === null) return null;
  if (typeof value === "string") return cleanText(value, MAX_STRING);
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return value;
  return undefined;
}

/**
 * A value that may sit under an allowed key: a primitive, a short list of primitives, or an object of primitives
 * (one level, no credential-looking keys). Anything deeper or stranger is dropped, not stringified.
 */
function simpleValue(value: unknown, depth = 0): unknown {
  const p = primitive(value);
  if (p !== undefined) return p;
  if (Array.isArray(value)) {
    return depth > 1 ? undefined : value.slice(0, 20).map((v) => simpleValue(v, depth + 1)).filter((v) => v !== undefined);
  }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    if (depth > 1) return undefined;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 20)) {
      if (SECRET_KEY.test(k)) continue;
      const clean = simpleValue(v, depth + 1);
      if (clean !== undefined) out[k] = clean;
    }
    return out;
  }
  return undefined; // functions, symbols, class instances (Date, Error, Buffer...), undefined
}

/** Keep the allowed keys, in the order the caller gave them, and hold the object to MAX_JSON_BYTES. */
function pickAllowed(source: Record<string, unknown> | undefined, allowed: readonly string[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!source || !allowed) return out;
  let truncated = false;
  for (const [key, raw] of Object.entries(source)) {
    if (!allowed.includes(key)) continue;
    const clean = simpleValue(raw);
    if (clean === undefined) continue;
    const next = { ...out, [key]: clean };
    if (Buffer.byteLength(JSON.stringify(next)) > MAX_JSON_BYTES - 32) {
      truncated = true;
      continue;
    }
    out[key] = clean;
  }
  if (truncated) out.truncated = true;
  return out;
}

const isoOf = (value: Date | string | undefined, now: Date): string => {
  if (value === undefined) return now.toISOString();
  const t = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(t.getTime())) throw new AuditError("bad_time");
  return t.toISOString();
};

/** The envelope for one event: validated, sanitized, with every field the table needs. Throws AuditError on a refusal. */
export function buildEnvelope(ctx: AuditContext, event: AuditEventInput, now: Date = new Date()): AuditEnvelope {
  const def: EventDef | null = eventDef(event.action);
  if (!def) throw new AuditError("unknown_action");
  const outcome = event.outcome ?? "success";
  if (!OUTCOMES.includes(outcome)) throw new AuditError("bad_outcome", event.action);
  if (event.eventId !== undefined && !UUID.test(event.eventId)) throw new AuditError("bad_id", event.action);

  const security = def.category === "security";
  const businessId = event.businessId !== undefined ? uuid(event.businessId) : uuid(ctx.businessId);
  return {
    v: ENVELOPE_VERSION,
    eventId: (event.eventId ?? randomUUID()).toLowerCase(),
    at: isoOf(event.at, now),
    category: def.category,
    action: event.action,
    outcome,
    actorId: uuid(ctx.actorId),
    actorRole: label(ctx.actorRole, 40),
    actorLabel: label(ctx.actorLabel),
    businessId,
    targetType: def.target ?? label(event.target?.type, 40),
    targetId: id(event.target?.id),
    targetLabel: label(event.target?.label),
    changes: pickAllowed(event.changes, def.changes),
    detail: pickAllowed(event.detail, def.detail),
    requestId: label(ctx.requestId, 64),
    // Network metadata belongs to security events alone (plan section 6, rule 3).
    ip: security ? ip(ctx.ip) : null,
    userAgent: security ? label(ctx.userAgent, MAX_USER_AGENT) : null,
  };
}

function ip(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // It must BE an address: a forwarded-for header is only text that a client can fill with anything.
  const text = value.trim();
  return text.length <= 64 && isIP(text) !== 0 ? text : null;
}

/**
 * Re-validate an envelope read back from a log line (replay). It goes through the same builder, so a line that was
 * edited, or written by an older version with different allowlists, cannot put anything in that a fresh event could not.
 */
export function envelopeFromUnknown(raw: unknown): AuditEnvelope {
  if (!raw || typeof raw !== "object") throw new AuditError("bad_envelope");
  const e = raw as Partial<AuditEnvelope> & Record<string, unknown>;
  if (e.v !== ENVELOPE_VERSION || typeof e.action !== "string" || typeof e.eventId !== "string") throw new AuditError("bad_envelope");
  const ctx: AuditContext = {
    actorId: (e.actorId as string | null) ?? null,
    actorRole: (e.actorRole as string | null) ?? null,
    actorLabel: (e.actorLabel as string | null) ?? null,
    businessId: null,
    requestId: (e.requestId as string | null) ?? null,
    ip: (e.ip as string | null) ?? null,
    userAgent: (e.userAgent as string | null) ?? null,
  };
  return buildEnvelope(ctx, {
    action: e.action,
    outcome: e.outcome as Outcome | undefined,
    target: { id: e.targetId as string | null, label: e.targetLabel as string | null },
    changes: (e.changes as Record<string, unknown>) ?? {},
    detail: (e.detail as Record<string, unknown>) ?? {},
    businessId: (e.businessId as string | null) ?? null,
    eventId: e.eventId,
    at: e.at as string | undefined,
  });
}
