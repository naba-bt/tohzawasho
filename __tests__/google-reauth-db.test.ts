import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { generateKeyPair, SignJWT } from "jose";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";

// "Confirm with Google" (phase 4) against a REAL Postgres: an owner whose password is switched off confirms with the
// Google account they linked, and for ten minutes the staff-credential actions accept it. Wrong Google account, another
// session, an expired confirmation and a replayed callback all fail. The test plays Google as google-signin-db.test.ts does.

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  idToken: "",
  keys: null as null | (() => Promise<CryptoKey>),
  actor: { role: "restaurant-owner", userId: "11111111-0000-0000-0000-0000000000a1" },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name) } : undefined),
    set: (name: string, value: string) => void state.jar.set(name, value),
    delete: (name: string) => void state.jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.5" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/auth/google/oidc", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/auth/google/oidc")>();
  return {
    ...real,
    exchangeCode: vi.fn(async () => state.idToken),
    verifyIdToken: (token: string, expected: { clientId: string; nonce: string }) => real.verifyIdToken(token, expected, state.keys as never),
  };
});
vi.mock("@/lib/auth/roles", async (original) => {
  const real = await original<typeof import("@/lib/auth/roles")>();
  return {
    ...real,
    requirePermission: async () => ({ ok: true as const, userId: state.actor.userId, businessId: "22222222-0000-0000-0000-00000000000a", role: state.actor.role }),
  };
});

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const APP = "http://localhost:3000";
const OWNER = "11111111-0000-0000-0000-0000000000a1";
const OTHER_OWNER = "11111111-0000-0000-0000-0000000000b1";
const WAITER = "11111111-0000-0000-0000-0000000000a4";
const BIZ = "22222222-0000-0000-0000-00000000000a";
const PASSWORD = "Password123!";

suite("confirm with Google (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let handlers: typeof import("@/lib/auth/google/handlers");
  let session: typeof import("@/lib/auth/session");
  let reauth: typeof import("@/lib/auth/reauth");
  let employee: typeof import("@/lib/actions/employee/actions");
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
    reauth = await import("@/lib/auth/reauth");
    employee = await import("@/lib/actions/employee/actions");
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
  const addUser = async (id: string, email: string, role: string, employer: string | null = null, username: string | null = null, password: string | null = hash) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, password]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, $2, '17000000', $3, 'approved', false, $4, $5)`,
      [id, email, role, employer, username],
    );
  };

  beforeEach(async () => {
    await db.query(`TRUNCATE public.account_audit_log, public.oauth_flows, public.user_identities, public.auth_attempts, public.sessions, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(OWNER, "owner@example.test", "restaurant-owner", null, null, null); // Google only
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ, OWNER]);
    await addUser(OTHER_OWNER, "other@example.test", "restaurant-owner", null, null, null);
    await addUser(WAITER, "waiter_a@tzs.internal", "waiter", BIZ, "waiter_a");
    await db.query(`INSERT INTO public.user_identities (user_id, provider, provider_subject, email_at_link) VALUES ($1, 'google', 'owner-sub', 'owner@gmail.test'), ($2, 'google', 'other-sub', 'other@gmail.test')`, [OWNER, OTHER_OWNER]);
    state.jar.clear();
    state.actor = { role: "restaurant-owner", userId: OWNER };
    Object.assign(process.env, {
      GOOGLE_LOGIN_ENABLED: "true",
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_CLIENT_SECRET: "client-secret",
      OAUTH_FLOW_SECRET: "f".repeat(40),
      NEXT_PUBLIC_APP_URL: APP,
      GOOGLE_LOGIN_ROLES: "super-admin,restaurant-owner",
      PASSWORD_LOGIN_ROLES: "super-admin", // owners are off
    });
  });

  const signedInAs = async (userId: string) => {
    state.jar.clear();
    await session.createSession(userId);
  };
  const start = (headers: Record<string, string> = { origin: APP, host: "localhost:3000" }) =>
    handlers.startGoogleReauth(new NextRequest(`${APP}/api/auth/google/reauth`, { method: "POST", headers }));
  const setCookies = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]);
  /** Google's answer. `authTime`: when the person last signed in at Google (seconds ago; null: no such claim). */
  const googleSays = async (nonce: string, sub: string, authAgo: number | null = 5) => {
    state.idToken = await new SignJWT({ nonce, email: "x@gmail.test", email_verified: true, ...(authAgo === null ? {} : { auth_time: Math.floor(Date.now() / 1000) - authAgo }) })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject(sub)
      .setIssuer("https://accounts.google.com")
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  };
  const callback = (flowState: string, cookie?: string) =>
    handlers.handleGoogleCallback(new NextRequest(`${APP}/api/auth/google/callback?code=c&state=${encodeURIComponent(flowState)}`, { headers: cookie ? { cookie } : {} }));
  const where = (response: Response) => {
    const location = new URL(response.headers.get("location") ?? "http://none/");
    return `${location.pathname}${location.search}`;
  };
  /** The whole thing: start, Google answers as `sub`, back to the callback. */
  const confirmAs = async (sub: string, authAgo: number | null = 5) => {
    const started = await start();
    expect(started.status).toBe(200);
    const url = new URL(((await started.clone().json()) as { url: string }).url);
    await googleSays(url.searchParams.get("nonce")!, sub, authAgo);
    return { url, response: await callback(url.searchParams.get("state")!, setCookies(started).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("="))) };
  };
  const reauthedAt = async () => (await db.query(`SELECT reauthed_at FROM public.sessions WHERE user_id = $1`, [OWNER])).rows[0]?.reauthed_at;
  const rename = () => employee.updateWaiterUsername(WAITER, "waiter_b", "");
  const resetPw = () => employee.updateWaiterPassword(WAITER, "NewStaffPw1", "");

  it("an owner with no password is refused the staff-credential actions, and told to confirm with Google", async () => {
    await signedInAs(OWNER);
    expect(await rename()).toMatchObject({ success: false, needsGoogle: true });
    expect(await resetPw()).toMatchObject({ success: false, needsGoogle: true });
    expect(await reauth.confirmationState(OWNER)).toEqual({ mode: "google", confirmed: false, linked: true });
    expect((await db.query(`SELECT username FROM public.user_profiles WHERE id = $1`, [WAITER])).rows[0].username).toBe("waiter_a");
  });

  it("after confirming with the linked Google account, the actions work, for this session only", async () => {
    await signedInAs(OWNER);
    const { response, url } = await confirmAs("owner-sub");
    expect(where(response)).toBe("/owner-dashboard/employee?confirmed=ok");
    expect(url.searchParams.get("prompt")).toBe("login"); // Google asks the person to sign in again
    expect(url.searchParams.get("max_age")).toBe("0"); // and cannot reuse a session it already held, even if prompt is dropped
    expect(await reauthedAt()).not.toBeNull();
    expect(await reauth.confirmationState(OWNER)).toEqual({ mode: "google", confirmed: true, linked: true });
    expect(await resetPw()).toMatchObject({ success: true });
    expect(await rename()).toMatchObject({ success: true });

    await signedInAs(OWNER); // another session of the same owner has not confirmed
    expect(await rename()).toMatchObject({ success: false, needsGoogle: true });
  });

  it("confirms whether or not Google says when the person last signed in (it leaves auth_time out by default and cannot force a fresh sign-in)", async () => {
    await signedInAs(OWNER);
    for (const authAgo of [null, 5, 3600]) {
      const { response } = await confirmAs("owner-sub", authAgo);
      expect(where(response), String(authAgo)).toBe("/owner-dashboard/employee?confirmed=ok");
      expect(await reauth.confirmationState(OWNER)).toEqual({ mode: "google", confirmed: true, linked: true });
      await db.query(`UPDATE public.sessions SET reauthed_at = NULL`);
    }
  });

  it("a token Google sends that cannot be trusted confirms nothing, and the person goes back to the page that asked, not to the login page", async () => {
    await signedInAs(OWNER);
    const started = await start();
    const url = new URL(((await started.clone().json()) as { url: string }).url);
    await googleSays("not-the-nonce", "owner-sub"); // a token for another flow
    const response = await callback(url.searchParams.get("state")!, setCookies(started).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("=")));
    expect(where(response)).toBe("/owner-dashboard/employee?confirmed=failed");
    expect(await reauthedAt()).toBeNull();
    expect(await reauth.confirmationState(OWNER)).toEqual({ mode: "google", confirmed: false, linked: true });
  });

  it("a confirmation runs out after ten minutes", async () => {
    await signedInAs(OWNER);
    await confirmAs("owner-sub");
    await db.query(`UPDATE public.sessions SET reauthed_at = now() - interval '11 minutes'`);
    expect(await rename()).toMatchObject({ success: false, needsGoogle: true });
    await db.query(`UPDATE public.sessions SET reauthed_at = now() - interval '9 minutes'`);
    expect(await rename()).toMatchObject({ success: true });
  });

  it("a different Google account does not confirm, even one that is linked to another account here", async () => {
    await signedInAs(OWNER);
    const { response } = await confirmAs("other-sub");
    expect(where(response)).toBe("/owner-dashboard/employee?confirmed=wrong_account");
    expect(await reauthedAt()).toBeNull();
    expect(await rename()).toMatchObject({ success: false, needsGoogle: true });
  });

  it("refuses to start without being signed in, from another site, without a linked Google account, or while Google is off", async () => {
    expect((await start()).status).toBe(401);
    await signedInAs(OWNER);
    expect((await start({ origin: "https://evil.example", host: "localhost:3000" })).status).toBe(403);
    expect((await start({ host: "localhost:3000" })).status).toBe(403);
    await db.query(`DELETE FROM public.user_identities WHERE user_id = $1`, [OWNER]);
    expect((await start()).status).toBe(409);
    process.env.GOOGLE_LOGIN_ENABLED = "false";
    expect((await start()).status).toBe(404);
    expect((await db.query(`SELECT 1 FROM public.oauth_flows`)).rowCount).toBe(0);
  });

  it("the person who starts must be the one who finishes: another user signed in at the callback confirms nothing", async () => {
    await signedInAs(OWNER);
    const started = await start();
    const url = new URL(((await started.clone().json()) as { url: string }).url);
    await googleSays(url.searchParams.get("nonce")!, "owner-sub");
    await signedInAs(OTHER_OWNER); // the browser's session changed in between
    const response = await callback(url.searchParams.get("state")!, setCookies(started).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("=")));
    expect(where(response)).toBe("/login?error=google_session");
    expect((await db.query(`SELECT reauthed_at FROM public.sessions`)).rows.every((r) => r.reauthed_at === null)).toBe(true);
  });

  it("a replayed callback is refused", async () => {
    await signedInAs(OWNER);
    const started = await start();
    const url = new URL(((await started.clone().json()) as { url: string }).url);
    await googleSays(url.searchParams.get("nonce")!, "owner-sub");
    const cookie = setCookies(started).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("="));
    expect(where(await callback(url.searchParams.get("state")!, cookie))).toContain("confirmed=ok");
    expect(where(await callback(url.searchParams.get("state")!, cookie))).toBe("/login?error=google_expired");
  });

  it("where Google is on for the role, an owner who also has a password is still asked for Google, and a correct password does not stand in", async () => {
    process.env.PASSWORD_LOGIN_ROLES = ""; // everyone has a password again
    await db.query(`UPDATE public.users SET password_hash = $2 WHERE id = $1`, [OWNER, hash]);
    await signedInAs(OWNER);
    expect(await reauth.confirmationState(OWNER)).toEqual({ mode: "google", confirmed: false, linked: true });
    expect(await employee.updateWaiterUsername(WAITER, "waiter_b", PASSWORD)).toMatchObject({ success: false, needsGoogle: true });
    expect((await db.query(`SELECT username FROM public.user_profiles WHERE id = $1`, [WAITER])).rows[0].username).toBe("waiter_a");
  });

  it("an owner who has not linked Google yet is told so (state says linked: false) and cannot start the confirmation", async () => {
    await db.query(`DELETE FROM public.user_identities WHERE user_id = $1`, [OWNER]);
    await signedInAs(OWNER);
    expect(await reauth.confirmationState(OWNER)).toEqual({ mode: "google", confirmed: false, linked: false });
    expect((await start()).status).toBe(409);
  });

  it("where Google is off for the role (or off altogether), a password is how it is confirmed", async () => {
    process.env.PASSWORD_LOGIN_ROLES = ""; // everyone has a password
    process.env.GOOGLE_LOGIN_ROLES = "super-admin"; // owners are not on Google
    await db.query(`UPDATE public.users SET password_hash = $2 WHERE id = $1`, [OWNER, hash]);
    await signedInAs(OWNER);
    expect(await reauth.confirmationState(OWNER)).toMatchObject({ mode: "password", confirmed: false });
    expect(await employee.updateWaiterUsername(WAITER, "waiter_b", "wrong")).toMatchObject({ success: false, error: "Incorrect password" });
    expect(await employee.updateWaiterUsername(WAITER, "waiter_b", PASSWORD)).toMatchObject({ success: true });
  });

  it("under the default settings, an account with no password (an invited admin, a Google sign-up) is asked for Google, not for a password it does not have", async () => {
    process.env.PASSWORD_LOGIN_ROLES = ""; // every role takes a password
    await db.query(`UPDATE public.users SET password_hash = NULL WHERE id = $1`, [OWNER]);
    await signedInAs(OWNER);
    expect(await reauth.confirmationState(OWNER)).toEqual({ mode: "google", confirmed: false, linked: true });
    expect(await employee.updateWaiterUsername(WAITER, "waiter_b", "anything")).toMatchObject({ success: false, needsGoogle: true });
  });

  it("a password cannot stand in for Google once the role is off, even a correct one from before", async () => {
    await db.query(`UPDATE public.users SET password_hash = $2 WHERE id = $1`, [OWNER, hash]); // still has an old password hash
    await signedInAs(OWNER);
    expect(await employee.updateWaiterUsername(WAITER, "waiter_b", PASSWORD)).toMatchObject({ success: false, needsGoogle: true });
  });

  it("the flow table refuses a reauth flow that names no account", async () => {
    await expect(
      db.query(`INSERT INTO public.oauth_flows (state_hash, browser_hash, purpose, nonce, code_verifier_enc, expires_at) VALUES ('s', 'b', 'reauth', 'n', 'v', now() + interval '1 minute')`),
    ).rejects.toThrow(/oauth_flows_reauth_needs_user/);
  });
});
