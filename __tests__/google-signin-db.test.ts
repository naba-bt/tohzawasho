import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { generateKeyPair, SignJWT } from "jose";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";

// Google sign-in (phase 3a) against a REAL Postgres: linking Google to an existing account, signing in with it,
// and everything that must be refused. The test plays Google: it reads the nonce from the authorization URL and
// signs an ID token with its own key; the real verification code then checks signature, issuer, audience, expiry
// and nonce. Only the network call to Google's token endpoint is replaced. Runs with TEST_DATABASE_ADMIN_URL
// (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  idToken: "",
  keys: null as null | (() => Promise<CryptoKey>),
  exchanged: 0,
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
    exchangeCode: vi.fn(async () => {
      state.exchanged += 1;
      return state.idToken;
    }),
    // The real verification, against the key this test made.
    verifyIdToken: (token: string, expected: { clientId: string; nonce: string }) =>
      real.verifyIdToken(token, expected, state.keys as never),
  };
});

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const APP = "http://localhost:3000";
const PASSWORD = "Password123!";

const OWNER = "11111111-0000-0000-0000-00000000000a";
const OWNER_B = "11111111-0000-0000-0000-00000000000b";
const ADMIN = "11111111-0000-0000-0000-0000000000ad";
const WAITER = "11111111-0000-0000-0000-0000000000a1";
const PENDING = "11111111-0000-0000-0000-0000000000f1";
const BIZ_A = "22222222-0000-0000-0000-00000000000a";

suite("Google sign-in (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let handlers: typeof import("@/lib/auth/google/handlers");
  let session: typeof import("@/lib/auth/session");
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
    session = await import("@/lib/auth/session");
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

  const hash = bcrypt.hashSync(PASSWORD, 4);
  const addUser = async (id: string, email: string, role: string, status = "approved", extra: { employer?: string; username?: string } = {}) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, $2, '17000000', $3, $4, false, $5, $6)`,
      [id, `Biz ${email}`, role, status, extra.employer ?? null, extra.username ?? null],
    );
  };

  beforeEach(async () => {
    await db.query(`TRUNCATE public.sessions, public.user_identities, public.oauth_flows, public.auth_attempts, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(OWNER, "owner@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ_A, OWNER]);
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner");
    await addUser(ADMIN, "admin@example.test", "super-admin");
    await addUser(WAITER, "waiter1@tzs.internal", "waiter", "approved", { employer: BIZ_A, username: "waiter1" });
    await addUser(PENDING, "pending@example.test", "restaurant-owner", "pending");

    state.jar.clear();
    state.idToken = "";
    state.exchanged = 0;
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

  // --- the parts of a browser and of Google this test plays -------------------------------------------------

  const setCookies = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]);
  const flowCookie = (response: Response) => setCookies(response).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("="));
  const where = (response: Response) => {
    const location = new URL(response.headers.get("location") ?? "http://none/");
    return `${location.pathname}${location.search}`;
  };

  const signedInAs = async (userId: string) => {
    state.jar.clear();
    await session.createSession(userId);
  };

  const startSignIn = async () => {
    const response = await handlers.startGoogleSignIn(new NextRequest(`${APP}/api/auth/google/start`));
    const google = new URL(response.headers.get("location")!);
    return { response, google, state: google.searchParams.get("state")!, nonce: google.searchParams.get("nonce")!, cookie: flowCookie(response) };
  };

  const startLink = async (password = PASSWORD) => {
    const response = await handlers.linkGoogleAccount(
      new NextRequest(`${APP}/api/auth/google/link`, { method: "POST", body: JSON.stringify({ password }), headers: { "content-type": "application/json", origin: APP } }),
    );
    const body = (await response.clone().json()) as { success: boolean; url?: string };
    const google = body.url ? new URL(body.url) : null;
    return { response, body, state: google?.searchParams.get("state") ?? "", nonce: google?.searchParams.get("nonce") ?? "", cookie: flowCookie(response) };
  };

  type Claims = { sub?: string; email?: string; hd?: string; nonce?: string; email_verified?: boolean };
  const googleSays = async (nonce: string, claims: Claims = {}) => {
    state.idToken = await new SignJWT({ nonce: claims.nonce ?? nonce, email: claims.email ?? "someone@gmail.test", email_verified: claims.email_verified ?? true, ...(claims.hd ? { hd: claims.hd } : {}) })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject(claims.sub ?? "google-sub-1")
      .setIssuer("https://accounts.google.com")
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  };

  const callback = (flowState: string, cookie?: string) =>
    handlers.handleGoogleCallback(
      new NextRequest(`${APP}/api/auth/google/callback?code=auth-code&state=${encodeURIComponent(flowState)}`, { headers: cookie ? { cookie } : {} }),
    );

  /** A whole sign-in: start, Google answers with these claims, the browser comes back with its cookie. */
  const signInWith = async (claims: Claims = {}, options: { dropCookie?: boolean } = {}) => {
    const start = await startSignIn();
    await googleSays(start.nonce, claims);
    return callback(start.state, options.dropCookie ? undefined : start.cookie);
  };

  /** A whole link, as the signed-in user: password, Google answers, back to the callback. */
  const linkWith = async (claims: Claims = {}) => {
    const link = await startLink();
    expect(link.body.success).toBe(true);
    await googleSays(link.nonce, claims);
    return callback(link.state, link.cookie);
  };

  const count = async (table: string) => Number((await db.query(`SELECT count(*) FROM public.${table}`)).rows[0].count);
  const link = (userId: string, subject: string, email = "x@gmail.test") =>
    db.query(`INSERT INTO public.user_identities (user_id, provider, provider_subject, email_at_link) VALUES ($1, 'google', $2, $3)`, [userId, subject, email]);

  // --- start ------------------------------------------------------------------------------------------------

  describe("starting", () => {
    it("sends the visitor to Google with state, nonce and an S256 challenge, and stores only hashes and an encrypted verifier", async () => {
      const start = await startSignIn();
      expect(start.google.origin + start.google.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
      expect(start.google.searchParams.get("redirect_uri")).toBe(`${APP}/api/auth/google/callback`);
      expect(start.google.searchParams.get("scope")).toBe("openid email profile");
      expect(start.google.searchParams.get("code_challenge_method")).toBe("S256");

      const row = (await db.query(`SELECT * FROM public.oauth_flows`)).rows[0];
      expect(row.purpose).toBe("sign-in");
      expect(row.state_hash).not.toBe(start.state);
      expect(row.browser_hash).not.toBe(start.cookie?.split("=")[1]);
      expect(row.code_verifier_enc.startsWith("v1.")).toBe(true);
      // Both times are the database's: its clock can be ahead of this computer's (Docker), so Date.now() is not compared.
      expect(new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()).toBe(10 * 60 * 1000);
    });

    it("sets an httpOnly browser-binding cookie scoped to the Google routes, one per flow", async () => {
      const first = await startSignIn();
      const second = await startSignIn();
      const line = first.response.headers.getSetCookie().find((c) => c.startsWith("tzs_oauth_"))!;
      expect(line).toMatch(/HttpOnly/i);
      expect(line).toMatch(/SameSite=lax/i);
      expect(line).toMatch(/Path=\/api\/auth\/google/);
      expect(first.cookie!.split("=")[0]).not.toBe(second.cookie!.split("=")[0]); // two tabs never overwrite each other
    });

    it("does nothing while Google sign-in is off", async () => {
      process.env.GOOGLE_LOGIN_ENABLED = "false";
      const response = await handlers.startGoogleSignIn(new NextRequest(`${APP}/api/auth/google/start`));
      expect(where(response)).toBe("/login?error=google_disabled");
      expect(await count("oauth_flows")).toBe(0);
    });

    it("is not something another site can send visitors to: a cross-site request is refused and uses none of their quota", async () => {
      for (let i = 0; i < 40; i++) {
        const response = await handlers.startGoogleSignIn(new NextRequest(`${APP}/api/auth/google/start`, { headers: { "sec-fetch-site": "cross-site" } }));
        expect(where(response)).toBe("/login?error=google_failed");
      }
      expect(await count("oauth_flows")).toBe(0);
      expect(await count("auth_attempts")).toBe(0);
      for (const site of ["same-origin", "same-site", "none"]) {
        const response = await handlers.startGoogleSignIn(new NextRequest(`${APP}/api/auth/google/start`, { headers: { "sec-fetch-site": site } }));
        expect(response.headers.get("location") ?? "", site).toContain("accounts.google.com");
      }
    });

    it("is rate limited", async () => {
      for (let i = 0; i < 30; i++) await startSignIn();
      const response = await handlers.startGoogleSignIn(new NextRequest(`${APP}/api/auth/google/start`));
      expect(where(response)).toBe("/login?error=google_busy");
    });
  });

  // --- link, then sign in -----------------------------------------------------------------------------------

  describe("linking and signing in", () => {
    it("links Google to a signed-in owner, then that Google account signs in as the owner", async () => {
      await signedInAs(OWNER);
      const linked = await linkWith({ sub: "owner-google", email: "owner.personal@gmail.test" });
      expect(where(linked)).toBe("/owner-dashboard/profile?google=linked");
      const identity = (await db.query(`SELECT * FROM public.user_identities`)).rows[0];
      expect(identity).toMatchObject({ user_id: OWNER, provider: "google", provider_subject: "owner-google", email_at_link: "owner.personal@gmail.test" });

      state.jar.clear(); // a new browser
      const signedIn = await signInWith({ sub: "owner-google", email: "owner.personal@gmail.test" });
      expect(where(signedIn)).toBe("/owner-dashboard");
      expect(state.jar.get(session.SESSION_COOKIE)).toBeTruthy();
      const user = await session.getSessionUser();
      expect(user?.id).toBe(OWNER);
      expect((await db.query(`SELECT last_sign_in_at FROM public.user_identities`)).rows[0].last_sign_in_at).not.toBeNull();
    });

    it("lands the super admin on the platform dashboard", async () => {
      await link(ADMIN, "admin-google");
      const response = await signInWith({ sub: "admin-google" });
      expect(where(response)).toBe("/super-admin-dashboard/dashboard");
    });

    it("still signs in when the e-mail on the Google account has changed: the account is found by sub", async () => {
      await link(OWNER, "owner-google", "old@gmail.test");
      const response = await signInWith({ sub: "owner-google", email: "completely-new@gmail.test" });
      expect(where(response)).toBe("/owner-dashboard");
      expect((await session.getSessionUser())?.id).toBe(OWNER);
    });

    it("replaces the session this browser already had", async () => {
      await link(OWNER, "owner-google");
      await signedInAs(OWNER_B);
      const old = state.jar.get(session.SESSION_COOKIE)!;
      await signInWith({ sub: "owner-google" });
      expect(state.jar.get(session.SESSION_COOKIE)).not.toBe(old);
      expect(await count("sessions")).toBe(1); // the old row is gone, the new one is the owner's
      expect((await session.getSessionUser())?.id).toBe(OWNER);
    });
  });

  // --- what must not sign in --------------------------------------------------------------------------------

  describe("refusing", () => {
    it("an unknown Google account: nothing is created, and the e-mail matching an account changes nothing", async () => {
      const response = await signInWith({ sub: "stranger", email: "owner@example.test" }); // same e-mail as the owner
      expect(where(response)).toBe("/login?error=google_not_linked");
      expect(state.jar.get(session.SESSION_COOKIE)).toBeUndefined();
      expect(await count("sessions")).toBe(0);
      expect(await count("user_identities")).toBe(0);
      expect(await count("users")).toBe(5); // no account was created or matched
    });

    it("a replayed callback: the flow is used up", async () => {
      await link(OWNER, "owner-google");
      const start = await startSignIn();
      await googleSays(start.nonce, { sub: "owner-google" });
      expect(where(await callback(start.state, start.cookie))).toBe("/owner-dashboard");
      state.jar.clear();
      expect(where(await callback(start.state, start.cookie))).toBe("/login?error=google_expired");
      expect(await count("sessions")).toBe(1);
      expect(state.exchanged).toBe(1); // Google was asked once
    });

    it("a callback without this browser's cookie, and does not use the flow up", async () => {
      await link(OWNER, "owner-google");
      const start = await startSignIn();
      await googleSays(start.nonce, { sub: "owner-google" });
      expect(where(await callback(start.state, undefined))).toBe("/login?error=google_expired");
      expect(where(await callback(start.state, `${start.cookie!.split("=")[0]}=wrong-token`))).toBe("/login?error=google_expired");
      expect(state.exchanged).toBe(0);
      // the right browser can still finish
      expect(where(await callback(start.state, start.cookie))).toBe("/owner-dashboard");
    });

    it("a state nobody started", async () => {
      expect(where(await callback("made-up-state", "tzs_oauth_0000000000000000=x"))).toBe("/login?error=google_expired");
    });

    it("an expired flow", async () => {
      await link(OWNER, "owner-google");
      const start = await startSignIn();
      await db.query(`UPDATE public.oauth_flows SET expires_at = now() - interval '1 second'`);
      await googleSays(start.nonce, { sub: "owner-google" });
      expect(where(await callback(start.state, start.cookie))).toBe("/login?error=google_expired");
      expect(await count("sessions")).toBe(0);
    });

    it("a token with another flow's nonce", async () => {
      await link(OWNER, "owner-google");
      const response = await signInWith({ sub: "owner-google", nonce: "a-nonce-from-another-flow" });
      expect(where(response)).toBe("/login?error=google_failed");
      expect(await count("sessions")).toBe(0);
    });

    it("an unverified e-mail", async () => {
      await link(OWNER, "owner-google");
      expect(where(await signInWith({ sub: "owner-google", email_verified: false }))).toBe("/login?error=google_failed");
      expect(await count("sessions")).toBe(0);
    });

    it("Google saying no", async () => {
      const start = await startSignIn();
      const response = await handlers.handleGoogleCallback(
        new NextRequest(`${APP}/api/auth/google/callback?error=access_denied&state=${start.state}`, { headers: { cookie: start.cookie! } }),
      );
      expect(where(response)).toBe("/login?error=google_denied");
    });

    it("an account that is not approved", async () => {
      await link(PENDING, "pending-google");
      expect(where(await signInWith({ sub: "pending-google" }))).toBe("/login?error=google_not_approved");
      await db.query(`UPDATE public.user_profiles SET status = 'rejected' WHERE id = $1`, [OWNER]);
      await link(OWNER, "owner-google");
      expect(where(await signInWith({ sub: "owner-google" }))).toBe("/login?error=google_not_approved");
      expect(await count("sessions")).toBe(0);
    });

    it("a restaurant's admin while its plan has no staff accounts, and signs them in again when it does", async () => {
      const MANAGER = "11111111-0000-0000-0000-0000000000a2";
      await addUser(MANAGER, "manager@example.test", "restaurant-admin", "approved", { employer: BIZ_A });
      await link(MANAGER, "manager-google");
      process.env.GOOGLE_LOGIN_ROLES = "restaurant-owner,restaurant-admin";
      process.env.SUBSCRIPTIONS_ENFORCED = "true";
      try {
        const subscription = (plan: string, days: number) =>
          db.query(`UPDATE public.subscriptions SET plan = $2, paid_until = public.billing_today() + $3::int, trial_ends_on = NULL WHERE business_id = $1`, [BIZ_A, plan, days]);
        await subscription("basic", 20);
        expect(where(await signInWith({ sub: "manager-google" }))).toBe("/login?error=plan_no_staff");
        await subscription("premium", -8);
        expect(where(await signInWith({ sub: "manager-google" }))).toBe("/login?error=plan_ended");
        expect(await count("sessions")).toBe(0);
        await link(OWNER, "owner-google");
        expect(where(await signInWith({ sub: "owner-google" }))).toMatch(/^\/owner-dashboard/); // the owner gets in, to pay
        await subscription("premium", 20);
        expect(where(await signInWith({ sub: "manager-google" }))).toBe("/owner-dashboard");
      } finally {
        delete process.env.SUBSCRIPTIONS_ENFORCED;
      }
    });

    it("staff, even with a linked identity and even when the list names them", async () => {
      await link(WAITER, "waiter-google");
      process.env.GOOGLE_LOGIN_ROLES = "waiter,kitchen,bar,restaurant-owner,super-admin";
      expect(where(await signInWith({ sub: "waiter-google" }))).toBe("/login?error=google_not_allowed");
      expect(await count("sessions")).toBe(0);
    });

    it("a role that is no longer on the list, though its Google account is linked", async () => {
      await link(ADMIN, "admin-google");
      process.env.GOOGLE_LOGIN_ROLES = "restaurant-owner";
      expect(where(await signInWith({ sub: "admin-google" }))).toBe("/login?error=google_not_allowed");
      expect(await count("sessions")).toBe(0);
    });

    it("a platform account from the wrong Workspace domain, when a domain is required", async () => {
      await link(ADMIN, "admin-google");
      process.env.GOOGLE_PLATFORM_DOMAIN = "example.test";
      expect(where(await signInWith({ sub: "admin-google", hd: "other.test" }))).toBe("/login?error=google_not_allowed");
      expect(where(await signInWith({ sub: "admin-google" }))).toBe("/login?error=google_not_allowed");
      expect(where(await signInWith({ sub: "admin-google", hd: "example.test" }))).toBe("/super-admin-dashboard/dashboard");
    });

    it("a flow cannot be turned into an invite or signup flow without naming its invitation or signup request", async () => {
      const start = await startSignIn();
      await expect(db.query(`UPDATE public.oauth_flows SET purpose = 'invite'`)).rejects.toThrow(/oauth_flows_invite_needs_invite/);
      await expect(db.query(`UPDATE public.oauth_flows SET purpose = 'signup'`)).rejects.toThrow(/oauth_flows_signup_needs_signup/);
      // the flow is still an ordinary sign-in flow, and an unknown Google account still creates nothing
      await googleSays(start.nonce, { sub: "new-person" });
      expect(where(await callback(start.state, start.cookie))).toBe("/login?error=google_not_linked");
      expect(await count("users")).toBe(5);
      expect(await count("user_identities")).toBe(0);
    });
  });

  // --- linking rules ----------------------------------------------------------------------------------------

  describe("linking", () => {
    it("needs a signed-in user", async () => {
      const response = await handlers.linkGoogleAccount(new NextRequest(`${APP}/api/auth/google/link`, { method: "POST", body: JSON.stringify({ password: PASSWORD }), headers: { origin: APP } }));
      expect(response.status).toBe(401);
      expect(await count("oauth_flows")).toBe(0);
    });

    it("refuses a request from another site or from no browser at all, before it looks at the password", async () => {
      for (const origin of ["https://evil.example", undefined]) {
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (origin) headers.origin = origin;
        const response = await handlers.linkGoogleAccount(new NextRequest(`${APP}/api/auth/google/link`, { method: "POST", body: JSON.stringify({ password: PASSWORD }), headers }));
        expect(response.status, String(origin)).toBe(403);
      }
      expect(await count("oauth_flows")).toBe(0);
      expect(await count("auth_attempts")).toBe(0); // the password was never looked at
    });

    it("needs the password again, throttles guesses and creates no flow for a wrong one", async () => {
      await signedInAs(OWNER);
      const wrong = await startLink("not-the-password");
      expect(wrong.response.status).toBe(401);
      expect(wrong.cookie).toBeUndefined();
      expect(await count("oauth_flows")).toBe(0);

      for (let i = 0; i < 4; i++) await startLink("still-wrong");
      const locked = await startLink(PASSWORD); // even the right one waits once the account is throttled
      expect(locked.response.status).toBe(429);
      expect(await count("oauth_flows")).toBe(0);
    });

    it("is not offered to staff, nor to a role that is not on the list", async () => {
      await signedInAs(WAITER);
      expect((await startLink()).response.status).toBe(403);
      process.env.GOOGLE_LOGIN_ROLES = "restaurant-owner";
      await signedInAs(ADMIN);
      expect((await startLink()).response.status).toBe(403);
      expect(await count("oauth_flows")).toBe(0);
    });

    it("refuses a second Google account for an account that already has one", async () => {
      await link(OWNER, "first-google");
      await signedInAs(OWNER);
      expect((await startLink()).response.status).toBe(409);
    });

    it("never moves a Google account that belongs to someone else", async () => {
      await link(OWNER_B, "shared-google");
      await signedInAs(OWNER);
      const response = await linkWith({ sub: "shared-google", email: "owner@example.test" });
      expect(where(response)).toBe("/owner-dashboard/profile?google=in_use");
      const rows = (await db.query(`SELECT user_id FROM public.user_identities WHERE provider_subject = 'shared-google'`)).rows;
      expect(rows).toEqual([{ user_id: OWNER_B }]);
      state.jar.clear();
      // and signing in with it is still B's, not the owner's
      const signedIn = await signInWith({ sub: "shared-google", email: "owner@example.test" });
      expect(where(signedIn)).toBe("/owner-dashboard");
      expect((await session.getSessionUser())?.id).toBe(OWNER_B);
    });

    it("links to the account that started it, not to whoever is signed in when Google answers", async () => {
      await signedInAs(OWNER);
      const link1 = await startLink();
      await googleSays(link1.nonce, { sub: "google-for-owner" });
      await signedInAs(OWNER_B); // someone else is signed in by the time the browser comes back
      expect(where(await callback(link1.state, link1.cookie))).toBe("/login?error=google_session");
      expect(await count("user_identities")).toBe(0);
    });

    it("needs a session at the callback too", async () => {
      await signedInAs(OWNER);
      const link1 = await startLink();
      await googleSays(link1.nonce, { sub: "google-for-owner" });
      state.jar.clear();
      expect(where(await callback(link1.state, link1.cookie))).toBe("/login?error=google_session");
      expect(await count("user_identities")).toBe(0);
    });

    it("sends the super admin back to their own account page", async () => {
      await signedInAs(ADMIN);
      expect(where(await linkWith({ sub: "admin-google" }))).toBe("/super-admin-dashboard/account?google=linked");
    });

    it("respects the Workspace domain rule for platform accounts", async () => {
      process.env.GOOGLE_PLATFORM_DOMAIN = "example.test";
      await signedInAs(ADMIN);
      expect(where(await linkWith({ sub: "admin-google", hd: "other.test" }))).toBe("/super-admin-dashboard/account?google=not_allowed");
      expect(await count("user_identities")).toBe(0);
    });
  });

  // --- status and the table rules ---------------------------------------------------------------------------

  describe("status and the table's own rules", () => {
    it("tells the account screen what it needs", async () => {
      expect((await handlers.googleAccountStatus()).status).toBe(401);
      await signedInAs(OWNER);
      expect(await (await handlers.googleAccountStatus()).json()).toEqual({ success: true, configured: true, eligible: true, linked: false, email: null });
      await link(OWNER, "owner-google", "me@gmail.test");
      expect(await (await handlers.googleAccountStatus()).json()).toMatchObject({ linked: true, email: "me@gmail.test" });
      await signedInAs(WAITER);
      expect(await (await handlers.googleAccountStatus()).json()).toMatchObject({ eligible: false, linked: false });
    });

    it("holds one identity per Google account and one per user, in the database itself", async () => {
      await link(OWNER, "g1");
      await expect(link(OWNER_B, "g1")).rejects.toThrow(/user_identities_subject_key/);
      await expect(link(OWNER, "g2")).rejects.toThrow(/user_identities_user_provider_key/);
    });

    it("refuses a link flow with no local user, and an unknown purpose", async () => {
      const insert = (purpose: string, user: string | null) =>
        db.query(`INSERT INTO public.oauth_flows (state_hash, browser_hash, purpose, user_id, nonce, code_verifier_enc, expires_at) VALUES ($1, 'b', $2, $3, 'n', 'v', now() + interval '1 minute')`, [randomUUID(), purpose, user]);
      await expect(insert("link", null)).rejects.toThrow(/oauth_flows_link_needs_user/);
      await expect(insert("something-else", OWNER)).rejects.toThrow();
      await insert("link", OWNER);
    });

    it("removes the identity when the account is deleted", async () => {
      await link(OWNER_B, "g-b");
      await db.query(`DELETE FROM public.users WHERE id = $1`, [OWNER_B]);
      expect(await count("user_identities")).toBe(0);
    });
  });
});
