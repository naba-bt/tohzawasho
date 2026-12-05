// The shared part of the customer endpoints (plan 14.5). Every route is a thin wrapper: read the cookie
// and the body, call one service function, turn its answer into a status code. The services decide;
// nothing here knows a rule. Customer answers are never cached, and the table cookie is only ever set
// here (httpOnly, so page scripts never see it).

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { pool, withTransaction } from "@/lib/db";
import { resolveTableToken } from "@/lib/actions/table/actions";
import { devicesByTokens, readMovedTable, resolveMember } from "@/lib/sessions/service";
import { NAME_NOTICE_HEADER, nameNoticeFrom } from "@/lib/sessions/name-notice";
import { IDENTITY_COOKIE, TABLE_COOKIE, hashTableToken, isTableToken, newTableToken } from "@/lib/sessions/token";

const NO_STORE = { "Cache-Control": "no-store" };

// Same shape as the availability route: junk never costs a database lookup.
const TOKEN_PATTERN = /^[A-Za-z0-9]{12}$/;

// A send names at most 30 rows and a note is at most 200 characters; nothing legitimate is near this.
const MAX_BODY_BYTES = 16 * 1024;

// A day: longer than a resume window (6 hours) and any session, short enough that a stale phone stops
// carrying a cookie the server no longer knows.
const COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;

// COOKIE_SECURE=false lets a test server without HTTPS work; leave it unset in production.
export const secureCookies = () => process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false";

export const cookieOptions = () => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: secureCookies(),
  path: "/",
  maxAge: COOKIE_MAX_AGE_SECONDS,
});

// The answer to "start" or "join" is the one that can be lost, so a phone must not learn who it is only from it.
// It is given a token first (prepareIdentity), and the device the next request creates uses that token: if the
// answer never arrives, the phone still holds the token and is recognised.
//
// Each token has a cookie NAME of its own (tzs_next_<table>_<random>), and a name never gets another value. Two tabs
// that ask for an identity before either has one are given two tokens; with a shared name the slower answer would
// overwrite the token the other tab had already started or joined with. With names of their own, both are kept.
// __Host- (where cookies are secure) stops another subdomain or a plain-HTTP page from planting a token it knows.
const identityPrefix = () => `${secureCookies() ? "__Host-" : ""}${IDENTITY_COOKIE}_`;
const ISSUED_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_[0-9a-f]{12}$/i;
// How many are looked at, newest first to be kept: a phone holds one, plus one for each lost or overlapping answer.
const MAX_ISSUED_COOKIES = 10;

type IssuedCookie = { name: string; token: string; tableId: string };

// In the order the browser sends them: oldest first.
const issuedCookies = (request: NextRequest): IssuedCookie[] => {
  const prefix = identityPrefix();
  return request.cookies.getAll().flatMap((c) => {
    const table = c.name.startsWith(prefix) ? ISSUED_NAME.exec(c.name.slice(prefix.length))?.[1] : undefined;
    return table && isTableToken(c.value) ? [{ name: c.name, token: c.value, tableId: table.toLowerCase() }] : [];
  });
};

const issuedHere = (request: NextRequest, tableId: string) =>
  issuedCookies(request).filter((c) => c.tableId === tableId.toLowerCase()).slice(-MAX_ISSUED_COOKIES);

const issuedElsewhere = (request: NextRequest, tableId: string) =>
  issuedCookies(request).filter((c) => c.tableId !== tableId.toLowerCase()).slice(-MAX_ISSUED_COOKIES);

/** The tokens this phone was issued for a table, oldest first. */
export const issuedTokens = (request: NextRequest, tableId: string): string[] => issuedHere(request, tableId).map((c) => c.token);

export const uuid = z.string().uuid();
export const nickname = z.string().max(100); // the service trims and enforces the real limit (20)

/** Which words the phone's name screen showed (lib/sessions/name-notice.ts), or null for an older page. */
export const nameNoticeOf = (request: NextRequest): number | null => nameNoticeFrom(request.headers.get(NAME_NOTICE_HEADER));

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
// the right identity under another table's name. Every cookie the phone holds is therefore a candidate, but one is
// accepted only when the device behind it is AT the table asked about: never to join a table, only to follow a
// party that was moved there. A few at most: a phone holds one per table it visited.
const OTHER_TABLE_COOKIE = new RegExp(`^${TABLE_COOKIE}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`, "i");
const MAX_OTHER_TABLE_COOKIES = 5;

const otherTableNamed = (request: NextRequest, scope: string) => {
  const own = `${TABLE_COOKIE}_${scope}`.toLowerCase();
  return request.cookies
    .getAll()
    .filter((c) => OTHER_TABLE_COOKIE.test(c.name) && c.name.toLowerCase() !== own && c.value)
    .slice(0, MAX_OTHER_TABLE_COOKIES);
};

// One entry for each token, under the first name it is listed with (the table's own cookie, when it is also there).
const candidateCookies = (request: NextRequest, scope: string): Array<{ name: string; token: string }> => {
  const named = (name: string) => ({ name, token: request.cookies.get(name)?.value ?? "" });
  const all = [
    named(`${TABLE_COOKIE}_${scope}`),
    ...issuedHere(request, scope),
    named(TABLE_COOKIE),
    ...otherTableNamed(request, scope).map((c) => ({ name: c.name, token: c.value })),
    ...issuedElsewhere(request, scope),
  ];
  return all.filter(({ token }, index) => token && all.findIndex((c) => c.token === token) === index);
};

// The phone's cookies for tables OTHER than the one asked about (a few at most), for the "you already have an order
// elsewhere" notice (audit F19). The shared legacy cookie has no table in its name, so it is not one of them.
export function otherTableCookies(request: NextRequest, scope: string): string[] {
  return [...new Set([...otherTableNamed(request, scope).map((c) => c.value), ...issuedElsewhere(request, scope).map((c) => c.token)])];
}

// The table cookie that belongs to the table asked about, the name it was found under (another table's cookie name
// means the party was moved here and the cookie should be named for this table), and whether its session is live.
// A phone can hold several for one table (an earlier visit, an answer that was lost): the one that counts most wins
// (see devicesByTokens).
export async function findTableCookie(request: NextRequest, expectedTableId?: string): Promise<{ token: string; name: string; live: boolean } | undefined> {
  const scope = scopeOf(request, expectedTableId);
  if (scope == null) {
    const legacy = request.cookies.get(TABLE_COOKIE)?.value;
    return legacy ? { token: legacy, name: TABLE_COOKIE, live: true } : undefined;
  }
  if (!uuid.safeParse(scope).success) return undefined;
  const candidates = candidateCookies(request, scope);
  const held = await devicesByTokens(pool, candidates.map((c) => c.token));
  const here = held.find((d) => d.table_id === scope.toLowerCase());
  const cookie = here && candidates.find((c) => hashTableToken(c.token) === here.token_hash);
  return cookie ? { ...cookie, live: here.live } : undefined;
}

/** A cookie named for a table (not the old shared one, and not an issued one) other than this table's. */
export const isAnotherTablesCookie = (name: string, tableId: string): boolean =>
  OTHER_TABLE_COOKIE.test(name) && name.toLowerCase() !== `${TABLE_COOKIE}_${tableId}`.toLowerCase();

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
  // (a token issued for this table is the same proof, for a phone whose answer never arrived)
  for (const token of [...issuedTokens(request, scope).reverse(), request.cookies.get(`${TABLE_COOKIE}_${scope}`)?.value]) {
    if (!token) continue;
    const moved = await readMovedTable(token, scope);
    if (moved) return { ...moved, cookieToken: token };
  }
  return null;
}

export function reply(body: unknown, status = 200, setCookie?: string, tableId?: string): NextResponse {
  const response = NextResponse.json(body, { status, headers: NO_STORE });
  if (setCookie) {
    response.cookies.set(tableId ? `${TABLE_COOKIE}_${tableId}` : TABLE_COOKIE, setCookie, cookieOptions());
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

// Gives the phone the token its next start or join will use. Nothing is created, so a lost answer here costs
// nothing. An unused token is given again (the oldest one, so tabs that hold several ask with the same one);
// otherwise a new one, under a new name. This answer never touches another cookie: it can arrive late, after the
// phone has started or joined with what it already holds.
export async function prepareIdentity(request: NextRequest, tableId: string): Promise<NextResponse> {
  const issued = issuedHere(request, tableId);
  const used = new Set((await devicesByTokens(pool, issued.map((c) => c.token))).map((d) => d.token_hash));
  const unused = issued.find((c) => !used.has(hashTableToken(c.token)));
  const response = reply({ ok: true });
  response.cookies.set(
    unused?.name ?? `${identityPrefix()}${tableId}_${randomBytes(6).toString("hex")}`,
    unused?.token ?? newTableToken(),
    cookieOptions(),
  );
  return response;
}

// The answer to a start or a join. When it succeeds, the table cookie it sets holds the token, so the issued cookie
// with that same token is dropped. No other one is: each may be the only proof of an answer still to arrive.
export function seatedReply(
  request: NextRequest,
  tableId: string,
  result: { ok: boolean; reason?: string } & Record<string, unknown>,
): NextResponse {
  const response = fromResult(result, request.headers.has("X-Table-Id") ? tableId : undefined);
  const stored = result.ok ? issuedHere(request, tableId).find((c) => c.token === result.token) : undefined;
  if (stored) response.cookies.set(stored.name, "", { ...cookieOptions(), maxAge: 0 });
  return response;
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

// The table a QR link names, or nothing when the token cannot exist or the table is not active. Throws when the
// database cannot answer: that is not "no such table".
export async function tableFor(token: string): Promise<{ businessId: string; tableId: string } | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  return resolveTableToken(token);
}

// What every guest route starts with: the table, or the answer to send instead. A table that does not exist is a 404;
// a lookup the database could not answer is the same 503 as any other failure, so the screen keeps what it shows and
// tries again, and a guest is never told a table is gone because of a timeout.
export async function tableOrReply(
  token: string,
): Promise<{ table: { businessId: string; tableId: string } } | { response: NextResponse }> {
  try {
    const table = await tableFor(token);
    return table ? { table } : { response: notFound() };
  } catch (error) {
    return { response: failed(error) };
  }
}

// The admitted member behind a cookie (also the place an expired session is closed, as everywhere).
export const memberOf = (cookieToken: string | undefined) => withTransaction((db) => resolveMember(db, cookieToken));

// Anything unexpected is logged and answered without detail; the screen keeps what it shows.
export function failed(error: unknown): NextResponse {
  console.error("Customer endpoint failed:", error);
  return reply({ ok: false, reason: "unavailable" }, 503);
}
