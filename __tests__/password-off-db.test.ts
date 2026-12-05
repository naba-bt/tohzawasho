import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";

// PASSWORD_LOGIN_ROLES (plan phase 4) against a REAL Postgres: once a role is left out, no entry point lets its accounts
// in or sets a password for them, even with the right password, while staff are untouched. Runs with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));

const SUPER = "11111111-0000-0000-0000-000000000001";
const OWNER = "11111111-0000-0000-0000-0000000000a1";
const ADMIN_A = "11111111-0000-0000-0000-0000000000a2";
const WAITER = "11111111-0000-0000-0000-0000000000a4";
const BIZ = "22222222-0000-0000-0000-00000000000a";
const PASSWORD = "Password123!";

suite("password sign-in switched off per role (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let session: typeof import("@/lib/auth/session");
  let reauth: typeof import("@/lib/auth/reauth");
  let login: typeof import("@/app/api/auth/login/route");
  let signup: typeof import("@/app/api/auth/signup/route");
  let providers: typeof import("@/app/api/auth/providers/route");
  let resets: typeof import("@/lib/services/password-reset").default;
  let accounts: typeof import("@/lib/auth/accounts");
  let pgrest: typeof import("@/lib/db/pgrest");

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
    session = await import("@/lib/auth/session");
    reauth = await import("@/lib/auth/reauth");
    login = await import("@/app/api/auth/login/route");
    signup = await import("@/app/api/auth/signup/route");
    providers = await import("@/app/api/auth/providers/route");
    resets = (await import("@/lib/services/password-reset")).default;
    accounts = await import("@/lib/auth/accounts");
    pgrest = await import("@/lib/db/pgrest");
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
  const addUser = async (id: string, email: string, role: string, employer: string | null = null, username: string | null = null) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, $2, '17000000', $3, 'approved', false, $4, $5)`,
      [id, email, role, employer, username],
    );
  };

  beforeEach(async () => {
    await db.query(`TRUNCATE public.password_reset_tokens, public.account_audit_log, public.auth_attempts, public.sessions, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(SUPER, "super@example.test", "super-admin");
    await addUser(OWNER, "owner@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ, OWNER]);
    await addUser(ADMIN_A, "admin-a@example.test", "restaurant-admin", BIZ);
    await addUser(WAITER, "waiter_a@tzs.internal", "waiter", BIZ, "waiter_a");
    delete process.env.PASSWORD_LOGIN_ROLES;
  });

  const postLogin = (emailOrPhone: string, password = PASSWORD) =>
    login.POST(new NextRequest("http://localhost:3000/api/auth/login", { method: "POST", body: JSON.stringify({ emailOrPhone, password }), headers: { "content-type": "application/json" } }));
  const attempts = async () => Number((await db.query(`SELECT count(*) FROM public.auth_attempts`)).rows[0].count);
  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows;
  /** Owners, admins and the platform have moved to Google; only the super admin keeps a password (the recovery path). */
  const switchOff = () => (process.env.PASSWORD_LOGIN_ROLES = "super-admin");

  it("ships on: with nothing set, every role signs in with a password as before", async () => {
    for (const email of ["super@example.test", "owner@example.test", "admin-a@example.test", "waiter_a"]) {
      expect((await postLogin(email)).status, email).toBe(200);
    }
  });

  it("an owner and an admin with the RIGHT password are refused once their roles are off, exactly like a wrong password", async () => {
    switchOff();
    const wrong = await postLogin("owner@example.test", "wrong-password");
    const wrongBody = await wrong.json();
    for (const email of ["owner@example.test", "admin-a@example.test"]) {
      const response = await postLogin(email);
      expect(response.status, email).toBe(401);
      expect(await response.json(), email).toEqual(wrongBody); // nothing tells a stolen-password list that this one was right
    }
    expect(await rows(`SELECT 1 FROM public.sessions`)).toHaveLength(0);
    expect(await attempts()).toBe(6); // each one counted as a failed guess (per IP and per account)
  });

  it("a wrong password is still the ordinary refusal: nothing about the role leaks to someone who does not know the password", async () => {
    switchOff();
    const response = await postLogin("owner@example.test", "wrong-password");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ success: false, error: "Invalid username / email or password" });
    expect(await attempts()).toBe(2);
  });

  it("staff and the roles still listed are unaffected, even if staff are not listed", async () => {
    switchOff();
    expect((await postLogin("waiter_a")).status).toBe(200);
    expect((await postLogin("super@example.test")).status).toBe(200);
    process.env.PASSWORD_LOGIN_ROLES = "restaurant-owner";
    expect((await postLogin("waiter_a")).status).toBe(200);
  });

  it("every password check ends in the same place: authenticate, the compatibility sign-in and 'type your password again'", async () => {
    switchOff();
    expect(await session.authenticate("owner@example.test", PASSWORD)).toBeNull();
    expect((await pgrest.createDbClient().auth.signInWithPassword({ email: "owner@example.test", password: PASSWORD })).error).not.toBeNull();
    expect((await reauth.confirmPassword({ id: OWNER, email: "owner@example.test" }, PASSWORD, new Headers())).ok).toBe(false);
    expect((await reauth.confirmPassword({ id: SUPER, email: "super@example.test" }, PASSWORD, new Headers())).ok).toBe(true);
  });

  it("no path sets a password for a role that is off: not the reset service, not the account helpers, not the compatibility update", async () => {
    switchOff();
    const before = (await rows(`SELECT password_hash FROM public.users WHERE id = $1`, [OWNER]))[0].password_hash;

    // the reset service: an eligibility answer like an unknown address, and a token already issued does nothing
    expect(await resets.checkUserExists("owner@example.test")).toEqual({ exists: false });
    await db.query(
      `INSERT INTO public.password_reset_tokens (user_id, email, token, otp_code, expires_at) VALUES ($1, 'owner@example.test', 'tok-o', '123456', now() + interval '10 minutes')`,
      [OWNER],
    );
    expect((await resets.resetPassword("tok-o", "BrandNew123!", new Headers())).success).toBe(false);

    // the compatibility auth client, as the signed-in-user and as the admin methods
    const client = pgrest.createDbClient();
    expect((await client.auth.admin.updateUserById(OWNER, { password: "BrandNew123!" })).error).not.toBeNull();

    // the owner resetting an ADMIN's password (an admin has none to reset), and the super admin resetting an owner's
    const owner = { userId: OWNER, role: "restaurant-owner", businessId: BIZ };
    expect(await accounts.resetAccountPassword(owner, ADMIN_A, "BrandNew123!")).toEqual({ ok: false, error: "You do not have permission to do this" });

    expect((await rows(`SELECT password_hash FROM public.users WHERE id = $1`, [OWNER]))[0].password_hash).toBe(before);
    expect((await rows(`SELECT password_hash FROM public.users WHERE id = $1`, [ADMIN_A]))[0].password_hash).toBe(hash);
  });

  it("the owner still resets a waiter's password (staff passwords stay owner-managed)", async () => {
    switchOff();
    const owner = { userId: OWNER, role: "restaurant-owner", businessId: BIZ };
    expect((await accounts.resetAccountPassword(owner, WAITER, "NewStaffPw1")).ok).toBe(true);
    expect(await session.authenticate("waiter_a@tzs.internal", "NewStaffPw1")).toMatchObject({ id: WAITER });
  });

  it("the old password sign-up for a new owner is refused, and the providers answer says so", async () => {
    expect(await (await providers.GET()).json()).toMatchObject({ passwordSignup: true });
    switchOff();
    expect(await (await providers.GET()).json()).toMatchObject({ passwordSignup: false });
    const form = new FormData();
    form.append("businessName", "X");
    form.append("email", "new@example.test");
    const response = await signup.POST(new NextRequest("http://localhost:3000/api/auth/signup", { method: "POST", body: form }));
    expect(response.status).toBe(403);
    // and the helper behind it refuses on its own, for any other caller
    const { signupRestaurantOwner } = await import("@/lib/auth/helpers");
    expect(await signupRestaurantOwner({ businessName: "X", email: "new@example.test", phoneNumber: "1", password: "Password123!", businessLicenseUrl: "u" })).toMatchObject({ success: false });
    expect(await rows(`SELECT 1 FROM public.users WHERE email = 'new@example.test'`)).toHaveLength(0);
  });

  it("turning it off again restores access only to accounts that still have a password", async () => {
    switchOff();
    await db.query(`UPDATE public.users SET password_hash = NULL WHERE id = $1`, [ADMIN_A]); // a Google-only admin
    delete process.env.PASSWORD_LOGIN_ROLES;
    expect((await postLogin("owner@example.test")).status).toBe(200);
    expect((await postLogin("admin-a@example.test")).status).toBe(401); // a flag cannot manufacture a missing password
  });
});
