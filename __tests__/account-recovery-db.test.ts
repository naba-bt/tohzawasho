import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { generateKeyPair, SignJWT } from "jose";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";

// Account recovery (phase 4) against a REAL Postgres, including the operator script itself: it issues a one-hour link
// after the operator has verified the person; opening it and signing in with Google REPLACES the account's Google
// identity. Also the sign-in rollout counts. The test plays Google as google-signin-db.test.ts does.

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  idToken: "",
  keys: null as null | (() => Promise<CryptoKey>),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name) } : undefined),
    set: (name: string, value: string) => void state.jar.set(name, value),
    delete: (name: string) => void state.jar.delete(name),
  }),
}));
vi.mock("@/lib/auth/google/oidc", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/auth/google/oidc")>();
  return {
    ...real,
    exchangeCode: vi.fn(async () => state.idToken),
    verifyIdToken: (token: string, expected: { clientId: string; nonce: string }) => real.verifyIdToken(token, expected, state.keys as never),
  };
});

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const APP = "http://localhost:3000";
const SUPER = "11111111-0000-0000-0000-000000000001";
const OWNER = "11111111-0000-0000-0000-0000000000a1";
const OWNER_B = "11111111-0000-0000-0000-0000000000b1";
const WAITER = "11111111-0000-0000-0000-0000000000a4";
const PENDING = "11111111-0000-0000-0000-0000000000f1";
const BIZ = "22222222-0000-0000-0000-00000000000a";

suite("account recovery and the sign-in rollout (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let dbUrl = "";
  let closePool: () => Promise<void>;
  let handlers: typeof import("@/lib/auth/google/handlers");
  let session: typeof import("@/lib/auth/session");
  let recovery: typeof import("@/lib/auth/recovery");
  let rollout: typeof import("@/lib/auth/google/rollout");
  let privateKey: CryptoKey;

  beforeAll(async () => {
    dbName = `tzs_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    dbUrl = url.toString();
    process.env.DATABASE_URL = dbUrl;
    db = new pg.Client({ connectionString: dbUrl });
    await db.connect();
    const files = readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    state.keys = async () => pair.publicKey;
    handlers = await import("@/lib/auth/google/handlers");
    session = await import("@/lib/auth/session");
    recovery = await import("@/lib/auth/recovery");
    rollout = await import("@/lib/auth/google/rollout");
    const dbModule = await import("@/lib/db");
    closePool = () => dbModule.pool.end();
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  });

  const hash = bcrypt.hashSync("Password123!", 4);
  const addUser = async (id: string, email: string, role: string, status = "approved", employer: string | null = null, username: string | null = null) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, role === "waiter" ? hash : null]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, $2, '17000000', $3, $4, false, $5, $6)`,
      [id, `Name of ${email}`, role, status, employer, username],
    );
  };
  const link = (userId: string, subject: string, email = "old@gmail.test") =>
    db.query(`INSERT INTO public.user_identities (user_id, provider, provider_subject, email_at_link) VALUES ($1, 'google', $2, $3)`, [userId, subject, email]);

  beforeEach(async () => {
    await db.query(`TRUNCATE public.account_recoveries, public.account_audit_log, public.oauth_flows, public.user_identities, public.auth_attempts, public.sessions, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(SUPER, "super@example.test", "super-admin");
    await addUser(OWNER, "owner@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ, OWNER]);
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner");
    await addUser(WAITER, "waiter_a@tzs.internal", "waiter", "approved", BIZ, "waiter_a");
    await addUser(PENDING, "pending@example.test", "restaurant-owner", "pending");
    await link(OWNER, "old-sub");
    await link(OWNER_B, "b-sub", "b@gmail.test");
    state.jar.clear();
    Object.assign(process.env, {
      GOOGLE_LOGIN_ENABLED: "true",
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_CLIENT_SECRET: "client-secret",
      OAUTH_FLOW_SECRET: "f".repeat(40),
      NEXT_PUBLIC_APP_URL: APP,
      GOOGLE_LOGIN_ROLES: "super-admin,restaurant-owner",
      PASSWORD_LOGIN_ROLES: "super-admin",
    });
    delete process.env.GOOGLE_PLATFORM_DOMAIN;
  });

  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows;
  const count = async (table: string) => Number((await db.query(`SELECT count(*) FROM public.${table}`)).rows[0].count);

  /** The operator's script, run for real against the test database. */
  const operate = (...args: string[]) => {
    try {
      const out = execFileSync("node", ["scripts/operator-recover.mjs", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: dbUrl, NEXT_PUBLIC_APP_URL: APP },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { code: 0, out };
    } catch (error) {
      const e = error as { status: number; stdout: string; stderr: string };
      return { code: e.status, out: `${e.stdout}${e.stderr}` };
    }
  };
  const issue = (email = "owner@example.test") => {
    const result = operate("--email", email, "--reason", "lost phone", "--verified-by", "video call, saw the licence");
    expect(result.code, result.out).toBe(0);
    return decodeURIComponent(result.out.match(/\/recover\?token=([A-Za-z0-9_-]+)/)![1]);
  };

  const googleSays = async (nonce: string, sub: string, email = "new@gmail.test", hd?: string) => {
    state.idToken = await new SignJWT({ nonce, email, email_verified: true, ...(hd ? { hd } : {}) })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject(sub)
      .setIssuer("https://accounts.google.com")
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  };
  const setCookies = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]);
  const where = (response: Response) => {
    const location = new URL(response.headers.get("location") ?? "http://none/");
    return `${location.pathname}${location.search}`;
  };
  const startWith = (token: string) => handlers.startGoogleSignIn(new NextRequest(`${APP}/api/auth/google/start?recover=${encodeURIComponent(token)}`));
  const callback = (flowState: string, cookie?: string) =>
    handlers.handleGoogleCallback(new NextRequest(`${APP}/api/auth/google/callback?code=c&state=${encodeURIComponent(flowState)}`, { headers: cookie ? { cookie } : {} }));
  const recoverAs = async (token: string, sub: string, email?: string, hd?: string) => {
    const start = await startWith(token);
    if (!start.headers.get("location")?.startsWith("https://accounts.google.com")) return start;
    const google = new URL(start.headers.get("location")!);
    await googleSays(google.searchParams.get("nonce")!, sub, email, hd);
    return callback(google.searchParams.get("state")!, setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("=")));
  };

  describe("the operator's script", () => {
    it("issues a one-hour link: only a hash is stored, sessions end, and what was verified is on the audit log", async () => {
      await session.createSession(OWNER);
      const token = issue();
      const row = (await rows(`SELECT * FROM public.account_recoveries`))[0];
      expect(row).toMatchObject({ user_id: OWNER, reason: "lost phone", verified_by: "video call, saw the licence", used_at: null, revoked_at: null });
      expect(row.token_hash).toHaveLength(64);
      expect(row.token_hash).not.toBe(token);
      // Both times are the database's: its clock can be ahead of this computer's (Docker), so Date.now() is not compared.
      expect(new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()).toBe(3600_000);
      expect(await count("sessions")).toBe(0);
      const audit = (await rows(`SELECT * FROM public.account_audit_log`))[0];
      expect(audit).toMatchObject({ actor_id: null, actor_role: "operator", action: "recovery", target_id: OWNER, target_label: "owner@example.test" });
      expect(audit.detail).toMatchObject({ stage: "issued", reason: "lost phone", verified_by: "video call, saw the licence" });
      expect((await recovery.findOpenRecovery(token))?.email).toBe("owner@example.test");
    });

    it("a second link withdraws the first", async () => {
      const first = issue();
      const second = issue();
      expect(await recovery.findOpenRecovery(first)).toBeNull();
      expect(await recovery.findOpenRecovery(second)).not.toBeNull();
      expect(await count("account_recoveries")).toBe(2);
    });

    it("--revoke withdraws it and says so in the audit log", async () => {
      const token = issue();
      expect(operate("--email", "owner@example.test", "--revoke").code).toBe(0);
      expect(await recovery.findOpenRecovery(token)).toBeNull();
      expect((await rows(`SELECT detail FROM public.account_audit_log ORDER BY at, id`)).map((r) => r.detail.stage)).toEqual(["issued", "withdrawn"]);
    });

    it("refuses staff, an unknown address, an account that is not approved, and missing arguments; nothing is written", async () => {
      expect(operate("--email", "waiter_a@tzs.internal", "--reason", "x", "--verified-by", "y").code).toBe(1);
      expect(operate("--email", "nobody@example.test", "--reason", "x", "--verified-by", "y").code).toBe(1);
      expect(operate("--email", "pending@example.test", "--reason", "x", "--verified-by", "y").code).toBe(1);
      expect(operate("--email", "owner@example.test").code).toBe(2); // no reason, no verification
      expect(operate("--email", "owner@example.test", "--reason", "x").code).toBe(2);
      expect(await count("account_recoveries")).toBe(0);
      expect(await count("account_audit_log")).toBe(0);
    });

    it("finds the account whatever the letter case of the address", async () => {
      expect(operate("--email", "OWNER@Example.test", "--reason", "x", "--verified-by", "y").code).toBe(0);
    });
  });

  describe("using the link", () => {
    it("replaces the account's Google identity with the new Google account, signs the person in and spends the link", async () => {
      await db.query(`INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, 'stale', now() + interval '1 day')`, [OWNER]);
      const token = issue();
      const response = await recoverAs(token, "new-sub", "new.address@gmail.test"); // a different address is fine: the operator verified the person
      expect(where(response)).toBe("/owner-dashboard");
      expect(await rows(`SELECT provider_subject, email_at_link FROM public.user_identities WHERE user_id = $1`, [OWNER])).toEqual([{ provider_subject: "new-sub", email_at_link: "new.address@gmail.test" }]);
      expect((await session.getSessionUser())?.id).toBe(OWNER);
      expect(await rows(`SELECT 1 FROM public.sessions WHERE token_hash = 'stale'`)).toHaveLength(0);
      expect((await rows(`SELECT used_at FROM public.account_recoveries`))[0].used_at).not.toBeNull();
      expect((await rows(`SELECT detail FROM public.account_audit_log ORDER BY at, id`)).map((r) => r.detail.stage)).toEqual(["issued", "completed"]);
      // the old Google account no longer gets in; the new one does
      state.jar.clear();
      const old = await handlers.startGoogleSignIn(new NextRequest(`${APP}/api/auth/google/start`));
      const g = new URL(old.headers.get("location")!);
      await googleSays(g.searchParams.get("nonce")!, "old-sub");
      expect(where(await callback(g.searchParams.get("state")!, setCookies(old).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("="))))).toBe("/login?error=google_not_linked");
    });

    it("works once: a used link is refused before Google", async () => {
      const token = issue();
      await recoverAs(token, "new-sub");
      expect(where(await startWith(token))).toBe("/login?error=recover_invalid");
    });

    it("refuses an unknown, expired or withdrawn link before Google", async () => {
      expect(where(await startWith("nope"))).toBe("/login?error=recover_invalid");
      const token = issue();
      await db.query(`UPDATE public.account_recoveries SET expires_at = now() - interval '1 minute'`);
      expect(where(await startWith(token))).toBe("/login?error=recover_invalid");
      await db.query(`UPDATE public.account_recoveries SET expires_at = now() + interval '1 hour'`);
      operate("--email", "owner@example.test", "--revoke");
      expect(where(await startWith(token))).toBe("/login?error=recover_invalid");
      expect(await count("oauth_flows")).toBe(0);
    });

    it("a link withdrawn or expired AFTER the click is refused when Google comes back, and nothing changes", async () => {
      const token = issue();
      const start = await startWith(token);
      const g = new URL(start.headers.get("location")!);
      await googleSays(g.searchParams.get("nonce")!, "new-sub");
      operate("--email", "owner@example.test", "--revoke");
      const back = await callback(g.searchParams.get("state")!, setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("=")));
      expect(where(back)).toBe("/login?error=recover_invalid");
      expect((await rows(`SELECT provider_subject FROM public.user_identities WHERE user_id = $1`, [OWNER]))[0].provider_subject).toBe("old-sub");
    });

    it("never takes a Google account that belongs to another account, and leaves the old identity", async () => {
      const token = issue();
      expect(where(await recoverAs(token, "b-sub"))).toBe("/login?error=recover_google_in_use");
      expect((await rows(`SELECT provider_subject FROM public.user_identities WHERE user_id = $1`, [OWNER]))[0].provider_subject).toBe("old-sub");
      expect((await rows(`SELECT used_at FROM public.account_recoveries`))[0].used_at).toBeNull(); // the person can try another Google account
      expect(where(await recoverAs(token, "fresh-sub"))).toBe("/owner-dashboard");
    });

    it("the same Google account as before also works (the person only lost their way in, not the account)", async () => {
      expect(where(await recoverAs(issue(), "old-sub"))).toBe("/owner-dashboard");
      expect(await rows(`SELECT provider_subject FROM public.user_identities WHERE user_id = $1`, [OWNER])).toHaveLength(1);
    });

    it("recovers an owner with no identity at all (never linked, password now off)", async () => {
      await db.query(`DELETE FROM public.user_identities WHERE user_id = $1`, [OWNER]);
      expect(where(await recoverAs(issue(), "new-sub"))).toBe("/owner-dashboard");
    });

    it("is refused when the account was suspended or its role closed to Google after the link was issued", async () => {
      const token = issue();
      await db.query(`UPDATE public.user_profiles SET status = 'rejected' WHERE id = $1`, [OWNER]);
      expect(where(await recoverAs(token, "new-sub"))).toBe("/login?error=recover_invalid"); // an unapproved account has no open link
      await db.query(`UPDATE public.user_profiles SET status = 'approved' WHERE id = $1`, [OWNER]);
      process.env.GOOGLE_LOGIN_ROLES = "super-admin";
      expect(where(await recoverAs(token, "new-sub"))).toBe("/login?error=recover_unavailable");
      expect((await rows(`SELECT provider_subject FROM public.user_identities WHERE user_id = $1`, [OWNER]))[0].provider_subject).toBe("old-sub");
    });

    it("completeRecovery itself re-checks the account and the switches, whatever started the flow", async () => {
      const preview = await recovery.findOpenRecovery(issue());
      const claims = { recoveryId: preview!.id, subject: "new-sub", email: "a@gmail.test" };
      await db.query(`UPDATE public.user_profiles SET status = 'rejected' WHERE id = $1`, [OWNER]);
      expect(await recovery.completeRecovery(claims)).toEqual({ ok: false, code: "recover_unavailable" });
      await db.query(`UPDATE public.user_profiles SET status = 'approved', role = 'waiter', employer_business_id = $2 WHERE id = $1`, [OWNER, BIZ]); // no longer a Google role
      expect(await recovery.completeRecovery(claims)).toEqual({ ok: false, code: "recover_unavailable" });
      await db.query(`UPDATE public.user_profiles SET role = 'restaurant-owner' WHERE id = $1`, [OWNER]);
      process.env.GOOGLE_LOGIN_ROLES = "super-admin";
      expect(await recovery.completeRecovery(claims)).toEqual({ ok: false, code: "recover_unavailable" });
      process.env.GOOGLE_LOGIN_ROLES = "super-admin,restaurant-owner";
      expect((await rows(`SELECT provider_subject FROM public.user_identities WHERE user_id = $1`, [OWNER]))[0].provider_subject).toBe("old-sub");
      expect(await recovery.completeRecovery(claims)).toMatchObject({ ok: true });
    });

    it("a session opened between issuing the link and using it does not survive the recovery", async () => {
      const token = issue();
      await db.query(`INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, 'late', now() + interval '1 day')`, [OWNER]);
      await recoverAs(token, "new-sub");
      expect(await rows(`SELECT 1 FROM public.sessions WHERE token_hash = 'late'`)).toHaveLength(0);
    });

    it("a platform account must still pass the domain rule when one is set", async () => {
      process.env.GOOGLE_PLATFORM_DOMAIN = "company.test";
      const token = issue("super@example.test");
      expect(where(await recoverAs(token, "s-sub", "a@company.test", "other.test"))).toBe("/login?error=recover_unavailable");
      expect(where(await recoverAs(token, "s-sub", "a@company.test", "company.test"))).toBe("/super-admin-dashboard/dashboard");
    });

    it("two completions racing on one link succeed once", async () => {
      const token = issue();
      const preview = await recovery.findOpenRecovery(token);
      const results = await Promise.all([
        recovery.completeRecovery({ recoveryId: preview!.id, subject: "r-1", email: "a@gmail.test" }),
        recovery.completeRecovery({ recoveryId: preview!.id, subject: "r-2", email: "b@gmail.test" }),
        recovery.completeRecovery({ recoveryId: preview!.id, subject: "r-3", email: "c@gmail.test" }),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(await rows(`SELECT 1 FROM public.user_identities WHERE user_id = $1`, [OWNER])).toHaveLength(1);
    });

    it("a half-finished recovery changes nothing", async () => {
      const token = issue();
      const preview = await recovery.findOpenRecovery(token);
      await db.query(`ALTER TABLE public.user_identities ADD CONSTRAINT boom CHECK (provider_subject <> 'boom')`);
      try {
        expect((await recovery.completeRecovery({ recoveryId: preview!.id, subject: "boom", email: "a@gmail.test" })).ok).toBe(false);
      } finally {
        await db.query(`ALTER TABLE public.user_identities DROP CONSTRAINT boom`);
      }
      expect((await rows(`SELECT provider_subject FROM public.user_identities WHERE user_id = $1`, [OWNER]))[0].provider_subject).toBe("old-sub");
      expect((await rows(`SELECT used_at FROM public.account_recoveries`))[0].used_at).toBeNull();
    });

    it("the database refuses a recover flow with no link, and a second live link for one account", async () => {
      await expect(
        db.query(`INSERT INTO public.oauth_flows (state_hash, browser_hash, purpose, nonce, code_verifier_enc, expires_at) VALUES ('s', 'b', 'recover', 'n', 'v', now() + interval '1 minute')`),
      ).rejects.toThrow(/oauth_flows_recover_needs_recovery/);
      issue();
      await expect(
        db.query(`INSERT INTO public.account_recoveries (user_id, token_hash, reason, verified_by, operator, expires_at) VALUES ($1, 'x', 'r', 'v', 'o', now() + interval '1 hour')`, [OWNER]),
      ).rejects.toThrow(/account_recoveries_one_live_per_user/);
    });
  });

  describe("the rollout counts", () => {
    it("counts approved accounts per role, lists who has not linked, and flags accounts a switched-off password would lock out", async () => {
      await db.query(`DELETE FROM public.user_identities WHERE user_id = $1`, [OWNER]); // one owner has not linked
      const status = await rollout.getRollout();
      const owners = status.roles.find((r) => r.role === "restaurant-owner")!;
      expect(owners).toMatchObject({ total: 2, linked: 1, googleOpen: true, passwordOn: false, lockedOut: 1 }); // the pending owner is not counted
      expect(owners.unlinked.map((a) => a.email)).toEqual(["owner@example.test"]);
      expect(status.roles.find((r) => r.role === "super-admin")).toMatchObject({ total: 1, linked: 0, passwordOn: true, lockedOut: 0 });
      expect(status.roles.find((r) => r.role === "restaurant-admin")).toMatchObject({ total: 0, googleOpen: false });
      expect(status.googleConfigured).toBe(true);
      process.env.PASSWORD_LOGIN_ROLES = "";
      expect((await rollout.getRollout()).roles.find((r) => r.role === "restaurant-owner")).toMatchObject({ passwordOn: true, lockedOut: 0 });
    });
  });
});
