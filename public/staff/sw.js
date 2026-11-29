// The staff screens' service worker (plan 10, phase 8b). It does one thing: show a notification when the server
// pushes one, and open the order screen when it is tapped. It has no fetch handler and caches nothing, so it can
// never serve an old page.
//
// It is registered with the scope /owner-dashboard/ only (the server sends Service-Worker-Allowed for this file),
// so a customer's menu page is never under it.
//
// EVERY push shows a notification, even when the screen is open. iPhones require it (a push that shows nothing
// gets the subscription taken away), and the notification's tag makes a repeat replace the first instead of
// stacking; `renotify` makes that repeat ring and vibrate again instead of replacing it silently. A request that
// needs an answer (`urgent`) stays on screen until it is tapped or closed. The message never holds a dish or a
// name; a request names its table (lib/push/message.ts).

const SCREEN = "/owner-dashboard/order";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Where a tap goes: only a page of the staff app, never an address the message supplied from outside. The one query
// allowed is the Orders page's ?view=requests (a request's notification opens the Requests tab).
const QUERIES = ["", "?view=requests"];
function target(url) {
  if (typeof url !== "string") return SCREEN;
  const at = url.indexOf("?");
  const path = at < 0 ? url : url.slice(0, at);
  const query = at < 0 ? "" : url.slice(at);
  return /^\/owner-dashboard\/[A-Za-z0-9\-_/]*$/.test(path) && QUERIES.includes(query) ? url : SCREEN;
}
// What a page already open on the Orders page is told, instead of being reloaded: open the Requests tab. The same name
// as OPEN_REQUESTS_EVENT in components/staff/StaffAlerts.tsx, which the Orders page listens for.
const OPEN_REQUESTS = "tzs:open-requests";

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    message = {};
  }
  const tag = typeof message.tag === "string" && message.tag ? message.tag : undefined;
  event.waitUntil(
    self.registration.showNotification(typeof message.title === "string" && message.title ? message.title : "Toh Zawa Sho", {
      body: typeof message.body === "string" ? message.body : "",
      tag,
      // renotify without a tag is an error in some browsers, so only with one.
      renotify: Boolean(tag),
      requireInteraction: message.urgent === true,
      vibrate: [200, 100, 200],
      icon: "/staff/icon-192.png",
      data: { url: target(message.url) },
    }),
  );
});

// A tap brings the staff app forward ON THE PAGE (and tab) the notification is about. An open staff window is reused:
// the one already on that page if there is one, otherwise any staff window, which is taken to the page. Focus first,
// while the tap still counts as the person's own action, then navigate.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = target(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const staff = windows.filter((client) => new URL(client.url).pathname.startsWith("/owner-dashboard"));
      const path = url.split("?")[0];
      const onPage = staff.find((client) => new URL(client.url).pathname === path);
      const client = onPage || staff[0];
      if (!client) {
        await self.clients.openWindow(url);
        return;
      }
      const focused = (await client.focus().catch(() => null)) || client;
      if (onPage) {
        // Already there: a request switches it to the Requests tab, without a reload that would lose what is open.
        if (url.endsWith("?view=requests") && typeof focused.postMessage === "function") focused.postMessage({ type: OPEN_REQUESTS });
        return;
      }
      // navigate() exists only for a window this worker controls (and not in every browser); otherwise open the page
      // in a new window, which the browser may refuse once the tap no longer counts.
      const moved = typeof focused.navigate === "function" ? await focused.navigate(url).catch(() => null) : null;
      if (!moved) await self.clients.openWindow(url).catch(() => null);
    })(),
  );
});
