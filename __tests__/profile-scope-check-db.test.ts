import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Migration 053: the role/restaurant rule as a CHECK, added only when no existing row breaks it.
// Runs with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;
const MIGRATION = "056_profile_scope_check.sql";
const dir = path.join(process.cwd(), "db", "local");

suite("migration 056: role and restaurant scope (real database)", () => {
  let admin: pg.Client;
  const dbs: string[] = [];

  async function freshDb(): Promise<pg.Client> {
    const name = `tzs_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await admin.query(`CREATE DATABASE ${name}`);
    dbs.push(name);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${name}`;
    const c = new pg.Client({ connectionString: url.toString() });
    await c.connect();
    // Everything BEFORE 056, so a test can plant old rows the way production data might hold them.
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql" && f < MIGRATION).sort();
    for (const f of files) await c.query(readFileSync(path.join(dir, f), "utf8"));
    return c;
  }

  let n = 0;
  const uuid = () => `22222222-0000-0000-0000-${String(++n).padStart(12, "0")}`;
  async function user(c: pg.Client, role: string, employer: string | null): Promise<string> {
    const id = uuid();
    await c.query("INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')", [id, `${id}@example.test`]);
    await c.query(
      "INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id) VALUES ($1, 'x', '17000000', $2, 'approved', false, $3)",
      [id, role, employer],
    );
    return id;
  }
  async function business(c: pg.Client): Promise<string> {
    const owner = await user(c, "restaurant-owner", null);
    const r = await c.query("INSERT INTO public.business_information (user_id, business_type, location) VALUES ($1, 'cafe', 'x') RETURNING id", [owner]);
    return r.rows[0].id;
  }
  const hasConstraint = async (c: pg.Client) =>
    (await c.query("SELECT 1 FROM pg_constraint WHERE conname = 'user_profiles_scope_check'")).rowCount === 1;
  const run = async (c: pg.Client) => {
    const notices: string[] = [];
    const on = (m: { message?: string }) => notices.push(m.message ?? "");
    c.on("notice", on);
    await c.query(readFileSync(path.join(dir, MIGRATION), "utf8"));
    c.off("notice", on);
    return notices;
  };

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
  });
  afterAll(async () => {
    for (const d of dbs) await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
    await admin.end();
  });

  it("adds the rule when every existing row follows it, and then enforces it", async () => {
    const c = await freshDb();
    const biz = await business(c);
    await user(c, "super-admin", null);
    await user(c, "platform-admin", null);
    await user(c, "restaurant-admin", biz);
    await user(c, "waiter", biz);
    await user(c, "kitchen", biz);
    await user(c, "bar", biz);
    const notices = await run(c);
    expect(await hasConstraint(c)).toBe(true);
    expect(notices.filter((m) => m.includes("056_profile_scope_check"))).toEqual([]);

    // new rows that break it are refused
    await expect(user(c, "waiter", null)).rejects.toThrow(/user_profiles_scope_check/);
    await expect(user(c, "restaurant-admin", null)).rejects.toThrow(/user_profiles_scope_check/);
    await expect(user(c, "super-admin", biz)).rejects.toThrow(/user_profiles_scope_check/);
    await expect(user(c, "platform-admin", biz)).rejects.toThrow(/user_profiles_scope_check/);
    // an owner is not tied to employer_business_id either way
    await user(c, "restaurant-owner", null);
    await user(c, "restaurant-owner", biz);

    // an update that would break it is refused too
    const w = await user(c, "waiter", biz);
    await expect(c.query("UPDATE public.user_profiles SET employer_business_id = NULL WHERE id = $1", [w])).rejects.toThrow(/user_profiles_scope_check/);
    await expect(c.query("UPDATE public.user_profiles SET role = 'super-admin' WHERE id = $1", [w])).rejects.toThrow(/user_profiles_scope_check/);
    // moving a staff member to another restaurant, or changing role together with employer, still works
    const other = await business(c);
    await c.query("UPDATE public.user_profiles SET employer_business_id = $2 WHERE id = $1", [w, other]);
    await c.query("UPDATE public.user_profiles SET role = 'kitchen' WHERE id = $1", [w]);
    await c.end();
  }, 120_000);

  it("does not add it, and does not fail, when an old row breaks the rule (the deploy goes on)", async () => {
    const c = await freshDb();
    const biz = await business(c);
    const orphan = await user(c, "waiter", null); // staff with no restaurant
    const stray = await user(c, "super-admin", biz); // platform user with a restaurant
    await user(c, "waiter", biz);
    const notices = await run(c);
    expect(await hasConstraint(c)).toBe(false);
    expect(notices.some((m) => m.includes("2 user_profiles row(s)"))).toBe(true);
    // old rows still update normally, which is what NOT VALID would have broken
    await c.query("UPDATE public.user_profiles SET business_name = 'renamed' WHERE id = ANY($1)", [[orphan, stray]]);

    // after a repair, running the block again adds it
    await c.query("UPDATE public.user_profiles SET employer_business_id = $2 WHERE id = $1", [orphan, biz]);
    await c.query("UPDATE public.user_profiles SET employer_business_id = NULL WHERE id = $1", [stray]);
    expect((await run(c)).filter((m) => m.includes("056_profile_scope_check"))).toEqual([]);
    expect(await hasConstraint(c)).toBe(true);
    await c.end();
  }, 120_000);

  it("is safe to run again", async () => {
    const c = await freshDb();
    await user(c, "super-admin", null);
    await run(c);
    await run(c);
    expect(await hasConstraint(c)).toBe(true);
    await c.end();
  }, 120_000);

  it("refuses to delete a restaurant that still has staff, instead of leaving them without one", async () => {
    const c = await freshDb();
    const biz = await business(c);
    await user(c, "waiter", biz);
    await run(c);
    await expect(c.query("DELETE FROM public.business_information WHERE id = $1", [biz])).rejects.toThrow(/user_profiles_scope_check/);
    // with the staff gone first, it deletes
    await c.query("DELETE FROM public.users WHERE id IN (SELECT id FROM public.user_profiles WHERE employer_business_id = $1)", [biz]);
    await c.query("DELETE FROM public.business_information WHERE id = $1", [biz]);
    await c.end();
  }, 120_000);

  it("a rejected, never-approved owner can still be deleted (the signup rejection path)", async () => {
    const c = await freshDb();
    const owner = await user(c, "restaurant-owner", null);
    await run(c);
    await c.query("DELETE FROM public.users WHERE id = $1", [owner]);
    expect((await c.query("SELECT 1 FROM public.user_profiles WHERE id = $1", [owner])).rowCount).toBe(0);
    await c.end();
  }, 120_000);

  it("the real migration set, applied in order with 056, accepts what the app creates", async () => {
    const c = await freshDb();
    await run(c);
    const biz = await business(c);
    // the same shapes lib/auth/accounts.ts and lib/auth/invites.ts insert
    await user(c, "waiter", biz);
    await user(c, "restaurant-admin", biz);
    await user(c, "platform-admin", null);
    await c.end();
  }, 120_000);
});
