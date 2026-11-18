// The shared part of the customer endpoints (plan 14.5). Every route is a thin wrapper: read the cookie
// and the body, call one service function, turn its answer into a status code. The services decide;
// nothing here knows a rule. Customer answers are never cached, and the table cookie is only ever set
// here (httpOnly, so page scripts never see it).

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { withTransaction } from "@/lib/db";
import { resolveTableToken } from "@/lib/actions/table/actions";
import { resolveMember } from "@/lib/sessions/service";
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
  503: ["not_available"],
};

// Everything else a service can refuse with (a list that changed, a request already answered, a send
// that is too late) is a conflict with the current state of the table.
export const statusFor = (reason: string): number => {
  for (const [status, reasons] of Object.entries(STATUS)) if (reasons.includes(reason)) return Number(status);
  return 409;
};

export const tableCookie = (request: NextRequest): string | undefined => request.cookies.get(TABLE_COOKIE)?.value;

export function reply(body: unknown, status = 200, setCookie?: string): NextResponse {
  const response = NextResponse.json(body, { status, headers: NO_STORE });
  if (setCookie) {
    response.cookies.set(TABLE_COOKIE, setCookie, {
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
export function fromResult(result: { ok: boolean; reason?: string } & Record<string, unknown>): NextResponse {
  if (!result.ok) return reply(result, statusFor(result.reason ?? ""));
  const { token, ...rest } = result as typeof result & { token?: string };
  return reply(rest, 200, token);
}

export const notFound = () => reply({ ok: false, reason: "not_found" }, 404);

export async function readJson<S extends z.ZodTypeAny>(
  request: NextRequest,
  schema: S,
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; response: NextResponse }> {
  const bad = () => ({ ok: false as const, response: reply({ ok: false, reason: "bad_request" }, 400) });
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return bad();
  let text: string;
  try {
    text = await request.text();
  } catch {
    return bad();
  }
  if (text.length > MAX_BODY_BYTES) return bad();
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
