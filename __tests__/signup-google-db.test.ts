import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { generateKeyPair, SignJWT } from "jose";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";

// Signing up a new restaurant with Google (phase 3b, decision D7) against a REAL Postgres: the form is saved as a draft,
// only the browser that filled it can finish it, and Google must confirm the same e-mail. The account made is a PENDING
// owner with no password and no session. The test plays Google the way google-signin-db.test.ts does. Runs with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  idToken: "",
  keys: null as null | (() => Promise<CryptoKey>),
  uploads: 0,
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
vi.mock("@/lib/supabase/storage", () => ({
  validateBusinessLicenseFile: (file: File) => (file.size > 100_000 ? { valid: false, error: "File size must be less than 5MB" } : { valid: true }),
  generateUniqueFileName: (name: string) => `x-${name}`,
  uploadFileWithServiceRole: vi.fn(async () => {
    state.uploads += 1;
    return { success: true, url: "http://storage.test/business-licenses/x-license.pdf" };
  }),
}));

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const APP = "http://localhost:3000";
const EXISTING = "11111111-0000-0000-0000-0000000000e1";
const SUPER = "11111111-0000-0000-0000-000000000001";

suite("Google sign-up for a new restaurant (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let handlers: typeof import("@/lib/auth/google/handlers");
  let drafts: typeof import("@/lib/auth/signup-drafts");
  let signupRoute: typeof import("@/app/api/auth/signup/google/route");
  let providers: typeof import("@/app/api/auth/providers/route");
  let privateKey: CryptoKey;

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
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    state.keys = async () => pair.publicKey;
    handlers = await import("@/lib/auth/google/handlers");
    drafts = await import("@/lib/auth/signup-drafts");
    signupRoute = await import("@/app/api/auth/signup/google/route");
    providers = await import("@/app/api/auth/providers/route");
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

  beforeEach(async () => {
    await db.query(`TRUNCATE public.signup_requests, public.oauth_flows, public.user_identities, public.auth_attempts, public.sessions, public.business_information, public.user_profiles, public.users CASCADE`);
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'taken@example.test', $2)`, [EXISTING, bcrypt.hashSync("Password123!", 4)]);
    await db.query(`INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, 'Old', '1', 'restaurant-owner', 'approved', false)`, [EXISTING]);
    state.jar.clear();
    state.uploads = 0;
    Object.assign(process.env, {
      GOOGLE_LOGIN_ENABLED: "true",
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_CLIENT_SECRET: "client-secret",
      OAUTH_FLOW_SECRET: "f".repeat(40),
      NEXT_PUBLIC_APP_URL: APP,
      GOOGLE_LOGIN_ROLES: "super-admin,restaurant-owner",
    });
    delete process.env.GOOGLE_PLATFORM_DOMAIN;
  });

  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows;
  const count = async (table: string) => Number((await db.query(`SELECT count(*) FROM public.${table}`)).rows[0].count);
  const where = (response: Response) => {
    const location = new URL(response.headers.get("location") ?? "http://none/");
    return `${location.pathname}${location.search}`;
  };
  const setCookies = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]);
  const cookieNamed = (response: Response, name: string) => setCookies(response).find((c) => c.startsWith(`${name}=`) && !c.endsWith("="));

  const submitForm = (fields: Record<string, string | File> = {}, headers: Record<string, string> = { origin: APP, host: "localhost:3000" }) => {
    const form = new FormData();
    const all: Record<string, string | File> = {
      businessName: "Druk Cafe",
      email: "Owner@Gmail.test",
      phoneNumber: "17123456",
      licenseFile: new File(["pdf"], "license.pdf", { type: "application/pdf" }),
      ...fields,
    };
    for (const [key, value] of Object.entries(all)) form.append(key, value);
    return signupRoute.POST(new NextRequest(`${APP}/api/auth/signup/google`, { method: "POST", body: form, headers }));
  };
  /** The form, as a browser: the answer and the cookie it would keep. */
  const fillForm = async (fields: Record<string, string | File> = {}) => {
    const response = await submitForm(fields);
    const body = (await response.clone().json()) as { success: boolean; next?: string; error?: string };
    return { response, body, cookie: cookieNamed(response, "tzs_signup_draft") };
  };

  type Claims = { sub?: string; email?: string; email_verified?: boolean };
  const googleSays = async (nonce: string, claims: Claims = {}) => {
    state.idToken = await new SignJWT({ nonce, email: claims.email ?? "owner@gmail.test", email_verified: claims.email_verified ?? true })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject(claims.sub ?? "google-owner")
      .setIssuer("https://accounts.google.com")
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  };
  const startAt = (next: string, cookie?: string) => handlers.startGoogleSignIn(new NextRequest(`${APP}${next}`, { headers: cookie ? { cookie } : {} }));
  const callback = (flowState: string, cookies: (string | undefined)[]) =>
    handlers.handleGoogleCallback(
      new NextRequest(`${APP}/api/auth/google/callback?code=auth-code&state=${encodeURIComponent(flowState)}`, { headers: { cookie: cookies.filter(Boolean).join("; ") } }),
    );

  /** The whole thing: the form, "Continue with Google", Google's answer, back to the callback. */
  const signUp = async (claims: Claims = {}, options: { dropDraftCookie?: boolean; fields?: Record<string, string | File> } = {}) => {
    const form = await fillForm(options.fields);
    expect(form.body.success, form.body.error).toBe(true);
    const start = await startAt(form.body.next!, form.cookie);
    expect(start.headers.get("location")).toMatch(/^https:\/\/accounts\.google\.com/);
    const google = new URL(start.headers.get("location")!);
    await googleSays(google.searchParams.get("nonce")!, claims);
    const flowCookie = setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("="));
    return { form, response: await callback(google.searchParams.get("state")!, [flowCookie, options.dropDraftCookie ? undefined : form.cookie]) };
  };

  describe("the form", () => {
    it("is saved as a draft: no account, no pending request, a hashed secret in the database and the secret in an httpOnly cookie", async () => {
      const { response, body, cookie } = await fillForm();
      expect(body.success).toBe(true);
      expect(body.next).toMatch(/^\/api\/auth\/google\/start\?signup=[0-9a-f-]{36}$/);
      const draft = (await rows(`SELECT * FROM public.signup_requests`))[0];
      expect(draft).toMatchObject({ status: "draft", user_id: null, email: "owner@gmail.test", business_name: "Druk Cafe", phone_number: "17123456", business_license_url: "http://storage.test/business-licenses/x-license.pdf" });
      expect(draft.draft_hash).toHaveLength(64);
      expect(cookie).toBeTruthy();
      expect(cookie).not.toContain(draft.draft_hash);
      expect(response.headers.getSetCookie().find((c) => c.startsWith("tzs_signup_draft="))).toMatch(/HttpOnly/i);
      expect(await count("users")).toBe(1); // only the one that was already there
      expect(await rows(`SELECT 1 FROM public.signup_requests WHERE status = 'pending'`)).toHaveLength(0); // never in the review list
    });

    it("is refused from another site, with no Origin, or while Google sign-up is off; nothing is uploaded or saved", async () => {
      expect((await submitForm({}, { origin: "https://evil.example", host: "localhost:3000" })).status).toBe(403);
      expect((await submitForm({}, {})).status).toBe(403);
      process.env.GOOGLE_LOGIN_ROLES = "super-admin"; // Google is not open to owners
      expect((await submitForm()).status).toBe(404);
      process.env.GOOGLE_LOGIN_ROLES = "super-admin,restaurant-owner";
      process.env.GOOGLE_LOGIN_ENABLED = "false";
      expect((await submitForm()).status).toBe(404);
      expect(state.uploads).toBe(0);
      expect(await count("signup_requests")).toBe(0);
    });

    it("checks the fields and the licence before uploading anything", async () => {
      const bad: Record<string, string | File>[] = [{ email: "nope" }, { businessName: " " }, { phoneNumber: "" }, { licenseFile: "not a file" }, { licenseFile: new File(["x".repeat(200_000)], "big.pdf") }];
      for (const fields of bad) {
        expect((await submitForm(fields)).status, JSON.stringify(Object.keys(fields))).toBe(400);
      }
      expect(state.uploads).toBe(0);
      expect(await count("signup_requests")).toBe(0);
    });

    it("is rate limited", async () => {
      for (let i = 0; i < 30; i++) await submitForm();
      expect((await submitForm()).status).toBe(429);
    });

    it("the login and sign-up pages learn from /api/auth/providers whether Google sign-up is open", async () => {
      expect(await (await providers.GET()).json()).toEqual({ google: true, googleSignup: true, passwordSignup: true, passwordForOthers: true });
      process.env.GOOGLE_LOGIN_ROLES = "super-admin";
      expect(await (await providers.GET()).json()).toEqual({ google: true, googleSignup: false, passwordSignup: true, passwordForOthers: true });
    });
  });

  describe("continuing with Google", () => {
    it("starts only for the browser that holds the draft's secret", async () => {
      const form = await fillForm();
      expect(where(await startAt(form.body.next!))).toBe("/login?error=signup_invalid"); // no cookie
      const [id] = form.cookie!.split("=")[1].split(".");
      expect(where(await startAt(form.body.next!, `tzs_signup_draft=${id}.${"x".repeat(43)}`))).toBe("/login?error=signup_invalid"); // wrong secret
      expect(where(await startAt(form.body.next!, "tzs_signup_draft=garbage"))).toBe("/login?error=signup_invalid");
      expect(await count("oauth_flows")).toBe(0);
      const ok = await startAt(form.body.next!, form.cookie);
      expect(ok.headers.get("location")).toMatch(/^https:\/\/accounts\.google\.com/);
      expect((await rows(`SELECT purpose, signup_id FROM public.oauth_flows`))[0]).toEqual({ purpose: "signup", signup_id: id });
    });

    it("another draft's secret does not open this draft", async () => {
      const first = await fillForm({ email: "first@gmail.test" });
      const second = await fillForm({ email: "second@gmail.test" });
      expect(where(await startAt(first.body.next!, second.cookie))).toBe("/login?error=signup_invalid");
    });

    it("does not start for an expired draft, or one that Google sign-up has since been closed to", async () => {
      const form = await fillForm();
      await db.query(`UPDATE public.signup_requests SET draft_expires_at = now() - interval '1 minute'`);
      expect(where(await startAt(form.body.next!, form.cookie))).toBe("/login?error=signup_invalid");
      await db.query(`UPDATE public.signup_requests SET draft_expires_at = now() + interval '10 minutes'`);
      process.env.GOOGLE_LOGIN_ROLES = "super-admin";
      expect(where(await startAt(form.body.next!, form.cookie))).toBe("/login?error=signup_unavailable");
    });
  });

  describe("coming back from Google", () => {
    it("creates a PENDING owner: no password, the form's details, the Google identity, the request becomes pending, and nobody is signed in", async () => {
      const { response, form } = await signUp();
      expect(where(response)).toBe("/login?notice=signup_pending");
      const user = (await rows(`SELECT * FROM public.users WHERE email = 'owner@gmail.test'`))[0];
      expect(user.password_hash).toBeNull();
      expect((await rows(`SELECT * FROM public.user_profiles WHERE id = $1`, [user.id]))[0]).toMatchObject({
        role: "restaurant-owner",
        status: "pending",
        business_name: "Druk Cafe",
        phone_number: "17123456",
        business_license_url: "http://storage.test/business-licenses/x-license.pdf",
        employer_business_id: null,
      });
      expect((await rows(`SELECT * FROM public.user_identities WHERE user_id = $1`, [user.id]))[0]).toMatchObject({ provider_subject: "google-owner", email_at_link: "owner@gmail.test" });
      expect((await rows(`SELECT * FROM public.signup_requests`))[0]).toMatchObject({ status: "pending", user_id: user.id, draft_hash: null, draft_expires_at: null });
      expect(await count("sessions")).toBe(0);
      expect(state.jar.get("tzs_session")).toBeUndefined();
      expect(response.headers.getSetCookie().find((c) => c.startsWith("tzs_signup_draft="))).toMatch(/Max-Age=0/i); // the draft cookie is finished with
      expect(form.body.success).toBe(true);
    });

    it("the owner cannot sign in until approved; once approved, Google signs them in to the first setup", async () => {
      await signUp();
      const attempt = async () => {
        const start = await startAt("/api/auth/google/start");
        const google = new URL(start.headers.get("location")!);
        await googleSays(google.searchParams.get("nonce")!);
        return callback(google.searchParams.get("state")!, [setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("="))]);
      };
      expect(where(await attempt())).toBe("/login?error=google_not_approved");
      expect(await count("sessions")).toBe(0);
      await db.query(`UPDATE public.user_profiles SET status = 'approved' WHERE business_name = 'Druk Cafe'`); // what the approval does
      expect(where(await attempt())).toBe("/information-setup");
    });

    it("a rejected request deletes the account and the same person can sign up again", async () => {
      await signUp();
      const userId = (await rows(`SELECT id FROM public.users WHERE email = 'owner@gmail.test'`))[0].id;
      await db.query(`DELETE FROM public.signup_requests WHERE user_id = $1`, [userId]);
      await db.query(`DELETE FROM public.user_profiles WHERE id = $1`, [userId]);
      await db.query(`DELETE FROM public.users WHERE id = $1`, [userId]); // what rejection does; the identity goes with the user
      expect(await count("user_identities")).toBe(0);
      expect(where((await signUp()).response)).toBe("/login?notice=signup_pending");
    });

    it("needs the draft's cookie again: a callback from a browser without it creates nothing and keeps the draft", async () => {
      const { response } = await signUp({}, { dropDraftCookie: true });
      expect(where(response)).toBe("/login?error=signup_invalid");
      expect(await count("user_identities")).toBe(0);
      expect(await rows(`SELECT 1 FROM public.users WHERE email = 'owner@gmail.test'`)).toHaveLength(0);
      expect((await rows(`SELECT status FROM public.signup_requests`))[0].status).toBe("draft");
    });

    it("refuses a different Google e-mail than the form's, or an unverified one; the draft stays for another try", async () => {
      expect(where((await signUp({ email: "someone.else@gmail.test" })).response)).toBe("/login?error=signup_email_mismatch");
      expect(where((await signUp({ email_verified: false })).response)).toBe("/login?error=google_failed");
      expect(await count("user_identities")).toBe(0);
      expect(await rows(`SELECT 1 FROM public.users WHERE email IN ('someone.else@gmail.test', 'owner@gmail.test')`)).toHaveLength(0);
      expect(await rows(`SELECT 1 FROM public.signup_requests WHERE status = 'pending'`)).toHaveLength(0);
    });

    it("refuses an e-mail that already has an account (it is told to sign in) and never touches that account", async () => {
      const { response } = await signUp({ email: "taken@example.test" }, { fields: { email: "taken@example.test" } });
      expect(where(response)).toBe("/login?error=signup_account_exists");
      expect((await rows(`SELECT password_hash IS NOT NULL AS has FROM public.users WHERE id = $1`, [EXISTING]))[0].has).toBe(true);
      expect(await count("user_identities")).toBe(0);
    });

    it("refuses a Google account that already belongs to another account", async () => {
      await db.query(`INSERT INTO public.user_identities (user_id, provider, provider_subject, email_at_link) VALUES ($1, 'google', 'taken-sub', 'x@gmail.test')`, [EXISTING]);
      expect(where((await signUp({ sub: "taken-sub" })).response)).toBe("/login?error=signup_google_in_use");
      expect(await rows(`SELECT 1 FROM public.users WHERE email = 'owner@gmail.test'`)).toHaveLength(0);
    });

    it("refuses a draft that expired while the person was at Google", async () => {
      const form = await fillForm();
      const start = await startAt(form.body.next!, form.cookie);
      const google = new URL(start.headers.get("location")!);
      await googleSays(google.searchParams.get("nonce")!);
      await db.query(`UPDATE public.signup_requests SET draft_expires_at = now() - interval '1 second'`);
      const back = await callback(google.searchParams.get("state")!, [setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("=")), form.cookie]);
      expect(where(back)).toBe("/login?error=signup_invalid");
      expect(await rows(`SELECT 1 FROM public.users WHERE email = 'owner@gmail.test'`)).toHaveLength(0);
    });

    it("a replayed callback is refused and creates nothing more", async () => {
      const form = await fillForm();
      const start = await startAt(form.body.next!, form.cookie);
      const google = new URL(start.headers.get("location")!);
      await googleSays(google.searchParams.get("nonce")!);
      const cookies = [setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("=")), form.cookie];
      expect(where(await callback(google.searchParams.get("state")!, cookies))).toBe("/login?notice=signup_pending");
      expect(where(await callback(google.searchParams.get("state")!, cookies))).toBe("/login?error=google_expired");
      expect(await rows(`SELECT 1 FROM public.users WHERE email = 'owner@gmail.test'`)).toHaveLength(1);
    });

    it("two confirmations racing on one draft make exactly one account", async () => {
      const form = await fillForm();
      const [id, secret] = form.cookie!.split("=")[1].split(".");
      const cookie = { id, secret };
      const results = await Promise.all([
        drafts.confirmSignupWithGoogle({ signupId: id, cookie, subject: "g1", email: "owner@gmail.test" }),
        drafts.confirmSignupWithGoogle({ signupId: id, cookie, subject: "g1", email: "owner@gmail.test" }),
        drafts.confirmSignupWithGoogle({ signupId: id, cookie, subject: "g2", email: "owner@gmail.test" }),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(await rows(`SELECT 1 FROM public.users WHERE email = 'owner@gmail.test'`)).toHaveLength(1);
      expect(await count("user_identities")).toBe(1);
    });

    it("confirmSignupWithGoogle itself refuses a wrong secret, a request that is no longer a draft, and a closed switch", async () => {
      const form = await fillForm();
      const [id, secret] = form.cookie!.split("=")[1].split(".");
      const claims = { signupId: id, subject: "g1", email: "owner@gmail.test" };
      expect(await drafts.confirmSignupWithGoogle({ ...claims, cookie: { id, secret: "x".repeat(43) } })).toEqual({ ok: false, code: "signup_invalid" });
      expect(await drafts.confirmSignupWithGoogle({ ...claims, cookie: null })).toEqual({ ok: false, code: "signup_invalid" });
      process.env.GOOGLE_LOGIN_ROLES = "super-admin";
      expect(await drafts.confirmSignupWithGoogle({ ...claims, cookie: { id, secret } })).toEqual({ ok: false, code: "signup_unavailable" });
      process.env.GOOGLE_LOGIN_ROLES = "super-admin,restaurant-owner";
      expect(await rows(`SELECT 1 FROM public.users WHERE email = 'owner@gmail.test'`)).toHaveLength(0);
      // once it is a real request, the old secret does not open it again
      expect((await drafts.confirmSignupWithGoogle({ ...claims, cookie: { id, secret } })).ok).toBe(true);
      expect(await drafts.confirmSignupWithGoogle({ ...claims, subject: "g2", cookie: { id, secret } })).toEqual({ ok: false, code: "signup_invalid" });
    });

    it("a half-finished confirmation leaves nothing behind", async () => {
      const form = await fillForm();
      const [id, secret] = form.cookie!.split("=")[1].split(".");
      await db.query(`ALTER TABLE public.user_identities ADD CONSTRAINT boom CHECK (provider_subject <> 'boom')`);
      try {
        expect((await drafts.confirmSignupWithGoogle({ signupId: id, cookie: { id, secret }, subject: "boom", email: "owner@gmail.test" })).ok).toBe(false);
      } finally {
        await db.query(`ALTER TABLE public.user_identities DROP CONSTRAINT boom`);
      }
      expect(await rows(`SELECT 1 FROM public.users WHERE email = 'owner@gmail.test'`)).toHaveLength(0);
      expect((await rows(`SELECT status FROM public.signup_requests`))[0].status).toBe("draft");
    });
  });

  describe("the database", () => {
    it("refuses a draft that has no secret, or that already names a user", async () => {
      await expect(db.query(`INSERT INTO public.signup_requests (business_name, email, phone_number, status) VALUES ('a', 'a@b.test', '1', 'draft')`)).rejects.toThrow(/signup_requests_draft_check/);
      await expect(
        db.query(`INSERT INTO public.signup_requests (user_id, business_name, email, phone_number, status, draft_hash, draft_expires_at) VALUES ($1, 'a', 'a@b.test', '1', 'draft', 'h', now())`, [SUPER]),
      ).rejects.toThrow();
    });
  });
});
