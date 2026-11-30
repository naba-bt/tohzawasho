import { describe, expect, it } from "vitest";
import { vapidConfig, vapidSubject } from "@/lib/push/config";
import { isKnownPushEndpoint } from "@/lib/push/endpoint";
import { messageFor } from "@/lib/push/message";

describe("push settings", () => {
  it("is off without a key pair, on with one", () => {
    expect(vapidConfig({})).toBeNull();
    expect(vapidConfig({ VAPID_PUBLIC_KEY: "pub" })).toBeNull();
    expect(vapidConfig({ VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv" })).toMatchObject({ publicKey: "pub", privateKey: "priv" });
  });

  it("uses a contact a push service accepts: an explicit one, else the https site, else the support address", () => {
    expect(vapidSubject({ VAPID_SUBJECT: "mailto:ops@example.com" })).toBe("mailto:ops@example.com");
    expect(vapidSubject({ VAPID_SUBJECT: "https://example.com/contact" })).toBe("https://example.com/contact");
    expect(vapidSubject({ VAPID_SUBJECT: "not-a-contact", NEXT_PUBLIC_APP_URL: "https://tohzawasho.com/" })).toBe("https://tohzawasho.com");
    expect(vapidSubject({ NEXT_PUBLIC_APP_URL: "http://1.2.3.4", SUPPORT_EMAIL: "help@example.com" })).toBe("mailto:help@example.com");
    expect(vapidSubject({})).toBe("mailto:support@tohzawasho.com");
  });
});

describe("which push endpoints are allowed", () => {
  it("accepts the endpoints browsers really give out", () => {
    for (const url of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/QWxs",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://api.push.apple.com/3/device/abc",
    ]) expect(isKnownPushEndpoint(url), url).toBe(true);
  });

  it("refuses anything the server could be tricked into calling", () => {
    for (const url of [
      "http://fcm.googleapis.com/fcm/send/abc", // not https
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://db:5432/",
      "https://app:3000/api/internal/tick",
      "https://fcm.googleapis.com.evil.example/x", // a lookalike
      "https://evil.example/fcm.googleapis.com",
      "https://user:pw@fcm.googleapis.com/x", // credentials in the address
      "https://fcm.googleapis.com:8443/x", // another port
      "ftp://fcm.googleapis.com/x",
      "not a url",
      "",
    ]) expect(isKnownPushEndpoint(url), url).toBe(false);
  });
});

describe("what a notification says", () => {
  const row = (kind: string, station: "kitchen" | "bar" | null) => ({ kind, station, dedupe_key: `${kind}:k` });

  it("says only that there is a new order, and for which station", () => {
    expect(messageFor(row("new_lines", "kitchen"))).toEqual({ title: "New order", body: "A new order for the kitchen.", tag: "new_lines:k", url: "/owner-dashboard/order" });
    expect(messageFor(row("new_lines", "bar"))?.body).toBe("A new order for the bar.");
  });

  it("no longer announces a closed batch: bulk groups do not wait for a window (decision of 2026-11-21)", () => {
    expect(messageFor(row("batch_ready", "kitchen"))).toBeNull();
  });

  it("is silent for a kind that is not pushed", () => {
    expect(messageFor(row("something_new", null))).toBeNull();
  });

  it("never holds a name, a dish or a table", () => {
    const message = JSON.stringify(messageFor(row("new_lines", "kitchen")));
    expect(message).not.toMatch(/table|momo|name/i);
  });
});

describe("what a call from a table says (038)", () => {
  it("names the table, stays until answered, and holds no name or dish", () => {
    const message = messageFor({ kind: "waiter_call", station: null, dedupe_key: "waiter_call:c1", payload: { call_id: "c1" } }, { tableNumber: "5" });
    expect(message).toEqual({
      title: "Table 5: Calling a waiter", body: "Someone at the table needs you.", tag: "waiter_call:c1", url: "/owner-dashboard/order", urgent: true,
    });
  });
});

describe("what a request for the owner says (037)", () => {
  const request = (kind: string) => ({ kind: "request", station: null, dedupe_key: "request:r1", payload: { request_kind: kind, request_id: "r1" } });

  it("names the table, uses the Requests tab's words, and opens the Requests tab", () => {
    expect(messageFor(request("first_order"), { tableNumber: "5" })).toEqual({
      title: "Table 5: First order", body: "Waiting for your answer.", tag: "request:r1", url: "/owner-dashboard/order?view=requests", urgent: true,
    });
    expect(messageFor(request("large_order"), { tableNumber: "T2" })?.title).toBe("Table T2: Large order");
    expect(messageFor(request("resume"), { tableNumber: "3" })?.title).toBe("Table 3: Continue the tab");
  });

  it("still says something when the table cannot be read", () => {
    expect(messageFor(request("first_order"))?.title).toBe("A table: First order");
  });

  it("stays on screen until answered; a new order does not", () => {
    expect(messageFor(request("first_order"))?.urgent).toBe(true);
    expect(messageFor({ kind: "new_lines", station: "kitchen", dedupe_key: "new_lines:k" })?.urgent).toBeUndefined();
  });

  it("is silent for a request kind the owner is not pushed for (a join is the captain's)", () => {
    expect(messageFor(request("join"))).toBeNull();
    expect(messageFor({ kind: "request", station: null, dedupe_key: "request:x" })).toBeNull();
  });
});
