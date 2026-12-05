// lib/log.ts
// One JSON line per event on stdout/stderr (docs/plans/audit-logging.md, section 10): `level`, `msg`, and, when known,
// `requestId`, `actorId` and `businessId`, so a line can be matched to the audit rows of the same request. It replaces the
// emoji console lines in the routes this work touched.
//
// What never goes in a line: network metadata (address, user agent), anything typed into a form (passwords, codes, tokens),
// and e-mail addresses. Those keys are dropped by name, wherever they are nested one level down, so a careless call cannot
// leak them. Container logs are a best-effort aid, not a record: they can be rotated away early. The audit table is the record.
import { REQUEST_ID_HEADER } from "@/lib/audit/request-id";

export type LogLevel = "info" | "warn" | "error";

/** The fields every line may carry, plus any other plain values worth searching for. */
export interface LogFields {
  requestId?: string | null;
  actorId?: string | null;
  businessId?: string | null;
  [key: string]: unknown;
}

const NEVER = new Set(["ip", "ipaddress", "useragent", "user_agent", "password", "newpassword", "otp", "otpcode", "token", "resettoken", "email", "secret", "authorization", "cookie"]);
const MAX_TEXT = 500;

const clip = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}...` : text);

function plain(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Error) return clip(value.message);
  if (typeof value === "string") return clip(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 1 || typeof value !== "object") return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (NEVER.has(key.toLowerCase())) continue;
    const kept = plain(inner, depth + 1);
    if (kept !== undefined) out[key] = kept;
  }
  return out;
}

/** The line as an object, for the writer and for tests. */
export function logLine(level: LogLevel, msg: string, fields: LogFields = {}): Record<string, unknown> {
  const line: Record<string, unknown> = { level, msg: clip(msg) };
  for (const [key, value] of Object.entries(fields)) {
    if (NEVER.has(key.toLowerCase())) continue;
    const kept = plain(value);
    if (kept !== undefined) line[key] = kept;
  }
  return line;
}

function write(level: LogLevel, msg: string, fields?: LogFields): void {
  const text = JSON.stringify(logLine(level, msg, fields));
  if (level === "error") console.error(text);
  else if (level === "warn") console.warn(text);
  else console.log(text);
}

export const log = {
  info: (msg: string, fields?: LogFields) => write("info", msg, fields),
  warn: (msg: string, fields?: LogFields) => write("warn", msg, fields),
  error: (msg: string, fields?: LogFields) => write("error", msg, fields),
};

/** The request id of a request's headers, for `log.*(..., { requestId: requestIdOf(request.headers) })`. */
export const requestIdOf = (headers: Headers): string | null => headers.get(REQUEST_ID_HEADER);
