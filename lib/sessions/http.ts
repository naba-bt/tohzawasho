// The shared part of the customer endpoints (plan 14.5). Every route is a thin wrapper: read the cookie
// and the body, call one service function, turn its answer into a status code. The services decide;
// nothing here knows a rule. Customer answers are never cached, and the table cookie is only ever set
// here (httpOnly, so page scripts never see it).

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { pool, withTransaction } from "@/lib/db";
import { resolveTableToken } from "@/lib/actions/table/actions";
import { deviceByToken, resolveMember } from "@/lib/sessions/service";
import { TABLE_COOKIE } from "@/lib/sessions/token";

const NO_STORE = { "Cache-Control": "no-store" };

// Same shape as the availability route: junk never costs a database lookup.
const TOKEN_PATTERN = /^[A-Za-z0-9]{12}$/;

// A send names at most 30 rows and a note is at most 200 characters; nothing legitimate is near this.
const MAX_BODY_BYTES = 16 * 1024;

// A day: longer than a resume window (6 hours) and any session, short enough that a stale phone stops
// carrying a cookie the server no longer knows.
const COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;

export const uuid = z.string().uuid();
export const nickname = z.string().max(100); // the service trims and enforces the real limit (20)

const STATUS: Record<number, readonly string[]> = {
  400: [
    "bad_name", "bad_quantity", "note_too_long", "bad_request_id", "nothing_to_send", "too_many_rows",
    "duplicate_rows",
  ],
  401: ["not_a_member"],
  403: ["not_allowed", "not_captain", "blocked"],
  404: ["not_found", "table_unknown", "no_session"],
  410: ["expired"],
  429: ["too_fast", "too_many_sends", "table_busy", "too_many_requests", "too_many_drafts"],
  // "busy" is a lock that could not be taken: nothing was decided, and trying again is the right answer.
  503: ["not_available", "busy"],
};

// Everything else a service can refuse with (a list that changed, a request already answered, a send
// that is too late) is a conflict with the current state of the table.
export const statusFor = (reason: string): number => {
  for (const [status, reasons] of Object.entries(STATUS)) if (reasons.includes(reason)) return Number(status);
  return 409;
};

// New clients select a table explicitly; older open pages retain the legacy cookie.
// A legacy identity is reused only at its own table, never on a different QR.
export async function tableCookie(request: NextRequest, expectedTableId?: string): Promise<string | undefined> {
  const scope = expectedTableId ?? request.headers.get("X-Table-Id") ?? request.nextUrl.searchParams.get("tableId");
  if (scope == null) return request.cookies.get(TABLE_COOKIE)?.value;
  if (!uuid.safeParse(scope).success) return undefined;
  const token = request.cookies.get(`${TABLE_COOKIE}_${scope}`)?.value ?? request.cookies.get(TABLE_COOKIE)?.value;
  if (!token) return undefined;
  const device = await deviceByToken(pool, token);
  return device?.table_id === scope ? token : undefined;
}

export function reply(body: unknown, status = 200, setCookie?: string, tableId?: string): NextResponse {
  const response = NextResponse.json(body, { status, headers: NO_STORE });
  if (setCookie) {
    response.cookies.set(tableId ? `${TABLE_COOKIE}_${tableId}` : TABLE_COOKIE, setCookie, {
      httpOnly: true,
      sameSite: "lax",
      // COOKIE_SECURE=false lets a test server without HTTPS work; leave it unset in production.
      secure: process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false",
      path: "/",
      maxAge: COOKIE_MAX_AGE_SECONDS,
    });
  }
  return response;
}

// A service answer as an HTTP answer: `{ ok: true, ... }` is 200, `{ ok: false, reason }` gets the
// status of its reason. A table cookie token in the answer moves to the cookie and leaves the body.
export function fromResult(result: { ok: boolean; reason?: string } & Record<string, unknown>, tableId?: string): NextResponse {
  if (!result.ok) return reply(result, statusFor(result.reason ?? ""));
  const { token, ...rest } = result as typeof result & { token?: string };
  return reply(rest, 200, token, tableId);
}

export const notFound = () => reply({ ok: false, reason: "not_found" }, 404);

// Reads at most MAX_BODY_BYTES. The count is of what actually arrives, so a request that sends no
// Content-Length (or lies in it) is cut off as soon as it passes the cap instead of being read whole.
async function readCapped(request: NextRequest): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readJson<S extends z.ZodTypeAny>(
  request: NextRequest,
  schema: S,
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; response: NextResponse }> {
  const bad = () => ({ ok: false as const, response: reply({ ok: false, reason: "bad_request" }, 400) });
  // Only a script can send application/json across sites (and it needs permission to); a plain form
  // post cannot, so a page on another site cannot make a visitor's browser start a draft or join.
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return bad();
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return bad();
  let text: string | null;
  try {
    text = await readCapped(request);
  } catch {
    return bad();
  }
  if (text === null) return bad();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return bad();
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? { ok: true, data: parsed.data } : bad();
}

// The table a QR link names, or nothing when the token cannot exist or the table is not active.
export async function tableFor(token: string): Promise<{ businessId: string; tableId: string } | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  return resolveTableToken(token);
}

// The admitted member behind a cookie (also the place an expired session is closed, as everywhere).
export const memberOf = (cookieToken: string | undefined) => withTransaction((db) => resolveMember(db, cookieToken));

// Anything unexpected is logged and answered without detail; the screen keeps what it shows.
export function failed(error: unknown): NextResponse {
  console.error("Customer endpoint failed:", error);
  return reply({ ok: false, reason: "unavailable" }, 503);
}
