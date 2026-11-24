// The staff screens' service worker (plan 10, phase 8b). It does one thing: show a notification when the server
// pushes one, and open the order screen when it is tapped. It has no fetch handler and caches nothing, so it can
// never serve an old page.
//
// It is registered with the scope /owner-dashboard/ only (the server sends Service-Worker-Allowed for this file),
// so a customer's menu page is never under it.
//
// EVERY push shows a notification, even when the screen is open. iPhones require it (a push that shows nothing
// gets the subscription taken away), and the notification's tag makes a repeat replace the first instead of
// stacking. The message is only ever "a new order for the kitchen": no dish, name or table.

const SCREEN = "/owner-dashboard/order";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Where a tap goes: only a page of the staff app, never an address the message supplied from outside.
function target(url) {
  return typeof url === "string" && /^\/owner-dashboard\/[A-Za-z0-9\-_/]*$/.test(url) ? url : SCREEN;
}

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    message = {};
  }
  event.waitUntil(
    self.registration.showNotification(typeof message.title === "string" && message.title ? message.title : "Toh Zawa Sho", {
      body: typeof message.body === "string" ? message.body : "",
      tag: typeof message.tag === "string" ? message.tag : undefined,
      icon: "/staff/icon-192.png",
      data: { url: target(message.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = target(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).pathname.startsWith("/owner-dashboard")) {
          await client.focus();
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
