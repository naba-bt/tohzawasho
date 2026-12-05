import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The daily housekeeping of the tick (migration 031; plan 14.8) against a REAL Postgres: whether a daily job is due
// is decided in SQL, so exactly one caller runs it per day however many ask at once, a failing job gives its claim
// back, and the sign-in data that nothing used to clear (expired sessions, old throttling rows, used and expired
// reset tokens) is removed while everything still in use stays. Runs only with TEST_DATABASE_ADMIN_URL
// (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const USER = "11111111-0000-0000-0000-0000000000aa";

suite("daily housekeeping (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let housekeeping: typeof import("@/lib/jobs/housekeeping");
  let tick: typeof import("@/lib/jobs/tick");
  let closePool: () => Promise<void>;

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
    const files = readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
    housekeeping = await import("@/lib/jobs/housekeeping");
    tick = await import("@/lib/jobs/tick");
    closePool = (await import("@/lib/db")).pool.end.bind((await import("@/lib/db")).pool);
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  }, 30_000);

  beforeEach(async () => {
    await db.query(`TRUNCATE public.housekeeping_runs, public.sessions, public.auth_attempts, public.password_reset_tokens, public.users CASCADE`);
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'a@example.test', 'x')`, [USER]);
  });

  const count = async (table: string) => (await db.query(`SELECT count(*)::int AS n FROM public.${table}`)).rows[0].n as number;
  const session = (expires: string) =>
    db.query(`INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + $3::interval)`, [USER, randomUUID(), expires]);
  const attempt = (age: string) =>
    db.query(`INSERT INTO public.auth_attempts (kind, key, created_at) VALUES ('login_ip', '1.2.3.4', now() - $1::interval)`, [age]);
  const resetToken = (expires: string, used = false) =>
    db.query(
      `INSERT INTO public.password_reset_tokens (user_id, email, token, otp_code, expires_at, used) VALUES ($1, 'a@example.test', $2, '123456', now() + $3::interval, $4)`,
      [USER, randomUUID(), expires, used],
    );
  async function seedStale() {
    await session("-1 hour"); await session("-3 days"); await session("+1 day"); // two expired, one live
    await attempt("2 days"); await attempt("5 minutes"); // one old, one recent
    await resetToken("-1 minute"); await resetToken("+4 minutes", true); await resetToken("+4 minutes"); // expired, used, valid
  }

  describe("whether a daily job is due", () => {
    it("is due the first time, then not until the interval has passed", async () => {
      expect(await housekeeping.claimHousekeeping("job", "24 hours")).toBe(true);
      expect(await housekeeping.claimHousekeeping("job", "24 hours")).toBe(false);
      await db.query(`UPDATE public.housekeeping_runs SET last_run = now() - interval '23 hours'`);
      expect(await housekeeping.claimHousekeeping("job", "24 hours")).toBe(false);
      await db.query(`UPDATE public.housekeeping_runs SET last_run = now() - interval '25 hours'`);
      expect(await housekeeping.claimHousekeeping("job", "24 hours")).toBe(true);
    });

    it("keeps each job's time on its own", async () => {
      expect(await housekeeping.claimHousekeeping("a", "24 hours")).toBe(true);
      expect(await housekeeping.claimHousekeeping("b", "24 hours")).toBe(true);
      expect(await housekeeping.claimHousekeeping("a", "24 hours")).toBe(false);
    });

    it("lets exactly one of many callers run it, whatever their number", async () => {
      const answers = await Promise.all(Array.from({ length: 12 }, () => housekeeping.claimHousekeeping("race", "24 hours")));
      expect(answers.filter(Boolean)).toHaveLength(1);
    });
  });

  describe("what it clears", () => {
    it("removes expired sessions, old throttling rows and used or expired reset tokens, and keeps what is in use", async () => {
      await seedStale();
      expect(await housekeeping.runAuthCleanup()).toEqual({ sessions: 2, attempts: 1, resetTokens: 2 });
      expect(await count("sessions")).toBe(1);
      expect(await count("auth_attempts")).toBe(1);
      expect(await count("password_reset_tokens")).toBe(1);
      expect((await db.query(`SELECT used FROM public.password_reset_tokens`)).rows).toEqual([{ used: false }]);
    });

    it("has nothing to do on an empty database", async () => {
      expect(await housekeeping.runAuthCleanup()).toEqual({ sessions: 0, attempts: 0, resetTokens: 0 });
    });
  });

  describe("in the tick", () => {
    it("runs the first tick, says what it cleared, and leaves the next ticks alone for a day", async () => {
      await seedStale();
      const first = await tick.runTick();
      expect(first).toMatchObject({ ran: true, housekeeping: { authCleanup: { sessions: 2, attempts: 1, resetTokens: 2 } } });
      await seedStale();
      const second = await tick.runTick();
      expect(second).toMatchObject({ ran: true, housekeeping: { authCleanup: null } });
      // the first tick cleared its stale rows (one live session left); the second seeding added three, and none was touched
      expect(await count("sessions")).toBe(1 + 3);
    });

    it("runs again the next day", async () => {
      await tick.runTick();
      await db.query(`UPDATE public.housekeeping_runs SET last_run = now() - interval '25 hours'`);
      await seedStale();
      expect(await tick.runTick()).toMatchObject({ housekeeping: { authCleanup: { sessions: 2 } } });
    });

    it("two ticks at once clear it once", async () => {
      await seedStale();
      const results = await Promise.all([tick.runTick(), tick.runTick(), tick.runTick()]);
      const ran = results.filter((r) => r.ran && r.housekeeping.authCleanup !== null);
      expect(ran.length).toBeLessThanOrEqual(1);
      expect(await count("sessions")).toBe(1);
    });

    it("gives the claim back when the job fails, so the next tick tries again", async () => {
      await seedStale();
      await db.query(`ALTER TABLE public.password_reset_tokens RENAME TO password_reset_tokens_away`);
      try {
        const failed = await tick.runTick();
        expect(failed).toMatchObject({ ran: true, housekeeping: { authCleanup: null } }); // the tick itself carried on
      } finally {
        await db.query(`ALTER TABLE public.password_reset_tokens_away RENAME TO password_reset_tokens`);
      }
      expect((await db.query(`SELECT last_run < now() - interval '1 year' AS given_back FROM public.housekeeping_runs WHERE job = 'auth_cleanup'`)).rows[0].given_back).toBe(true);
      expect(await tick.runTick()).toMatchObject({ housekeeping: { authCleanup: { resetTokens: 2 } } });
    });
  });

  // The audit log's own daily job (plan section 10): delete what is past its retention, in bounded batches, and keep the daily claim
  // only once nothing expired is left.
  describe("pruning the audit log", () => {
    const insertAt = (at: string, category: "audit" | "security", n = 1) =>
      db.query(`INSERT INTO public.audit_log (at, category, action) SELECT $1::timestamptz, $2, 'signup.approve' FROM generate_series(1, $3)`, [at, category, n]);
    const clear = async () => {
      await db.query(`SELECT set_config('app.audit_prune', 'on', false)`);
      await db.query(`DELETE FROM public.audit_log`);
      await db.query(`SELECT set_config('app.audit_prune', '', false)`);
    };
    const remaining = async () => (await db.query(`SELECT count(*)::int AS n FROM public.audit_log`)).rows[0].n as number;

    it("deletes expired rows of both kinds and never an unexpired one", async () => {
      await clear();
      await insertAt("2020-01-01T00:00:00Z", "audit", 3); // far past 24 months
      await insertAt("2020-01-01T00:00:00Z", "security", 2);
      await insertAt(new Date(Date.now() - 30 * 86_400_000).toISOString(), "audit", 2); // 30 days old: kept
      await insertAt(new Date(Date.now() - 30 * 86_400_000).toISOString(), "security", 1); // inside 90 days: kept
      await insertAt(new Date(Date.now() - 100 * 86_400_000).toISOString(), "security", 1); // past 90 days: goes
      const result = await housekeeping.pruneAuditLog();
      expect(result).toMatchObject({ deleted: 6, backlog: false, oldestExpiredAt: null, overdue: false });
      expect(await remaining()).toBe(3);
    });

    it("works through a backlog in batches, and says so while expired rows remain", async () => {
      await clear();
      await insertAt("2020-01-01T00:00:00Z", "audit", 25);
      // a budget of zero stops after the first batch: 10 deleted, 15 left, and that is a backlog
      const first = await housekeeping.pruneAuditLog({ batch: 10, budgetMs: 0 });
      expect(first).toMatchObject({ deleted: 10, batches: 1, backlog: true, overdue: true });
      expect(first.oldestExpiredAt).not.toBeNull();
      expect(await remaining()).toBe(15);
      // with time, it carries on to the end in one run (two full batches, then a short one)
      const rest = await housekeeping.pruneAuditLog({ batch: 10 });
      expect(rest).toMatchObject({ deleted: 15, batches: 2, backlog: false });
      expect(await remaining()).toBe(0);
    });

    it("keeps the daily claim once drained, gives it back while a backlog remains, and gives it back on failure", async () => {
      await clear();
      await insertAt("2020-01-01T00:00:00Z", "audit", 3);
      const done = await housekeeping.runDailyHousekeeping();
      expect(done.auditPrune).toMatchObject({ deleted: 3, backlog: false });
      expect((await housekeeping.runDailyHousekeeping()).auditPrune).toBeNull(); // claimed for the day
      // a failure gives the claim back
      await db.query(`ALTER FUNCTION public.prune_audit_log(integer, integer, integer) RENAME TO prune_audit_log_away`);
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        await db.query(`UPDATE public.housekeeping_runs SET last_run = 'epoch' WHERE job = 'audit_prune'`);
        expect((await housekeeping.runDailyHousekeeping()).auditPrune).toBeNull();
      } finally {
        spy.mockRestore();
        await db.query(`ALTER FUNCTION public.prune_audit_log_away(integer, integer, integer) RENAME TO prune_audit_log`);
      }
      expect((await db.query(`SELECT last_run < now() - interval '1 year' AS given_back FROM public.housekeeping_runs WHERE job = 'audit_prune'`)).rows[0].given_back).toBe(true);
      expect((await housekeeping.runDailyHousekeeping()).auditPrune).toMatchObject({ deleted: 0, backlog: false });
    });

    it("restores the bypass flag, so a later delete in the same session is still refused", async () => {
      await clear();
      await insertAt("2020-01-01T00:00:00Z", "audit", 1);
      await insertAt(new Date().toISOString(), "audit", 1);
      await housekeeping.pruneAuditLog();
      await expect(db.query(`DELETE FROM public.audit_log`)).rejects.toThrow(/append-only/);
    });
  });

  describe("how it ships", () => {
    it("can be applied again without harm", async () => {
      await housekeeping.claimHousekeeping("job", "24 hours");
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "031_housekeeping.sql"), "utf8"));
      expect(await count("housekeeping_runs")).toBe(1);
      expect(await housekeeping.claimHousekeeping("job", "24 hours")).toBe(false);
    });
  });
});
