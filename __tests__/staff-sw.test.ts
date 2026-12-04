import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { isIos, urlBase64ToBytes } from "@/lib/push/client";

// The staff service worker (plan 10, phase 8b) is a plain script the browser runs on its own. It is loaded here
// with a stand-in for the worker's global scope, and each event is fired by hand.

type Listener = (event: unknown) => void;

type FakeWindow = { url: string; focus: () => Promise<void>; postMessage?: (m: unknown) => void; navigate?: (url: string) => Promise<unknown> };

function loadWorker(windows: FakeWindow[] = []) {
  const listeners: Record<string, Listener> = {};
  const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
  const opened: string[] = [];
  const self = {
    addEventListener: (type: string, fn: Listener) => (listeners[type] = fn),
    skipWaiting: vi.fn(),
    clients: {
      claim: vi.fn(() => Promise.resolve()),
      matchAll: vi.fn(() => Promise.resolve(windows)),
      openWindow: vi.fn((url: string) => {
        opened.push(url);
        return Promise.resolve();
      }),
    },
    registration: {
      showNotification: vi.fn((title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
        return Promise.resolve();
      }),
    },
  };
  const code = readFileSync(path.join(process.cwd(), "public", "staff", "sw.js"), "utf8");
  vm.runInNewContext(code, { self, URL, console });
  return { self, listeners, shown, opened };
}

// An event whose waitUntil collects the promise, so the test can wait for what the worker did.
function fire(listeners: Record<string, Listener>, type: string, extra: object = {}) {
  const waits: Promise<unknown>[] = [];
  listeners[type]({ ...extra, waitUntil: (p: Promise<unknown>) => waits.push(p) });
  return Promise.all(waits);
}
const pushOf = (payload: unknown) => ({ data: { json: () => payload } });

describe("the staff service worker", () => {
  it("takes control at once, so a new version does not wait for every tab to close", async () => {
    const { self, listeners } = loadWorker();
    listeners.install({});
    expect(self.skipWaiting).toHaveBeenCalled();
    await fire(listeners, "activate");
    expect(self.clients.claim).toHaveBeenCalled();
  });

  it("shows the message it is sent, with the tag that lets a repeat replace the first", async () => {
    const { listeners, shown } = loadWorker();
    await fire(listeners, "push", pushOf({ title: "New order", body: "A new order for the kitchen.", tag: "new_lines:s:kitchen", url: "/owner-dashboard/order" }));
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe("New order");
    expect(shown[0].options).toMatchObject({ body: "A new order for the kitchen.", tag: "new_lines:s:kitchen", icon: "/staff/icon-192.png" });
  });

  it("shows something for every push, even an empty or broken one (iPhones take the subscription away otherwise)", async () => {
    for (const event of [{}, { data: null }, { data: { json: () => { throw new Error("not json"); } } }, pushOf({ title: 42, body: {} })]) {
      const { listeners, shown } = loadWorker();
      await fire(listeners, "push", event);
      expect(shown, JSON.stringify(event)).toHaveLength(1);
      expect(shown[0].title).toBe("Toh Zawa Sho");
    }
  });

  it("sends a tap to the order screen, and never to an address the message brought from outside", async () => {
    const bad = [
      "https://evil.example/", "//evil.example/", "javascript:alert(1)", "/owner-dashboard/../login", "/owner-dashboard/order?x=1",
      "/owner-dashboard/order?view=requests&x=1", "/owner-dashboard/order?view=requests#x", "/owner-dashboard/order?view=tables",
      "/menu/abc?view=requests", "?view=requests", "/menu/abc", 42, null, undefined,
      // ?view=requests belongs to the Orders page only (#149 review)
      "/owner-dashboard/settings?view=requests", "/owner-dashboard/order/?view=requests", "/owner-dashboard/?view=requests",
    ];
    for (const url of bad) {
      const { listeners, shown } = loadWorker();
      await fire(listeners, "push", pushOf({ title: "t", url }));
      expect(shown[0].options.data, String(url)).toEqual({ url: "/owner-dashboard/order" });
    }
    const { listeners, shown } = loadWorker();
    await fire(listeners, "push", pushOf({ title: "t", url: "/owner-dashboard/order" }));
    expect(shown[0].options.data).toEqual({ url: "/owner-dashboard/order" });
  });

  it("brings an open staff screen to the front on a tap, instead of opening a second one", async () => {
    const focus = vi.fn(() => Promise.resolve());
    const { listeners, opened } = loadWorker([
      { url: "https://tohzawasho.com/menu/abc", focus: vi.fn(() => Promise.resolve()) },
      { url: "https://tohzawasho.com/owner-dashboard/order", focus },
    ]);
    const close = vi.fn();
    await fire(listeners, "notificationclick", { notification: { close, data: { url: "/owner-dashboard/order" } } });
    expect(close).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it("lets a request's tap ask for the Requests tab, the one query allowed", async () => {
    const { listeners, shown } = loadWorker();
    await fire(listeners, "push", pushOf({ title: "t", url: "/owner-dashboard/order?view=requests" }));
    expect(shown[0].options.data).toEqual({ url: "/owner-dashboard/order?view=requests" });
  });

  it("a request tapped while the Orders page is open: brought forward and told to open Requests, not reloaded", async () => {
    const focus = vi.fn(() => Promise.resolve());
    const postMessage = vi.fn();
    const navigate = vi.fn(() => Promise.resolve({}));
    const { listeners, opened } = loadWorker([{ url: "https://tohzawasho.com/owner-dashboard/order", focus, postMessage, navigate }]);
    await fire(listeners, "notificationclick", { notification: { close: vi.fn(), data: { url: "/owner-dashboard/order?view=requests" } } });
    expect(focus).toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith({ type: "tzs:open-requests" });
    expect(navigate).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it("an order or a call tapped while the Orders page is open is not sent to Requests", async () => {
    const postMessage = vi.fn();
    const { listeners } = loadWorker([{ url: "https://tohzawasho.com/owner-dashboard/order", focus: vi.fn(() => Promise.resolve()), postMessage }]);
    await fire(listeners, "notificationclick", { notification: { close: vi.fn(), data: { url: "/owner-dashboard/order" } } });
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("a request tapped while another staff page is open: that window goes to the Requests tab", async () => {
    const navigate = vi.fn(() => Promise.resolve({}));
    const { listeners, opened } = loadWorker([{ url: "https://tohzawasho.com/owner-dashboard", focus: vi.fn(() => Promise.resolve()), navigate }]);
    await fire(listeners, "notificationclick", { notification: { close: vi.fn(), data: { url: "/owner-dashboard/order?view=requests" } } });
    expect(navigate).toHaveBeenCalledWith("/owner-dashboard/order?view=requests");
    expect(opened).toEqual([]);
  });

  it("a request tapped with no staff screen open: a window on the Requests tab", async () => {
    const { listeners, opened } = loadWorker([]);
    await fire(listeners, "notificationclick", { notification: { close: vi.fn(), data: { url: "/owner-dashboard/order?view=requests" } } });
    expect(opened).toEqual(["/owner-dashboard/order?view=requests"]);
  });

  it("opens the order screen on a tap when no staff screen is open", async () => {
    const { listeners, opened } = loadWorker([{ url: "https://tohzawasho.com/menu/abc", focus: vi.fn(() => Promise.resolve()) }]);
    await fire(listeners, "notificationclick", { notification: { close: vi.fn(), data: { url: "/owner-dashboard/order" } } });
    expect(opened).toEqual(["/owner-dashboard/order"]);
  });

  it("has no fetch handler, so it can never serve an old page", () => {
    const { listeners } = loadWorker();
    expect(Object.keys(listeners).sort()).toEqual(["activate", "install", "notificationclick", "push"]);
  });
});

describe("the browser helpers", () => {
  it("turns the public key into the bytes the browser wants", () => {
    // 65 bytes: 0x04 then x and y, as a VAPID public key is
    const bytes = Uint8Array.from([4, ...Array.from({ length: 64 }, (_, i) => i * 3 + 1)]);
    const encoded = Buffer.from(bytes).toString("base64url");
    expect([...urlBase64ToBytes(encoded)]).toEqual([...bytes]);
    expect(urlBase64ToBytes(encoded).length).toBe(65);
  });

  it("recognises an iPhone and an iPad, and not an Android phone", () => {
    expect(isIos("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15")).toBe(true);
    expect(isIos("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15")).toBe(true);
    expect(isIos("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile")).toBe(false);
  });
});
