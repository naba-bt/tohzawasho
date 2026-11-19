// Which push services a subscription may point at (a security rule, not a courtesy).
//
// The server later POSTs to the subscription's endpoint, and the endpoint comes from a signed-in user's browser,
// so an unchecked one would let any staff login make the server call any address it can reach (the database
// host, the app itself, a cloud metadata address). Browsers only ever give out the endpoints of their own push
// service, so a short list of those is enough, and anything else is refused when it is saved and again when it
// is sent to.
//
//   Chrome, Edge, Brave, Opera, Samsung   fcm.googleapis.com
//   Firefox                               updates.push.services.mozilla.com (and push.services.mozilla.com)
//   Safari and iOS home screen apps       web.push.apple.com
//   Edge on Windows (older)               *.notify.windows.com
const EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  "web.push.apple.com",
]);
const SUFFIXES = [".notify.windows.com", ".push.apple.com"];

export function isKnownPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  return EXACT_HOSTS.has(host) || SUFFIXES.some((s) => host.endsWith(s));
}
