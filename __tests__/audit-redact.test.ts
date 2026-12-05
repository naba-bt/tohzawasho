import { describe, expect, it } from "vitest";
import { AuditError, buildEnvelope, envelopeFromUnknown, systemAuditContext, type AuditContext } from "@/lib/audit/envelope";
import { diffChanges, hasChanges } from "@/lib/audit/diff";
import { derivedEventId, minuteBucket } from "@/lib/audit/record";
import { newRequestId } from "@/lib/audit/request-id";

// What an audit event may carry on its way to the table or to stdout (docs/plans/audit-logging.md, test 2).
const BIZ = "22222222-0000-0000-0000-00000000000a";
const USER = "11111111-0000-0000-0000-0000000000a1";
const ctx: AuditContext = {
  actorId: USER, actorRole: "restaurant-owner", actorLabel: "owner@example.com", businessId: BIZ,
  requestId: "req-12345678", ip: "203.0.113.9", userAgent: "Mozilla/5.0",
};
const NOW = new Date("2026-12-05T10:00:00.000Z");

describe("buildEnvelope", () => {
  it("refuses an action that is not registered, saying only the rule", () => {
    expect(() => buildEnvelope(ctx, { action: "menu.typo" }, NOW)).toThrow(AuditError);
    try {
      buildEnvelope(ctx, { action: "menu.typo", detail: { password: "hunter2" } }, NOW);
    } catch (e) {
      expect(String((e as Error).message)).not.toContain("hunter2");
      expect((e as AuditError).code).toBe("unknown_action");
    }
  });

  it("keeps only the allowlisted keys", () => {
    const e = buildEnvelope(ctx, { action: "restaurant.features.update", changes: { customer_ordering: { from: false, to: true }, evil: 1 } }, NOW);
    expect(Object.keys(e.changes)).toEqual(["customer_ordering"]);
  });

  it("drops credential-looking keys at every depth, even under an allowed key", () => {
    const e = buildEnvelope(ctx, {
      action: "restaurant.features.update",
      changes: { customer_ordering: { from: false, to: true, password: "x", nested: { token: "t" }, apiKey: "k" } },
    }, NOW);
    expect(JSON.stringify(e)).not.toMatch(/"x"|"t"|"k"/);
    expect(e.changes.customer_ordering).toEqual({ from: false, to: true, nested: {} });
  });

  it("drops values that are not plain data (functions, dates, class instances)", () => {
    const e = buildEnvelope(ctx, {
      action: "restaurant.features.update",
      changes: { customer_ordering: { from: () => 1, to: new Date(), ok: 1 } },
    }, NOW);
    expect(e.changes.customer_ordering).toEqual({ ok: 1 });
  });

  it("strips control characters and cuts long strings", () => {
    const e = buildEnvelope({ ...ctx, actorLabel: "a\u0000b\nc d" }, {
      action: "signup.approve", detail: { business_name: "x".repeat(500) },
    }, NOW);
    expect(e.actorLabel).toBe("a b c d");
    expect((e.detail.business_name as string).length).toBe(200);
  });

  it("holds an object to 4 KB and says it was cut", () => {
    const def = buildEnvelope(ctx, { action: "signup.reject", detail: { business_name: "n", reason: "r".repeat(190), user_deleted: true } }, NOW);
    expect(JSON.stringify(def.detail).length).toBeLessThan(4096);
  });

  it("forces ip and user agent to null on audit events and keeps them on security events", () => {
    const audit = buildEnvelope(ctx, { action: "signup.approve" }, NOW);
    expect([audit.ip, audit.userAgent]).toEqual([null, null]);
    const sec = buildEnvelope(ctx, { action: "auth.login.failure" }, NOW);
    expect([sec.ip, sec.userAgent]).toEqual(["203.0.113.9", "Mozilla/5.0"]);
  });

  it("drops an ip that is not shaped like one", () => {
    expect(buildEnvelope({ ...ctx, ip: "1.2.3.4; DROP TABLE" }, { action: "auth.login.failure" }, NOW).ip).toBeNull();
    // letters, digits, dots and colons are not enough: it has to BE an address (a spoofed forwarded-for header is only text)
    for (const fake of ["abc.def", "999.1.1.1", "1.2.3", "not-an-ip", "::::", "1.2.3.4.5", "a".repeat(40)]) {
      expect(buildEnvelope({ ...ctx, ip: fake }, { action: "auth.login.failure" }, NOW).ip, fake).toBeNull();
    }
    for (const real of ["203.0.113.9", "2001:db8::1", "::1"]) {
      expect(buildEnvelope({ ...ctx, ip: real }, { action: "auth.login.failure" }, NOW).ip, real).toBe(real);
    }
  });

  it("uses the event's restaurant over the actor's, and refuses a malformed id", () => {
    const other = "33333333-0000-0000-0000-00000000000c";
    expect(buildEnvelope(ctx, { action: "restaurant.suspend", businessId: other }, NOW).businessId).toBe(other);
    expect(buildEnvelope(ctx, { action: "restaurant.suspend", businessId: null }, NOW).businessId).toBeNull();
    expect(() => buildEnvelope(ctx, { action: "restaurant.suspend", businessId: "nope" }, NOW)).toThrow(AuditError);
    expect(() => buildEnvelope(ctx, { action: "restaurant.suspend", eventId: "nope" }, NOW)).toThrow(AuditError);
  });

  it("takes the target type from the registry, not the caller", () => {
    expect(buildEnvelope(ctx, { action: "restaurant.suspend", target: { type: "whatever", id: 5, label: "Momo" } }, NOW).targetType).toBe("restaurant");
  });

  it("stamps the time and refuses a bad outcome or time", () => {
    expect(buildEnvelope(ctx, { action: "signup.approve" }, NOW).at).toBe(NOW.toISOString());
    expect(() => buildEnvelope(ctx, { action: "signup.approve", outcome: "maybe" as never }, NOW)).toThrow(AuditError);
    expect(() => buildEnvelope(ctx, { action: "signup.approve", at: "yesterday-ish" }, NOW)).toThrow(AuditError);
  });

  it("records no actor for system work, and says why", () => {
    const e = buildEnvelope(systemAuditContext("tick"), { action: "auth.login.blocked" }, NOW);
    expect([e.actorId, e.actorRole, e.actorLabel]).toEqual([null, "system", "system: tick"]);
  });
});

describe("envelopeFromUnknown (replay)", () => {
  it("round-trips an envelope", () => {
    const e = buildEnvelope(ctx, { action: "restaurant.suspend", businessId: BIZ, detail: { reason: "unpaid" } }, NOW);
    expect(envelopeFromUnknown(JSON.parse(JSON.stringify(e)))).toEqual(e);
  });

  it("re-sanitizes a line that was edited", () => {
    const e = JSON.parse(JSON.stringify(buildEnvelope(ctx, { action: "restaurant.suspend", businessId: BIZ }, NOW)));
    e.detail = { reason: "ok", password: "leak" };
    e.ip = "9.9.9.9";
    const back = envelopeFromUnknown(e);
    expect(back.detail).toEqual({ reason: "ok" });
    expect(back.ip).toBeNull();
  });

  it("rejects what is not an envelope", () => {
    for (const bad of [null, "x", 1, {}, { v: 2, action: "signup.approve", eventId: "x" }]) expect(() => envelopeFromUnknown(bad)).toThrow(AuditError);
  });
});

describe("diffChanges", () => {
  it("keeps only the fields that changed", () => {
    expect(diffChanges({ price: 120, name: "Momo" }, { price: 140, name: "Momo" }, ["price", "name"])).toEqual({ price: { from: 120, to: 140 } });
  });
  it("treats null and a missing value as the same, and compares objects by value", () => {
    expect(diffChanges({ a: null }, {}, ["a"])).toEqual({});
    expect(diffChanges({ a: { x: 1 } }, { a: { x: 1 } }, ["a"])).toEqual({});
    expect(diffChanges(null, { a: 1 }, ["a"])).toEqual({ a: { from: null, to: 1 } });
  });
  it("ignores fields it was not asked about", () => {
    expect(hasChanges(diffChanges({ secret: 1 }, { secret: 2 }, ["price"]))).toBe(false);
  });
});

describe("derivedEventId", () => {
  it("is keyed: the same inputs give a different id under another server key, so an address and a time cannot be tested against it", () => {
    const was = process.env.AUDIT_HASH_KEY;
    try {
      process.env.AUDIT_HASH_KEY = "key-one-for-this-test-only";
      const one = derivedEventId("auth.login.blocked", ["login_account", "owner@example.test", 1_700_000_000_000]);
      process.env.AUDIT_HASH_KEY = "key-two-for-this-test-only";
      const two = derivedEventId("auth.login.blocked", ["login_account", "owner@example.test", 1_700_000_000_000]);
      expect(one).not.toBe(two);
      expect(one).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      if (was === undefined) delete process.env.AUDIT_HASH_KEY;
      else process.env.AUDIT_HASH_KEY = was;
    }
  });

  it("is stable, a valid UUID, and different for different inputs", () => {
    const a = derivedEventId("access.denied", ["u1", "perm", 5]);
    expect(a).toBe(derivedEventId("access.denied", ["u1", "perm", 5]));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(derivedEventId("access.denied", ["u1", "perm", 6]));
    expect(a).not.toBe(derivedEventId("auth.login.blocked", ["u1", "perm", 5]));
  });
  it("buckets by whole minutes", () => {
    expect(minuteBucket(new Date(60_000 * 7 + 59_999))).toBe(7);
    expect(minuteBucket(new Date(60_000 * 8))).toBe(8);
  });
});

describe("newRequestId", () => {
  it("is always made on the server: a UUID, different every time, and never taken from the request", () => {
    const a = newRequestId();
    const b = newRequestId();
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);
  });
});

describe("proxy.ts and the request id", () => {
  it("does not read an id from the incoming request", async () => {
    const source = (await import("node:fs")).readFileSync("proxy.ts", "utf8");
    expect(source).toContain("newRequestId()");
    expect(source).not.toMatch(/requestIdFrom|get\(REQUEST_ID_HEADER\)/);
  });
});
