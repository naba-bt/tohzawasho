import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The audit_log table, the prune function and the audit_feed view against a REAL Postgres (docs/plans/audit-logging.md,
// test 3). Runs with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ = "22222222-0000-0000-0000-00000000000a";
const USER = "11111111-0000-0000-0000-0000000000a1";
const ctx = { actorId: USER, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ, requestId: "req-12345678", ip: "203.0.113.9", userAgent: "ua" };

suite("audit log (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let record: typeof import("@/lib/audit/record");

  beforeAll(async () => {
    dbName = `tzs_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env.DATABASE_URL = url.toString();
    db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const dir = path.join(process.cwd(), "db", "local");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files) await db.query(readFileSync(path.join(dir, file), "utf8"));
    record = await import("@/lib/audit/record");
    const { pool } = await import("@/lib/db");
    closePool = pool.end.bind(pool);
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await db.query(`SELECT set_config('app.audit_prune', 'on', false)`);
    await db.query(`DELETE FROM public.audit_log`);
    await db.query(`SELECT set_config('app.audit_prune', '', false)`);
    await db.query(`DELETE FROM public.account_audit_log`);
    await db.query(`DELETE FROM public.permission_audit_log`);
  });

  const rows = async () => (await db.query(`SELECT * FROM public.audit_log ORDER BY id`)).rows;
  // Backdated rows go in through a prune-flagged session only to set `at`; INSERT itself is always allowed.
  const insertAt = (at: string, category: "audit" | "security", n = 1) =>
    db.query(
      `INSERT INTO public.audit_log (at, category, action) SELECT $1::timestamptz, $2, 'signup.approve' FROM generate_series(1, $3)`,
      [at, category, n],
    );

  describe("append-only", () => {
    it("accepts inserts", async () => {
      expect(await record.recordAudit(db, ctx, { action: "restaurant.suspend", detail: { reason: "unpaid" } })).toBe(true);
      expect(await rows()).toMatchObject([{ action: "restaurant.suspend", category: "audit", outcome: "success", business_id: BIZ, ip: null }]);
    });

    it("refuses UPDATE, DELETE and TRUNCATE", async () => {
      await record.recordAudit(db, ctx, { action: "restaurant.suspend" });
      await expect(db.query(`UPDATE public.audit_log SET action = 'x'`)).rejects.toThrow(/append-only/);
      await expect(db.query(`DELETE FROM public.audit_log`)).rejects.toThrow(/append-only/);
      await expect(db.query(`TRUNCATE public.audit_log`)).rejects.toThrow(/append-only/);
      expect(await rows()).toHaveLength(1);
    });

    it("is not unlocked by a session that merely wrote a different value for the flag", async () => {
      await record.recordAudit(db, ctx, { action: "restaurant.suspend" });
      await db.query(`SELECT set_config('app.audit_prune', 'off', false)`);
      await expect(db.query(`DELETE FROM public.audit_log`)).rejects.toThrow(/append-only/);
      await db.query(`SELECT set_config('app.audit_prune', '', false)`);
    });

    it("refuses network metadata on an audit row, and allows it on a security row", async () => {
      await expect(
        db.query(`INSERT INTO public.audit_log (category, action, ip) VALUES ('audit', 'signup.approve', '1.2.3.4')`),
      ).rejects.toThrow(/network_only_on_security/);
      await record.recordAudit(db, ctx, { action: "auth.login.failure" });
      expect(await rows()).toMatchObject([{ category: "security", ip: "203.0.113.9", user_agent: "ua" }]);
    });

    it("refuses an unknown category or outcome", async () => {
      await expect(db.query(`INSERT INTO public.audit_log (category, action) VALUES ('other', 'x')`)).rejects.toThrow();
      await expect(db.query(`INSERT INTO public.audit_log (category, action, outcome) VALUES ('audit', 'x', 'maybe')`)).rejects.toThrow();
    });
  });

  describe("prune_audit_log", () => {
    it("deletes only rows past their retention, by category", async () => {
      await insertAt("2020-01-01T00:00:00Z", "audit");          // far older than 24 months
      await insertAt("2020-01-01T00:00:00Z", "security");       // far older than 90 days
      await insertAt(new Date(Date.now() - 30 * 86400_000).toISOString(), "audit");     // recent
      await insertAt(new Date(Date.now() - 30 * 86400_000).toISOString(), "security");  // recent (30 < 90 days)
      await insertAt(new Date(Date.now() - 400 * 86400_000).toISOString(), "audit");    // 13 months: audit keeps it
      await insertAt(new Date(Date.now() - 120 * 86400_000).toISOString(), "security"); // 4 months: security drops it
      const { rows: [r] } = await db.query(`SELECT public.prune_audit_log(24, 90, 5000) AS n`);
      expect(r.n).toBe(3);
      const left = await rows();
      expect(left).toHaveLength(3);
    });

    it("restores the bypass flag, so a later delete in the same session is refused again", async () => {
      await insertAt("2020-01-01T00:00:00Z", "audit");
      await insertAt(new Date().toISOString(), "audit");
      await db.query(`BEGIN`);
      await db.query(`SELECT public.prune_audit_log(24, 90, 10)`);
      await expect(db.query(`DELETE FROM public.audit_log`)).rejects.toThrow(/append-only/);
      await db.query(`ROLLBACK`);
    });

    it("works through a backlog in batches", async () => {
      await insertAt("2020-01-01T00:00:00Z", "audit", 12_000);
      await insertAt(new Date().toISOString(), "audit", 3);
      let total = 0;
      let batches = 0;
      for (;;) {
        const { rows: [r] } = await db.query(`SELECT public.prune_audit_log(24, 90, 5000) AS n`);
        if (r.n === 0) break;
        total += r.n;
        batches++;
        expect(r.n).toBeLessThanOrEqual(5000);
      }
      expect([total, batches]).toEqual([12_000, 3]);
      expect(await rows()).toHaveLength(3);
    });

    it("refuses nonsense arguments", async () => {
      for (const args of ["0, 90, 10", "24, 0, 10", "24, 90, 0", "NULL, 90, 10", "-1, 90, 10"]) {
        await expect(db.query(`SELECT public.prune_audit_log(${args})`), args).rejects.toThrow(/positive/);
      }
    });
  });

  describe("transactions", () => {
    it("rolls the audit row back with the change, and keeps it with a commit", async () => {
      await db.query(`BEGIN`);
      await record.recordAudit(db, ctx, { action: "restaurant.suspend" });
      await db.query(`ROLLBACK`);
      expect(await rows()).toHaveLength(0);
      await db.query(`BEGIN`);
      await record.recordAudit(db, ctx, { action: "restaurant.suspend" });
      await db.query(`COMMIT`);
      expect(await rows()).toHaveLength(1);
    });

    it("fails the change when the audit write fails", async () => {
      await db.query(`BEGIN`);
      await expect(record.recordAudit(db, ctx, { action: "not.registered" })).rejects.toThrow(/refused/);
      await db.query(`ROLLBACK`);
      expect(await rows()).toHaveLength(0);
    });
  });

  describe("derived event ids and replay", () => {
    it("keeps one row for a repeated derived event", async () => {
      const eventId = record.derivedEventId("access.denied", ["u", "billing:manage", record.minuteBucket()]);
      expect(await record.recordAudit(db, ctx, { action: "access.denied", eventId })).toBe(true);
      expect(await record.recordAudit(db, ctx, { action: "access.denied", eventId })).toBe(false);
      expect(await rows()).toHaveLength(1);
    });

    it("replays a captured line once, with its original time, and skips an expired or invalid one", async () => {
      const captured: unknown[] = [];
      const { buildEnvelope } = await import("@/lib/audit/envelope");
      const fresh = buildEnvelope(ctx, { action: "menu.item.update", at: new Date(Date.now() - 3600_000) });
      const old = buildEnvelope(ctx, { action: "menu.item.update", at: "2019-01-01T00:00:00Z", eventId: "aaaaaaaa-0000-4000-8000-000000000001" });
      captured.push(JSON.parse(JSON.stringify(fresh)), JSON.parse(JSON.stringify(old)));
      expect(await record.replayAuditEnvelope(db, captured[0])).toBe("inserted");
      expect(await record.replayAuditEnvelope(db, captured[0])).toBe("duplicate");
      expect(await record.replayAuditEnvelope(db, captured[1])).toBe("expired");
      expect(await record.replayAuditEnvelope(db, { v: 1, action: "nope", eventId: "x" })).toBe("rejected");
      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(new Date(stored[0].at).toISOString()).toBe(fresh.at);
    });

    it("recordAuditAfter writes through the pool, and logs the envelope instead of throwing when the write fails", async () => {
      const tasks: Array<() => Promise<void>> = [];
      record.recordAuditAfter(ctx, { action: "menu.item.update" }, (t) => tasks.push(t));
      expect(await rows()).toHaveLength(0); // nothing before the scheduler runs
      await tasks[0]();
      expect(await rows()).toHaveLength(1);

      const logged: string[] = [];
      const original = console.error;
      console.error = (m: string) => logged.push(String(m));
      try {
        await db.query(`ALTER TABLE public.audit_log RENAME TO audit_log_away`);
        try {
          record.recordAuditAfter(ctx, { action: "menu.item.update", changes: { price: { from: 1, to: 2 } } }, (t) => tasks.push(t));
          await expect(tasks[1]()).resolves.toBeUndefined();
        } finally {
          await db.query(`ALTER TABLE public.audit_log_away RENAME TO audit_log`);
        }
      } finally {
        console.error = original;
      }
      expect(logged.some((l) => l.includes("audit_write_failed") && l.includes("menu.item.update"))).toBe(true);
    });
  });

  describe("the fallback line for a failed write", () => {
    it("carries no client address or user agent for a security event, and replays without them", async () => {
      const securityCtx = { ...ctx, ip: "203.0.113.9", userAgent: "TestBrowser/1.0" };
      const { buildEnvelope } = await import("@/lib/audit/envelope");
      const envelope = buildEnvelope(securityCtx, { action: "auth.login.failure", at: new Date(Date.now() - 3600_000) });
      expect(envelope.ip).toBe("203.0.113.9"); // the row itself does keep it
      const line = record.fallbackLine(envelope);
      expect(line).not.toContain("203.0.113.9");
      expect(line).not.toContain("TestBrowser");
      const parsed = JSON.parse(line).audit_write_failed;
      expect(parsed).toMatchObject({ action: "auth.login.failure", category: "security", ip: null, userAgent: null, eventId: envelope.eventId, at: envelope.at });

      expect(await record.replayAuditEnvelope(db, parsed)).toBe("inserted");
      expect(await record.replayAuditEnvelope(db, parsed)).toBe("duplicate");
      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ action: "auth.login.failure", category: "security", ip: null, user_agent: null });
    });
  });

  describe("audit_feed", () => {
    const acct = (action: string, extra: { from?: string; to?: string } = {}) =>
      db.query(
        `INSERT INTO public.account_audit_log (actor_id, actor_role, action, target_id, target_label, business_id, from_role, to_role)
         VALUES ($1, 'restaurant-owner', $2, gen_random_uuid(), 'Dorji', $3, $4, $5)`,
        [USER, action, BIZ, extra.from ?? null, extra.to ?? null],
      );

    it("maps every legacy account action to its canonical name", async () => {
      const expected: Record<string, [string, string]> = {
        create: ["account.create", "audit"],
        remove: ["account.remove", "audit"],
        role_change: ["account.role.change", "audit"],
        employer_change: ["account.employer.change", "audit"],
        password_reset: ["account.password.reset", "audit"],
        username_change: ["account.username.change", "audit"],
        invite_create: ["invite.create", "audit"],
        invite_resend: ["invite.resend", "audit"],
        invite_revoke: ["invite.revoke", "audit"],
        recovery: ["auth.recovery", "security"],
      };
      for (const action of Object.keys(expected)) await acct(action);
      const { rows: feed } = await db.query(`SELECT action, category, feed_id FROM public.audit_feed WHERE feed_id LIKE 'acct:%'`);
      expect(feed).toHaveLength(Object.keys(expected).length);
      const { eventDef } = await import("@/lib/audit/events");
      for (const row of feed) {
        expect(eventDef(row.action), row.action).not.toBeNull(); // every mapped name is registered
        expect(eventDef(row.action)?.category).toBe(row.category);
      }
      expect(feed.map((r) => r.action).sort()).toEqual(Object.values(expected).map(([a]) => a).sort());
      expect(feed.map((r) => r.action)).not.toContain("legacy.unmapped");
    });

    it("carries the role change, labels and permission grants across", async () => {
      await acct("role_change", { from: "waiter", to: "kitchen" });
      await db.query(`INSERT INTO public.permission_audit_log (actor_id, actor_role, business_id, role, permission, granted) VALUES ($1, 'restaurant-owner', $2, 'waiter', 'table:manage', true), ($1, 'restaurant-owner', $2, 'waiter', 'table:manage', false)`, [USER, BIZ]);
      const { rows: feed } = await db.query(`SELECT * FROM public.audit_feed ORDER BY feed_id`);
      const role = feed.find((r) => r.action === "account.role.change");
      expect(role).toMatchObject({ target_type: "user", target_label: "Dorji", changes: { role: { from: "waiter", to: "kitchen" } }, ip: null, actor_label: null });
      const perms = feed.filter((r) => r.feed_id.startsWith("perm:")).map((r) => r.action).sort();
      expect(perms).toEqual(["permission.grant", "permission.revoke"]);
      expect(feed.find((r) => r.action === "permission.grant")).toMatchObject({ detail: { role: "waiter", permission: "table:manage" }, target_id: "table:manage" });
    });

    it("shows new and legacy rows together, with distinct feed ids", async () => {
      await record.recordAudit(db, ctx, { action: "restaurant.suspend" });
      await acct("create");
      const { rows: feed } = await db.query(`SELECT feed_id FROM public.audit_feed`);
      expect(new Set(feed.map((r) => r.feed_id)).size).toBe(2);
      expect(feed.map((r) => r.feed_id.split(":")[0]).sort()).toEqual(["a", "acct"]);
    });
  });

  it("can run the migration a second time", async () => {
    const sql = readFileSync(path.join(process.cwd(), "db", "local", "057_audit_log.sql"), "utf8");
    await db.query(sql);
    await record.recordAudit(db, ctx, { action: "restaurant.suspend" });
    expect(await rows()).toHaveLength(1);
  });
});
