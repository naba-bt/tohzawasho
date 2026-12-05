import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, AUDIT_EVENTS, AUDIT_GROUPS, actionsOf, eventDef, isAuditAction, type EventDef } from "@/lib/audit/events";
import { SECRET_KEY } from "@/lib/audit/envelope";
import { PERMISSION_ROLES } from "@/lib/auth/permissions";

// The registry is the allowlist for what can be recorded and shown (docs/plans/audit-logging.md, test 1).
const events = Object.entries(AUDIT_EVENTS) as [string, EventDef][];

// Names that look like credentials to SECRET_KEY but are plain identifiers.
const SECRET_LOOKING_OK = new Set<string>(["session_id"]);

describe("audit event registry", () => {
  it("names every event in lowercase dotted form, once", () => {
    for (const [name] of events) expect(name, name).toMatch(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9_-]*)+$/);
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
  });

  it("gives every event a category, a template, and a group when it is an audit event", () => {
    for (const [name, d] of events) {
      expect(["audit", "security"], name).toContain(d.category);
      expect(d.template.trim().length, name).toBeGreaterThan(5);
      if (d.category === "audit") expect(Object.keys(AUDIT_GROUPS), name).toContain(d.group);
      else expect(d.group, name).toBeNull();
    }
  });

  it("only uses template tokens that name an allowed key", () => {
    const problems: string[] = [];
    for (const [name, d] of events) {
      for (const [, token] of d.template.matchAll(/\{([^}]+)\}/g)) {
        const [head, key] = token.split(".");
        if (token === "target") continue;
        if (head === "changes" && d.changes?.includes(key)) continue;
        if (head === "detail" && d.detail?.includes(key)) continue;
        problems.push(`${name}: {${token}}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("keeps credential-looking names out of the allowlists", () => {
    const problems: string[] = [];
    for (const [name, d] of events) {
      for (const key of [...(d.changes ?? []), ...(d.detail ?? [])]) {
        if (SECRET_KEY.test(key) && !SECRET_LOOKING_OK.has(key)) problems.push(`${name}: ${key}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("makes a security event visible to nobody but the security log's readers", () => {
    for (const [name, d] of events) {
      if (d.category === "security") {
        expect(d.platformAdmin, name).toBeUndefined();
        expect(d.adminSeeWith, name).toBeUndefined();
      } else {
        expect(d.ownerSecurity, name).toBeUndefined();
      }
    }
  });

  it("only gates admin visibility on permissions that exist", () => {
    const known = Object.keys(PERMISSION_ROLES);
    for (const [name, d] of events) if (d.adminSeeWith) expect(known, name).toContain(d.adminSeeWith);
  });

  it("has exactly the three platform-admin-visible decisions", () => {
    expect(events.filter(([, d]) => d.platformAdmin).map(([n]) => n).sort()).toEqual(["restaurant.features.update", "signup.approve", "signup.reject"]);
  });

  it("registers the billing names other code will refer to, and the legacy ones the feed view maps to", () => {
    for (const name of [
      "payment.record", "payment.update", "payment.refund", "order.cancel", "order.update", "permission.grant", "permission.revoke",
      "account.create", "account.remove", "account.username.change", "account.password.reset", "account.role.change", "auth.recovery",
      "auth.login.success", "auth.login.failure", "auth.login.blocked", "access.denied",
    ]) expect(isAuditAction(name), name).toBe(true);
  });

  it("looks events up safely", () => {
    expect(eventDef("constructor")).toBeNull();
    expect(eventDef("__proto__")).toBeNull();
    expect(isAuditAction("toString")).toBe(false);
    expect(eventDef("payment.record")?.category).toBe("audit");
  });

  it("splits actions by category and group", () => {
    expect(actionsOf("security").every((a) => eventDef(a)?.category === "security")).toBe(true);
    expect(actionsOf("audit", "money").every((a) => eventDef(a)?.group === "money")).toBe(true);
    expect(actionsOf("audit").length + actionsOf("security").length).toBe(AUDIT_ACTIONS.length);
  });
});
