// lib/auth/origin.ts
// CSRF protection for the JSON routes that change things for a signed-in user (the session cookie is SameSite=Lax,
// which already keeps it off cross-site POSTs; this is the second, independent check). A browser always sends an
// Origin header on a POST, and a page on another site cannot forge it. The request is accepted only when that Origin is
// this site: the public address in NEXT_PUBLIC_APP_URL, or the host the request came to. A request with no Origin
// (a script, not a browser) is refused: such callers can add the header.

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  let given: URL;
  try {
    given = new URL(origin);
  } catch {
    return false;
  }
  if (given.protocol !== "https:" && given.protocol !== "http:") return false;
  const allowed = new Set<string>();
  const host = request.headers.get("host");
  if (host) allowed.add(host.toLowerCase());
  try {
    if (process.env.NEXT_PUBLIC_APP_URL) allowed.add(new URL(process.env.NEXT_PUBLIC_APP_URL).host.toLowerCase());
  } catch {
    // an unreadable setting adds nothing
  }
  return allowed.has(given.host.toLowerCase());
}
