// The shared part of the customer endpoints (plan 14.5). Every route is a thin wrapper: read the cookie
// and the body, call one service function, turn its answer into a status code. The services decide;
// nothing here knows a rule. Customer answers are never cached, and the table cookie is only ever set
// here (httpOnly, so page scripts never see it).

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { pool, withTransaction } from "@/lib/db";
import { resolveTableToken } from "@/lib/actions/table/actions";
import { deviceByToken, readMovedTable, resolveMember } from "@/lib/sessions/service";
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

// The table a request is about: new clients name it (header or query); older open pages do not.
const scopeOf = (request: NextRequest, expectedTableId?: string) =>
  expectedTableId ?? request.headers.get("X-Table-Id") ?? request.nextUrl.searchParams.get("tableId");

// A phone's cookie is named for the table it joined (tzs_table_<table id>). When staff move the party's order,
// the database moves the party's phones to the new table but the cookie keeps its old name, so a phone may hold
// the right identity under another table's name. A cookie named for another table is therefore also tried, but is
// accepted only when the device behind it is AT the table asked about: never to join a table, only to follow a
// party that was moved there. A few at most: a phone holds one per table it visited.
const OTHER_TABLE_COOKIE = new RegExp(`^${TABLE_COOKIE}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`, "i");
const MAX_OTHER_TABLE_COOKIES = 5;

const candidateCookies = (request: NextRequest, scope: string): Array<{ name: string; token: string }> => {
  const own = `${TABLE_COOKIE}_${scope}`;
  const others = request.cookies
    .getAll()
    .filter((c) => OTHER_TABLE_COOKIE.test(c.name) && c.name.toLowerCase() !== own.toLowerCase())
    .slice(0, MAX_OTHER_TABLE_COOKIES)
    .map((c) => c.name);
  const seen = new Set<string>();
  const out: Array<{ name: string; token: string }> = [];
  for (const name of [own, TABLE_COOKIE, ...others]) {
    const token = request.cookies.get(name)?.value;
    if (token && !seen.has(token)) {
      seen.add(token);
      out.push({ name, token });
    }
  }
  return out;
};

// The phone's cookies for tables OTHER than the one asked about (a few at most), for the "you already have an order
// elsewhere" notice (audit F19). The shared legacy cookie has no table in its name, so it is not one of them.
export function otherTableCookies(request: NextRequest, scope: string): string[] {
  const own = `${TABLE_COOKIE}_${scope}`.toLowerCase();
  const tokens = request.cookies
    .getAll()
    .filter((c) => OTHER_TABLE_COOKIE.test(c.name) && c.name.toLowerCase() !== own && c.value)
    .slice(0, MAX_OTHER_TABLE_COOKIES)
    .map((c) => c.value);
  return [...new Set(tokens)];
}

// The table cookie that belongs to the table asked about, and the name it was found under (a name that is not
// the table's own means the party was moved here and the cookie should be renamed for this table).
export async function findTableCookie(request: NextRequest, expectedTableId?: string): Promise<{ token: string; name: string } | undefined> {
  const scope = scopeOf(request, expectedTableId);
  if (scope == null) {
    const legacy = request.cookies.get(TABLE_COOKIE)?.value;
    return legacy ? { token: legacy, name: TABLE_COOKIE } : undefined;
  }
  if (!uuid.safeParse(scope).success) return undefined;
  for (const candidate of candidateCookies(request, scope)) {
    const device = await deviceByToken(pool, candidate.token);
    if (device?.table_id === scope) return candidate;
  }
  return undefined;
}

// New clients select a table explicitly; older open pages retain the legacy cookie.
// A legacy identity is reused only at its own table, never on a different QR.
export async function tableCookie(request: NextRequest, expectedTableId?: string): Promise<string | undefined> {
  return (await findTableCookie(request, expectedTableId))?.token;
}

// Staff moved this phone's party away from the table whose page is open: where to, and the cookie to carry there.
// Only for the cookie named for THIS table: its name proves the phone joined here, so a device that is now at
// another table was moved. The old shared cookie has no table in its name, so a phone at one table scanning
// another QR is never taken for a moved party. And only while the party's table is live.
export async function movedTable(request: NextRequest): Promise<{ tableId: string; tableNumber: string; tableToken: string; cookieToken: string } | null> {
  const scope = scopeOf(request);
  if (scope == null || !uuid.safeParse(scope).success) return null;
  const token = request.cookies.get(`${TABLE_COOKIE}_${scope}`)?.value;
  if (!token) return null;
  const moved = await readMovedTable(token, scope);
  return moved ? { ...moved, cookieToken: token } : null;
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
