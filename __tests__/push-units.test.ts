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

  it("announces a batch that is ready to start", () => {
    expect(messageFor(row("batch_ready", "kitchen"))?.title).toBe("A batch is ready");
  });

  it("tells the owner a table would like the bill, with no table and no name", () => {
    const message = messageFor(row("bill", null));
    expect(message).toEqual({ title: "Bill asked for", body: "A table would like the bill.", tag: "bill:k", url: "/owner-dashboard/order" });
    expect(JSON.stringify(message)).not.toMatch(/\d/);
  });

  it("is silent for a kind that is not pushed", () => {
    expect(messageFor(row("something_new", null))).toBeNull();
  });

  it("never holds a name, a dish or a table", () => {
    const message = JSON.stringify(messageFor(row("new_lines", "kitchen")));
    expect(message).not.toMatch(/table|momo|name/i);
  });
});
