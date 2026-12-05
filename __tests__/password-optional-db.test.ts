import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Migration 051: an account can have no password (Google only). Against a REAL Postgres, such an account must be
// refused by every password check, with the dummy password and with an empty one, and a reset link must not give it one.
// Runs with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const WITH_PASSWORD = "11111111-0000-0000-0000-0000000000c1";
const WITHOUT_PASSWORD = "11111111-0000-0000-0000-0000000000c2";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));

suite("accounts with no password (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let session: typeof import("@/lib/auth/session");
  let reauth: typeof import("@/lib/auth/reauth");
  let resets: typeof import("@/lib/services/password-reset").default;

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
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'has@example.test', $2), ($3, 'google@example.test', NULL)`, [
      WITH_PASSWORD,
      bcrypt.hashSync("Password123!", 4),
      WITHOUT_PASSWORD,
    ]);
    for (const id of [WITH_PASSWORD, WITHOUT_PASSWORD]) {
      await db.query(
        `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, 'x', '17000000', 'restaurant-owner', 'approved', false)`,
        [id],
      );
    }
    session = await import("@/lib/auth/session");
    reauth = await import("@/lib/auth/reauth");
    resets = (await import("@/lib/services/password-reset")).default;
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

  it("the column accepts no password", async () => {
    const { rows } = await db.query(`SELECT password_hash IS NULL AS none FROM public.users WHERE id = $1`, [WITHOUT_PASSWORD]);
    expect(rows[0].none).toBe(true);
  });

  it("login refuses it with the dummy password, any password and an empty one", async () => {
    for (const typed of ["not-a-real-password", "Password123!", "", "null"]) {
      expect(await session.authenticate("google@example.test", typed)).toBeNull();
    }
    expect(await session.authenticate("has@example.test", "Password123!")).toMatchObject({ id: WITH_PASSWORD });
  });

  it("'type your password again' refuses it", async () => {
    const result = await reauth.confirmPassword({ id: WITHOUT_PASSWORD, email: "google@example.test" }, "not-a-real-password", new Headers({ "x-forwarded-for": "203.0.113.9" }));
    expect(result.ok).toBe(false);
  });

  it("hasPassword tells the two apart", async () => {
    expect(await session.hasPassword(WITH_PASSWORD)).toBe(true);
    expect(await session.hasPassword(WITHOUT_PASSWORD)).toBe(false);
    expect(await session.hasPassword("11111111-0000-0000-0000-0000000000ff")).toBe(false);
  });

  it("a reset token for it does not set a password, and the account stays without one", async () => {
    await db.query(
      `INSERT INTO public.password_reset_tokens (user_id, email, token, otp_code, expires_at) VALUES ($1, 'google@example.test', 'tok-g', '123456', now() + interval '10 minutes')`,
      [WITHOUT_PASSWORD],
    );
    const result = await resets.resetPassword("tok-g", "BrandNew123!", new Headers());
    expect(result.success).toBe(false);
    expect(await session.hasPassword(WITHOUT_PASSWORD)).toBe(false);
    expect(await session.authenticate("google@example.test", "BrandNew123!")).toBeNull();
  });

  it("the reset eligibility check answers as it does for an unknown address", async () => {
    expect(await resets.checkUserExists("google@example.test")).toEqual({ exists: false });
    expect(await resets.checkUserExists("has@example.test")).toMatchObject({ exists: true, userId: WITH_PASSWORD });
  });
});
