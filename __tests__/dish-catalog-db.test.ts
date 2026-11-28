import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The dishes that count as "on the menu" for the low performers list, against a REAL Postgres. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const CAT_ON = "66666666-0000-0000-0000-000000000001";
const CAT_OFF = "66666666-0000-0000-0000-000000000002";
const CAT_B = "66666666-0000-0000-0000-000000000003";

suite("dishes on the menu (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let catalog: typeof import("@/lib/analytics/dish-catalog");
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
    catalog = await import("@/lib/analytics/dish-catalog");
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
  }, 30_000);

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.menu_items, public.menu_categories, public.business_information, public.user_profiles, public.users CASCADE`,
    );
    for (const [user, name] of [[USER_A, "a"], [USER_B, "b"]]) {
      await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [user, `${name}@example.test`]);
      await db.query(
        `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login)
         VALUES ($1, $2, '17000000', 'restaurant-owner', 'approved', false)`,
        [user, `Cafe ${name}`],
      );
    }
    await db.query(
      `INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate)
       VALUES ($1, $2, 'cafe', 'Thimphu', 0, 0), ($3, $4, 'cafe', 'Paro', 0, 0)`,
      [BIZ_A, USER_A, BIZ_B, USER_B],
    );
    await db.query(
      `INSERT INTO public.menu_categories (id, business_id, name, is_active)
       VALUES ($1, $4, 'Shown', true), ($2, $4, 'Hidden', false), ($3, $5, 'Other cafe', true)`,
      [CAT_ON, CAT_OFF, CAT_B, BIZ_A, BIZ_B],
    );
  });

  it("lists available dishes in active categories of this restaurant only", async () => {
    await db.query(
      `INSERT INTO public.menu_items (category_id, name, is_available) VALUES
         ($1, 'Momo', true), ($1, 'Soup', NULL), ($1, 'Sold out', false),
         ($2, 'In hidden category', true), ($3, 'Someone else''s', true)`,
      [CAT_ON, CAT_OFF, CAT_B],
    );
    const dishes = await catalog.readMenuDishes(BIZ_A);
    expect(dishes.map((d) => d.item_name).sort()).toEqual(["Momo", "Soup"]);
    expect(dishes[0]).toEqual({ menu_item_id: expect.any(String), item_name: expect.any(String) });
  });

  it("leaves out a dish the owner has hidden: it is not on the menu, so it is not a low performer", async () => {
    await db.query(
      `INSERT INTO public.menu_items (category_id, name, is_available, is_hidden) VALUES
         ($1, 'Momo', true, false), ($1, 'Winter soup', true, true)`,
      [CAT_ON],
    );
    expect((await catalog.readMenuDishes(BIZ_A)).map((d) => d.item_name)).toEqual(["Momo"]);
  });

  it("refuses a negative size price at the database itself (migration 036)", async () => {
    const { rows } = await db.query(
      `INSERT INTO public.menu_items (category_id, name) VALUES ($1, 'Momo') RETURNING id`,
      [CAT_ON],
    );
    await expect(
      db.query(`INSERT INTO public.menu_item_sizes (item_id, size_name, price) VALUES ($1, 'Regular', -1)`, [rows[0].id]),
    ).rejects.toThrow(/menu_item_sizes_price_check/);
    await db.query(`INSERT INTO public.menu_item_sizes (item_id, size_name, price) VALUES ($1, 'Regular', 0)`, [rows[0].id]); // free is fine
  });

  it("is empty for a restaurant with no menu", async () => {
    expect(await catalog.readMenuDishes(BIZ_B)).toEqual([]);
  });
});
