import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";

// Security events (docs/plans/audit-logging.md, 5.3, 6, 7): sign-ins, refusals, sign-outs, password resets, links. Real Postgres
// (`npm run test:db`). What these pin down: what an unknown identifier leaves behind (a hash prefix, never the text), that a
// lockout is ONE row however many requests meet it, that the public answers did not change, and that the events which change
// an account are written in the same transaction as the change.

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": "198.51.100.9", "user-agent": "vitest-ua" }),
}));
vi.mock("@/lib/email/service", () => ({ sendPasswordResetOtpEmail: vi.fn(async () => ({ success: true })) }));

const SUPER = "11111111-0000-0000-0000-000000000001";
const OWNER = "11111111-0000-0000-0000-0000000000a1";
const OWNER_B = "11111111-0000-0000-0000-0000000000b1";
const PENDING = "11111111-0000-0000-0000-0000000000c1";
const WAITER = "11111111-0000-0000-0000-0000000000a4";
const BIZ = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const PASSWORD = "Password123!";

suite("security events (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let login: typeof import("@/app/api/auth/login/route");
  let logout: typeof import("@/app/api/auth/logout/route");
  let forgot: typeof import("@/app/api/auth/forgot-password/route");
  let resets: typeof import("@/lib/services/password-reset").default;
  let flows: typeof import("@/lib/auth/google/flows");
  let limits: typeof import("@/lib/auth/rate-limit");
  let roles: typeof import("@/lib/auth/roles");
  let security: typeof import("@/lib/audit/security");
  let reauth: typeof import("@/lib/auth/reauth");
  // The server's own (keyed) prefix: tests compare against the function, and a separate test shows it is not a plain hash.
  const sha8 = (text: string) => security.identifierHash(text);
  const plainSha8 = (text: string) => createHash("sha256").update(text.trim().toLowerCase()).digest("hex").slice(0, 8);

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
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort()) await db.query(readFileSync(path.join(dir, file), "utf8"));
    login = await import("@/app/api/auth/login/route");
    logout = await import("@/app/api/auth/logout/route");
    forgot = await import("@/app/api/auth/forgot-password/route");
    resets = (await import("@/lib/services/password-reset")).default;
    flows = await import("@/lib/auth/google/flows");
    limits = await import("@/lib/auth/rate-limit");
    roles = await import("@/lib/auth/roles");
    security = await import("@/lib/audit/security");
    reauth = await import("@/lib/auth/reauth");
    closePool = (await import("@/lib/db")).pool.end.bind((await import("@/lib/db")).pool);
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  });

  const hash = bcrypt.hashSync(PASSWORD, 4);
  const addUser = async (id: string, email: string, role: string, opts: { status?: string; employer?: string | null; username?: string | null } = {}) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, $2, '17000000', $3, $4, false, $5, $6)`,
      [id, email, role, opts.status ?? "approved", opts.employer ?? null, opts.username ?? null],
    );
  };

  beforeEach(async () => {
    jar.clear();
    delete process.env.PASSWORD_LOGIN_ROLES;
    delete process.env.AUDIT_DENIED_ENABLED;
    await db.query(`DROP TRIGGER IF EXISTS refuse_reset_audit ON public.audit_log`);
    await db.query(`SELECT set_config('app.audit_prune', 'on', false)`);
    await db.query(`DELETE FROM public.audit_log`);
    await db.query(`SELECT set_config('app.audit_prune', '', false)`);
    await db.query(`TRUNCATE public.password_reset_tokens, public.account_audit_log, public.auth_attempts, public.user_identities, public.sessions, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(SUPER, "super@example.test", "super-admin");
    await addUser(OWNER, "owner@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ, OWNER]);
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Paro', 5, 10)`, [BIZ_B, OWNER_B]);
    await addUser(WAITER, "waiter_a@tzs.internal", "waiter", { employer: BIZ, username: "waiter_a" });
    await addUser(PENDING, "pending@example.test", "restaurant-owner", { status: "pending" });
  });

  let ipCounter = 0;
  const post = (url: string, body: unknown, ip = `203.0.113.${(ipCounter = (ipCounter % 200) + 1)}`) =>
    new NextRequest(`http://localhost:3000${url}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", "x-forwarded-for": ip, "user-agent": "vitest-ua" },
    });
  const postLogin = (emailOrPhone: string, password = PASSWORD, ip?: string) => login.POST(post("/api/auth/login", { emailOrPhone, password }, ip));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
  const events = async (action: string) => (await db.query(`SELECT * FROM public.audit_log WHERE action = $1 ORDER BY at, id`, [action])).rows;
  const eventsAfter = async (action: string, count: number) => {
    await vi.waitFor(async () => expect((await events(action)).length).toBeGreaterThanOrEqual(count), { timeout: 3000, interval: 25 });
    await settle();
    return events(action);
  };

  describe("sign-in", () => {
    it("a success is the account's own row, with where it came from and no password", async () => {
      const response = await postLogin("owner@example.test", PASSWORD, "203.0.113.50");
      expect(response.status).toBe(200);
      const [row] = await eventsAfter("auth.login.success", 1);
      expect(row).toMatchObject({
        category: "security",
        outcome: "success",
        actor_id: OWNER,
        actor_role: "restaurant-owner",
        business_id: BIZ,
        target_type: "user",
        target_id: OWNER,
        ip: "203.0.113.50",
        user_agent: "vitest-ua",
      });
      expect(row.detail).toEqual({ method: "password" });
      expect(JSON.stringify(row)).not.toContain(PASSWORD);
    });

    it("a staff sign-in is labelled by username and belongs to the employer's restaurant", async () => {
      expect((await postLogin("waiter_a")).status).toBe(200);
      const [row] = await eventsAfter("auth.login.success", 1);
      expect(row).toMatchObject({ actor_id: WAITER, actor_label: "waiter_a", business_id: BIZ });
    });

    it("a wrong password for a real account names the account, its restaurant sees it, and the answer is unchanged", async () => {
      const response = await postLogin("owner@example.test", "Wrong-Password-1!");
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ success: false, error: "Invalid username / email or password" });
      const [row] = await eventsAfter("auth.login.failure", 1);
      expect(row).toMatchObject({ outcome: "failed", actor_id: OWNER, business_id: BIZ, target_id: OWNER });
      expect(row.detail).toEqual({ method: "password", reason: "invalid" });
      expect(JSON.stringify(row)).not.toContain("Wrong-Password-1!");
    });

    it("an unknown identifier leaves a hash prefix and a flag, never the text, and no restaurant", async () => {
      // People paste passwords into the username box.
      const pasted = "Hunter2PastedSecret";
      const response = await postLogin(pasted, "whatever-123");
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ success: false, error: "Invalid username / email or password" });
      const [row] = await eventsAfter("auth.login.failure", 1);
      expect(row).toMatchObject({ actor_id: null, business_id: null, target_id: null, target_label: sha8(pasted) });
      expect(row.detail).toEqual({ method: "password", reason: "invalid", unknown: true });
      expect(JSON.stringify(row).toLowerCase()).not.toContain(pasted.toLowerCase());
      expect(JSON.stringify(row)).not.toContain("whatever-123");
    });

    it("the unknown row is the same whether or not it looks like an e-mail", async () => {
      await postLogin("nobody@example.test");
      const [row] = await eventsAfter("auth.login.failure", 1);
      expect(row.target_label).toBe(sha8("nobody@example.test"));
      expect(row.detail.unknown).toBe(true);
    });

    it("a role that has moved to Google, with the right password, is answered like a wrong password, and recorded as what it was", async () => {
      process.env.PASSWORD_LOGIN_ROLES = "super-admin";
      const response = await postLogin("owner@example.test");
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ success: false, error: "Invalid username / email or password" });
      const [row] = await eventsAfter("auth.login.failure", 1);
      expect(row).toMatchObject({ actor_id: OWNER, business_id: BIZ });
      expect(row.detail).toEqual({ method: "password", reason: "password_off" });
      // counted as a failed guess, like any other
      expect(Number((await db.query(`SELECT count(*) FROM public.auth_attempts`)).rows[0].count)).toBe(2);
    });

    it("the hash prefix is keyed: it is not the plain SHA-256 of the text, and a different key gives a different prefix", () => {
      expect(security.identifierHash("nobody@example.test")).not.toBe(plainSha8("nobody@example.test"));
      expect(security.identifierHash(" Nobody@Example.test ")).toBe(security.identifierHash("nobody@example.test")); // same grouping rule as before
      const was = process.env.AUDIT_HASH_KEY;
      const before = security.identifierHash("nobody@example.test");
      try {
        process.env.AUDIT_HASH_KEY = "a-completely-different-server-key";
        expect(security.identifierHash("nobody@example.test")).not.toBe(before);
      } finally {
        if (was === undefined) delete process.env.AUDIT_HASH_KEY;
        else process.env.AUDIT_HASH_KEY = was;
      }
    });

    it("one made-up name from one address is one row a minute, however often it is tried; another name or address is another row", async () => {
      for (let i = 0; i < 4; i++) await postLogin("made.up@example.test", "x-pw-1234", "203.0.113.50");
      await postLogin("made.up@example.test", "x-pw-1234", "203.0.113.51");
      await postLogin("other.name@example.test", "x-pw-1234", "203.0.113.50");
      await settle();
      const rows = await events("auth.login.failure");
      expect(rows.filter((r) => r.target_label === sha8("made.up@example.test") && r.ip === "203.0.113.50")).toHaveLength(1);
      expect(rows).toHaveLength(3);
    });

    it("asking for a code for the same address again and again is one row a minute", async () => {
      for (let i = 0; i < 2; i++) await forgot.POST(post("/api/auth/forgot-password", { email: "nobody@example.test" }, "203.0.113.60")); // the route allows three a quarter-hour per address
      await forgot.POST(post("/api/auth/forgot-password", { email: "owner@example.test" }, "203.0.113.60"));
      await settle();
      expect(await events("auth.password.reset-request")).toHaveLength(2);
    });

    it("an account that is not approved yet is refused as before and recorded", async () => {
      const response = await postLogin("pending@example.test");
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ status: "pending" });
      const [row] = await eventsAfter("auth.login.failure", 1);
      expect(row).toMatchObject({ actor_id: PENDING });
      expect(row.detail).toEqual({ method: "password", reason: "pending" });
      expect(await events("auth.login.success")).toHaveLength(0);
    });

    it("a restaurant sees its own people's sign-ins and nobody else's", async () => {
      await postLogin("owner@example.test");
      await postLogin("owner-b@example.test");
      await eventsAfter("auth.login.success", 2);
      const feed = async (business: string) =>
        (await db.query(`SELECT actor_id FROM public.audit_feed WHERE business_id = $1 AND action = 'auth.login.success'`, [business])).rows.map((r) => r.actor_id);
      expect(await feed(BIZ)).toEqual([OWNER]);
      expect(await feed(BIZ_B)).toEqual([OWNER_B]);
    });
  });

  describe("lockouts", () => {
    const lock = async (kind: string, key: string, count: number) => {
      for (let i = 0; i < count; i++) await db.query(`INSERT INTO public.auth_attempts (kind, key) VALUES ($1, $2)`, [kind, key]);
    };

    it("lockoutOf says which limit holds and when it lifts, and null under the limit", async () => {
      expect(await limits.lockoutOf("login_account", "owner@example.test")).toBeNull();
      await lock("login_account", "owner@example.test", 4);
      expect(await limits.lockoutOf("login_account", "owner@example.test")).toBeNull();
      await lock("login_account", "owner@example.test", 1);
      const lockout = await limits.lockoutOf("login_account", "owner@example.test");
      expect(lockout).toMatchObject({ kind: "login_account", key: "owner@example.test" });
      expect(lockout!.liftsAt).toBeGreaterThan(Date.now());
      expect(lockout!.seconds).toBeGreaterThan(14 * 60);
      expect(lockout!.seconds).toBeLessThanOrEqual(15 * 60);
      // the wrapper every other caller uses keeps its answer
      expect(await limits.retryAfterSeconds("login_account", "owner@example.test")).toBe(lockout!.seconds);
      expect(await limits.retryAfterSeconds("login_account", "someone-else@example.test")).toBe(0);
    });

    it("a locked account is one row however many requests meet it, and the answer is the 429 it always was", async () => {
      await lock("login_account", "owner@example.test", 5);
      const first = await postLogin("owner@example.test", PASSWORD, "203.0.113.70");
      expect(first.status).toBe(429);
      expect(await first.json()).toMatchObject({ rateLimited: true });
      expect(Number(first.headers.get("Retry-After"))).toBeGreaterThan(0);
      for (let i = 0; i < 4; i++) expect((await postLogin("owner@example.test", PASSWORD, `203.0.113.7${i + 1}`)).status).toBe(429);
      const rows = await eventsAfter("auth.login.blocked", 1);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ category: "security", outcome: "denied", actor_id: null, business_id: null, target_type: "throttle", target_label: sha8("owner@example.test") });
      expect(rows[0].detail.throttle).toBe("login_account");
      expect(new Date(rows[0].detail.until).getTime()).toBeGreaterThan(Date.now());
      // nothing was counted against anyone, and no account was looked up for the log
      expect(Number((await db.query(`SELECT count(*) FROM public.auth_attempts WHERE kind = 'login_account'`)).rows[0].count)).toBe(5);
      expect(await events("auth.login.failure")).toHaveLength(0);
    });

    it("the same request racing itself still leaves one row", async () => {
      await lock("login_account", "owner@example.test", 5);
      await Promise.all(Array.from({ length: 6 }, (_, i) => postLogin("owner@example.test", PASSWORD, `203.0.113.8${i}`)));
      expect(await eventsAfter("auth.login.blocked", 1)).toHaveLength(1);
    });

    it("a lockout seen again after it lifts and returns is a new row; a different lockout is its own row", async () => {
      await lock("login_account", "owner@example.test", 5);
      await postLogin("owner@example.test", PASSWORD, "203.0.113.90");
      await eventsAfter("auth.login.blocked", 1);
      // A different end time for the same key (the attempts moved on): a different lockout.
      await db.query(`DELETE FROM public.auth_attempts`);
      await lock("login_account", "owner@example.test", 5);
      await db.query(`UPDATE public.auth_attempts SET created_at = now() - interval '1 minute'`);
      await postLogin("owner@example.test", PASSWORD, "203.0.113.91");
      expect(await eventsAfter("auth.login.blocked", 2)).toHaveLength(2);
    });

    it("an IP lockout and an account lockout are different rows, and the longer one is the one reported", async () => {
      await lock("login_ip", "203.0.113.99", 20);
      await lock("login_account", "owner@example.test", 5);
      await db.query(`UPDATE public.auth_attempts SET created_at = now() - interval '10 minutes' WHERE kind = 'login_account'`);
      const response = await postLogin("owner@example.test", PASSWORD, "203.0.113.99");
      expect(response.status).toBe(429);
      const rows = await eventsAfter("auth.login.blocked", 1);
      expect(rows).toHaveLength(1);
      expect(rows[0].detail.throttle).toBe("login_ip");
      expect(rows[0].target_label).toBe(sha8("203.0.113.99"));

      // From another address the account lockout stands alone.
      await postLogin("owner@example.test", PASSWORD, "203.0.113.100");
      const both = await eventsAfter("auth.login.blocked", 2);
      expect(both.map((r) => r.detail.throttle).sort()).toEqual(["login_account", "login_ip"]);
    });
  });

  describe("sign-out, reset requests and confirmation", () => {
    it("signing out is recorded for the person who was signed in, and the answer is unchanged", async () => {
      await postLogin("owner@example.test");
      expect(jar.size).toBe(1);
      const response = await logout.POST(post("/api/auth/logout", {}));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true, message: "Logged out successfully" });
      expect(jar.size).toBe(0);
      const [row] = await eventsAfter("auth.logout", 1);
      expect(row).toMatchObject({ actor_id: OWNER, business_id: BIZ, target_id: OWNER });
    });

    it("signing out with nobody signed in records nothing and still succeeds", async () => {
      const response = await logout.POST(post("/api/auth/logout", {}));
      expect(response.status).toBe(200);
      await settle();
      expect(await events("auth.logout")).toHaveLength(0);
    });

    it("a reset request names the account only when the address matches one", async () => {
      const known = await forgot.POST(post("/api/auth/forgot-password", { email: "owner@example.test" }));
      expect(known.status).toBe(200);
      const unknown = await forgot.POST(post("/api/auth/forgot-password", { email: "nobody@example.test" }));
      expect(unknown.status).toBe(200);
      const rows = await eventsAfter("auth.password.reset-request", 2);
      const own = rows.find((r) => r.actor_id === OWNER);
      const stranger = rows.find((r) => r.actor_id === null);
      expect(own).toMatchObject({ business_id: BIZ, target_id: OWNER });
      expect(own!.detail).toEqual({});
      expect(stranger).toMatchObject({ business_id: null, target_id: null, target_label: sha8("nobody@example.test") });
      expect(stranger!.detail).toEqual({ unknown: true });
      expect(JSON.stringify(stranger)).not.toContain("nobody@example.test");
    });

    it("confirming with the password again is recorded, success and failure", async () => {
      const user = { id: OWNER, email: "owner@example.test" };
      expect(await reauth.confirmPassword(user, "Nope-Nope-1!", new Headers({ "x-forwarded-for": "203.0.113.120" }))).toMatchObject({ ok: false, reason: "wrong" });
      expect(await reauth.confirmPassword(user, PASSWORD, new Headers({ "x-forwarded-for": "203.0.113.120" }))).toEqual({ ok: true });
      const failed = await eventsAfter("auth.reauth.failure", 1);
      const passed = await eventsAfter("auth.reauth.success", 1);
      expect(failed[0]).toMatchObject({ actor_id: OWNER, business_id: BIZ, outcome: "failed", ip: "203.0.113.120" });
      expect(failed[0].detail).toEqual({ method: "password", reason: "wrong" });
      expect(passed[0].detail).toEqual({ method: "password" });
      expect(JSON.stringify([failed, passed])).not.toContain("Nope-Nope-1!");
    });
  });

  describe("events that change an account are written with the change", () => {
    const token = async (userId: string, value: string) =>
      db.query(`INSERT INTO public.password_reset_tokens (user_id, email, token, otp_code, expires_at) VALUES ($1, 'x@example.test', $2, '123456', now() + interval '10 minutes')`, [userId, value]);

    it("a reset changes the password, ends every session, spends the tokens, and leaves its record, together", async () => {
      await token(OWNER, "tok-ok");
      await postLogin("owner@example.test"); // a session that must end
      expect(Number((await db.query(`SELECT count(*) FROM public.sessions WHERE user_id = $1`, [OWNER])).rows[0].count)).toBe(1);

      const result = await resets.resetPassword("tok-ok", "BrandNew123!", new Headers({ "x-forwarded-for": "203.0.113.130", "user-agent": "reset-ua" }));
      expect(result).toEqual({ success: true });
      const rows = await events("auth.password.reset");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ category: "security", actor_id: OWNER, business_id: BIZ, target_id: OWNER, ip: "203.0.113.130", user_agent: "reset-ua" });
      expect(JSON.stringify(rows[0])).not.toContain("BrandNew123!");
      expect(Number((await db.query(`SELECT count(*) FROM public.sessions WHERE user_id = $1`, [OWNER])).rows[0].count)).toBe(0);
      expect(Number((await db.query(`SELECT count(*) FROM public.password_reset_tokens WHERE user_id = $1`, [OWNER])).rows[0].count)).toBe(0);
      expect(await bcrypt.compare("BrandNew123!", (await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [OWNER])).rows[0].password_hash)).toBe(true);
    });

    it("a reset whose record cannot be written changes nothing", async () => {
      await token(OWNER, "tok-fail");
      await db.query(`
        CREATE OR REPLACE FUNCTION public.refuse_reset_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit refused'; END $$;
        CREATE TRIGGER refuse_reset_audit BEFORE INSERT ON public.audit_log FOR EACH ROW WHEN (NEW.action = 'auth.password.reset') EXECUTE FUNCTION public.refuse_reset_audit();`);
      const before = (await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [OWNER])).rows[0].password_hash;
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const result = await resets.resetPassword("tok-fail", "BrandNew123!", new Headers());
        expect(result.success).toBe(false);
      } finally {
        error.mockRestore();
        await db.query(`DROP TRIGGER IF EXISTS refuse_reset_audit ON public.audit_log`);
      }
      expect((await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [OWNER])).rows[0].password_hash).toBe(before);
      expect(Number((await db.query(`SELECT count(*) FROM public.password_reset_tokens WHERE token = 'tok-fail'`)).rows[0].count)).toBe(1);
    });

    it("a token that is spent, expired, or unknown records nothing", async () => {
      await db.query(`INSERT INTO public.password_reset_tokens (user_id, email, token, otp_code, expires_at, used) VALUES ($1, 'x@example.test', 'tok-used', '123456', now() + interval '10 minutes', true)`, [OWNER]);
      await db.query(`INSERT INTO public.password_reset_tokens (user_id, email, token, otp_code, expires_at) VALUES ($1, 'x@example.test', 'tok-old', '123456', now() - interval '1 minute')`, [OWNER]);
      for (const t of ["tok-used", "tok-old", "tok-none"]) expect((await resets.resetPassword(t, "BrandNew123!", new Headers())).success).toBe(false);
      expect(await events("auth.password.reset")).toHaveLength(0);
    });

    it("linking Google is recorded with the link; a link that did not happen is not", async () => {
      const audit = security.securityContext(new Headers({ "x-forwarded-for": "203.0.113.140", "user-agent": "link-ua" }), (await security.subjectOf(OWNER))!);
      expect(await flows.linkIdentity({ userId: OWNER, subject: "g-owner", email: "owner@gmail.test", audit })).toBe("linked");
      const rows = await events("auth.google.link");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ category: "security", actor_id: OWNER, business_id: BIZ, target_id: OWNER, ip: "203.0.113.140" });
      expect(JSON.stringify(rows[0])).not.toContain("g-owner");

      // the same account again, and another account's Google account: nothing linked, nothing recorded
      expect(await flows.linkIdentity({ userId: OWNER, subject: "g-owner", email: "owner@gmail.test", audit })).toBe("linked");
      const auditB = security.securityContext(new Headers(), (await security.subjectOf(OWNER_B))!);
      expect(await flows.linkIdentity({ userId: OWNER_B, subject: "g-owner", email: "owner@gmail.test", audit: auditB })).toBe("subject_in_use");
      expect(await events("auth.google.link")).toHaveLength(1);
    });
  });

  describe("refusals (behind AUDIT_DENIED_ENABLED)", () => {
    const signIn = async () => {
      expect((await postLogin("waiter_a")).status).toBe(200);
      await eventsAfter("auth.login.success", 1);
    };

    it("is off by default: a refusal records nothing and the answer is the same", async () => {
      await signIn();
      expect(await roles.requirePermission("settings:manage")).toEqual({ ok: false, error: roles.FORBIDDEN_MESSAGE });
      await settle();
      expect(await events("access.denied")).toHaveLength(0);
    });

    it("when on, a signed-in refusal is one row per person and permission per minute", async () => {
      await signIn();
      process.env.AUDIT_DENIED_ENABLED = "true";
      for (let i = 0; i < 3; i++) expect(await roles.requirePermission("settings:manage")).toEqual({ ok: false, error: roles.FORBIDDEN_MESSAGE });
      await roles.requirePermission("staff:manage");
      const rows = await eventsAfter("access.denied", 2);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.detail.permission).sort()).toEqual(["settings:manage", "staff:manage"]);
      expect(rows[0]).toMatchObject({ category: "security", outcome: "denied", actor_id: WAITER, business_id: BIZ, actor_label: "waiter_a" });
    });

    it("when on, a permission that is granted records nothing, and nobody signed in records nothing", async () => {
      process.env.AUDIT_DENIED_ENABLED = "true";
      expect(await roles.requirePermission("settings:manage")).toEqual({ ok: false, error: "User not authenticated" });
      await signIn();
      expect((await roles.requirePermission("waiter-call:answer")).ok).toBe(true);
      await settle();
      expect(await events("access.denied")).toHaveLength(0);
    });
  });
});
