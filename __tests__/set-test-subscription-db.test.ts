import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

import { closedTooLong } from "@/lib/plans/invoicing";
import { billingToday, effectivePlan, inTrial, isOpenEnded, planAccess, subscriptionState, type Subscription } from "@/lib/plans/state";
import { SUBSCRIPTION_COLUMNS } from "@/lib/plans/subscription";

// db/ops/set-test-subscription.sql (docs/subscription-pilot.md) against a REAL Postgres: every state it offers is the one the
// app works out from the dates, and it refuses a restaurant that is not a TEST one. The script is for psql (it reads
// :'owner_email' and :'state'); here the test sets the same settings itself and runs the rest, which is the part that does the
// work. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const OPS = path.join(process.cwd(), "db", "ops");
const script = readFileSync(path.join(OPS, "set-test-subscription.sql"), "utf8");
const body = script.slice(script.indexOf("DO $$"));

const TEST_USER = "11111111-0000-0000-0000-0000000000aa";
const REAL_USER = "11111111-0000-0000-0000-0000000000bb";
const TEST_BIZ = "22222222-0000-0000-0000-0000000000aa";
const REAL_BIZ = "22222222-0000-0000-0000-0000000000bb";

suite("moving the TEST restaurant's subscription (real database)", () => {
  // Not a name with "dev" or "test" in it: on those the script allows every restaurant.
  const live = `tzs_live_${Date.now()}`;
  const dev = `tzs_dev_${Date.now()}`;
  let admin: pg.Client;
  const dbs: Record<string, pg.Client> = {};
  const said: string[] = [];

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    const files = readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const name of [live, dev]) {
      await admin.query(`CREATE DATABASE ${name}`);
      const url = new URL(ADMIN_URL!);
      url.pathname = `/${name}`;
      const db = new pg.Client({ connectionString: url.toString() });
      await db.connect();
      db.on("notice", (n) => said.push(n.message ?? ""));
      for (const file of files) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
      dbs[name] = db;
    }
  }, 120_000);

  afterAll(async () => {
    for (const db of Object.values(dbs)) await db.end();
    if (admin) {
      for (const name of [live, dev]) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  }, 30_000);

  beforeEach(async () => {
    for (const db of Object.values(dbs)) {
      await db.query(`TRUNCATE public.subscription_invoices, public.business_information, public.user_profiles, public.users CASCADE`);
      for (const [id, email, name, biz] of [
        [TEST_USER, "test-owner@example.test", "TEST Cafe", TEST_BIZ],
        [REAL_USER, "real-owner@example.test", "Old Factory", REAL_BIZ],
      ]) {
        await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [id, email]);
        await db.query(
          `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login)
           VALUES ($1, $2, '17000000', 'restaurant-owner', 'approved', false)`,
          [id, name],
        );
        await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location) VALUES ($1, $2, 'cafe', 'Thimphu')`, [biz, id]);
      }
    }
    said.length = 0;
  });

  const run = async (email: string, state: string, name = live) => {
    await dbs[name].query(`SELECT set_config('pilot.owner_email', $1, false), set_config('pilot.state', $2, false)`, [email, state]);
    await dbs[name].query(body);
  };
  const read = async (biz: string, name = live) =>
    (await dbs[name].query(`SELECT ${SUBSCRIPTION_COLUMNS} FROM public.subscriptions WHERE business_id = $1`, [biz])).rows[0] as Subscription;

  it.each([
    ["trial", "trial", "premium"],
    ["trial_ending", "due_soon", "premium"],
    ["premium", "active", "premium"],
    ["due_soon", "due_soon", "premium"],
    ["grace", "grace", "premium"],
    ["last_day", "grace", "premium"],
    ["expired", "expired", "none"],
    ["closed_long", "expired", "none"],
    ["basic", "active", "basic"],
    ["moved_to_basic", "active", "basic"],
    ["no_end", "active", "premium"],
  ])("%s: the app says %s, and the plan is %s", async (state, expected, plan) => {
    await run("test-owner@example.test", state);
    const sub = await read(TEST_BIZ);
    const today = billingToday();
    expect(subscriptionState(sub, today)).toBe(expected);
    expect(effectivePlan(sub, today)).toBe(plan);
    expect(inTrial(sub)).toBe(state.startsWith("trial"));
    expect(isOpenEnded(sub)).toBe(state === "no_end");
    expect(closedTooLong(sub, today)).toBe(state === "closed_long");
    expect(planAccess(sub).settleBefore !== null).toBe(state === "moved_to_basic");
    expect(await read(REAL_BIZ)).toMatchObject({ plan: "premium", paid_until: "2099-12-31" });
  });

  it("offers exactly the states its own list explains, and refuses any other", async () => {
    const listed = [...script.matchAll(/^-- {3}([a-z_]+) {2,}\S/gm)].map((m) => m[1]).filter((name) => !["state", "check"].includes(name));
    const known = [...body.matchAll(/WHEN '([a-z_]+)'/g)].map((m) => m[1]);
    expect(listed).toEqual(known);
    await expect(run("test-owner@example.test", "graec")).rejects.toThrow(/Unknown state "graec"/);
    expect(await read(TEST_BIZ)).toMatchObject({ paid_until: "2099-12-31" });
  });

  it("cancels the unpaid invoices, which were for the old dates, and clears what was chosen", async () => {
    const db = dbs[live];
    await db.query(
      `INSERT INTO public.subscription_invoices (number, business_id, kind, plan, period, covers_from, covers_to, continues_period, priced_paid_until, amount, total, due_on, status)
       VALUES ('TZS-2027-0001', $1, 'renewal', 'premium', 'monthly', '2027-01-01', '2027-01-31', true, '2026-12-31', 1480, 1480, '2026-12-31', 'unpaid'),
              ('TZS-2027-0002', $1, 'renewal', 'premium', 'monthly', '2026-12-01', '2026-12-31', true, '2026-11-30', 1480, 1480, '2026-11-30', 'paid'),
              ('TZS-2027-0003', $2, 'renewal', 'premium', 'monthly', '2027-01-01', '2027-01-31', true, '2026-12-31', 1480, 1480, '2026-12-31', 'unpaid')`,
      [TEST_BIZ, REAL_BIZ],
    );
    await db.query(`UPDATE public.subscriptions SET pending_plan = 'basic' WHERE business_id = $1`, [TEST_BIZ]);
    await run("test-owner@example.test", "due_soon");
    const { rows } = await db.query(`SELECT number, status FROM public.subscription_invoices ORDER BY number`);
    expect(rows.map((r) => r.status)).toEqual(["void", "paid", "unpaid"]);
    expect(await read(TEST_BIZ)).toMatchObject({ pending_plan: null });
  });

  it("refuses a real restaurant and an unknown e-mail on a live database, and changes nothing", async () => {
    await expect(run("real-owner@example.test", "expired")).rejects.toThrow(/does not start with TEST/);
    await expect(run("nobody@example.test", "expired")).rejects.toThrow(/No restaurant whose owner/);
    // Even to look: the same rule for everything.
    await expect(run("real-owner@example.test", "check")).rejects.toThrow(/does not start with TEST/);
    expect(await read(REAL_BIZ)).toMatchObject({ plan: "premium", paid_until: "2099-12-31" });
  });

  it("takes any restaurant on a dev database", async () => {
    await run("real-owner@example.test", "grace", dev);
    expect(subscriptionState(await read(REAL_BIZ, dev), billingToday())).toBe("grace");
  });

  it("says first which database it is and which restaurants it accepts there, then which one it took", async () => {
    await run("test-owner@example.test", "check");
    expect(said[0]).toBe(`Database "${live}": only a restaurant whose name starts with TEST is accepted.`);
    expect(said[1]).toMatch(/^TEST Cafe was: /);
    said.length = 0;
    // The TEST restaurant too: what matters is that a wrong e-mail would not be refused here.
    await run("test-owner@example.test", "check", dev);
    expect(said[0]).toBe(`Database "${dev}": by its name a dev database, so ANY restaurant is accepted.`);
    expect(said[1]).toMatch(/^TEST Cafe was: /);
  });

  it("check changes nothing, and says whether another restaurant would lose something", async () => {
    await run("test-owner@example.test", "check");
    expect(await read(TEST_BIZ)).toMatchObject({ paid_until: "2099-12-31" });
    expect(said.join("\n")).toContain("changes nothing for them");
    for (const change of [`plan = 'basic'`, `paid_until = '2027-01-31'`, `pending_plan = 'basic'`]) {
      said.length = 0;
      await dbs[live].query(`UPDATE public.subscriptions SET plan = 'premium', paid_until = '2099-12-31', pending_plan = NULL WHERE business_id = $1`, [REAL_BIZ]);
      await dbs[live].query(`UPDATE public.subscriptions SET ${change} WHERE business_id = $1`, [REAL_BIZ]);
      await run("test-owner@example.test", "check");
      expect(said.join("\n")).toMatch(/DO NOT SWITCH THE PLANS ON.*Old Factory/);
    }
    await dbs[live].query(`DELETE FROM public.subscriptions WHERE business_id = $1`, [REAL_BIZ]);
    said.length = 0;
    await run("test-owner@example.test", "check");
    expect(said.join("\n")).toMatch(/DO NOT SWITCH THE PLANS ON.*Old Factory/);
  });

  it("is an operations script, never a migration", () => {
    expect(readdirSync(path.join(process.cwd(), "db", "local"))).not.toContain("set-test-subscription.sql");
  });
});
