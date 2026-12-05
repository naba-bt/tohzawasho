// lib/audit/query-cursor.ts
// The opaque cursor of the Activity list: the exact PostgreSQL timestamp as text plus the feed id (docs/plans/audit-logging.md,
// section 8, point 7). Pure, so a URL parser can validate one without a database.
const EXACT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const FEED_ID = /^(a|acct|perm):[0-9a-f-]{1,40}$/i;

export interface Cursor {
  t: string;
  f: string;
}

export const encodeCursor = (c: Cursor): string => Buffer.from(JSON.stringify(c)).toString("base64url");

export function decodeCursor(raw: string): Cursor | null {
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<Cursor>;
    return typeof c.t === "string" && EXACT_TIME.test(c.t) && typeof c.f === "string" && FEED_ID.test(c.f) ? { t: c.t, f: c.f } : null;
  } catch {
    return null;
  }
}
