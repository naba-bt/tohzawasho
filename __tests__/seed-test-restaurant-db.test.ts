import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// db/ops/seed-test-restaurant.sql (docs/test-restaurant.md) against a REAL Postgres: it fills the TEST restaurant
// with a menu and four tables, is safe to run again, and refuses anything that is not an approved owner whose
// business name starts with TEST, before it writes a row. The script is for psql (it reads :'owner_email'); here
// the test sets the same setting itself and runs the rest, which is the part that does the work. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const script = readFileSync(path.join(process.cwd(), "db", "ops", "seed-test-restaurant.sql"), "utf8");
// everything from the DO block on (the one line before it is psql's variable)
const body = script.slice(script.indexOf("DO $$"));

const TEST_USER = "11111111-0000-0000-0000-0000000000aa";
const REAL_USER = "11111111-0000-0000-0000-0000000000bb";
const TEST_BIZ = "22222222-0000-0000-0000-0000000000aa";
const REAL_BIZ = "22222222-0000-0000-0000-0000000000bb";

suite("seeding the test restaurant (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  const notices: string[] = [];

  beforeAll(async () => {
    dbName = `tzs_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
    db.on("notice", (n) => notices.push(n.message ?? ""));
    const files = readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
  }, 120_000);

  afterAll(async () => {
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  }, 30_000);

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.order_items, public.order_submissions, public.payments, public.orders, public.restaurant_tables,
                public.menu_items, public.menu_categories, public.business_information, public.user_profiles, public.users CASCADE`,
    );
    for (const [id, email, name, role, status] of [
      [TEST_USER, "test-owner@example.test", "TEST Cafe", "restaurant-owner", "approved"],
      [REAL_USER, "real-owner@example.test", "Old Factory", "restaurant-owner", "approved"],
    ]) {
      await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [id, email]);
      await db.query(
        `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, $2, '17000000', $3, $4, false)`,
        [id, name, role, status],
      );
    }
    await db.query(
      `INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate)
       VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10), ($3, $4, 'cafe', 'Paro', 0, 0)`,
      [TEST_BIZ, TEST_USER, REAL_BIZ, REAL_USER],
    );
    notices.length = 0; // the TRUNCATE above also says things; only what the script prints counts
  });

  const seed = async (email: string) => {
    await db.query(`SELECT set_config('seed.owner_email', $1, false)`, [email]);
    await db.query(body);
  };
  const count = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0].n as number;
  const counts = async (biz: string) => ({
    categories: await count(`SELECT count(*)::int AS n FROM public.menu_categories WHERE business_id = $1`, [biz]),
    items: await count(`SELECT count(*)::int AS n FROM public.menu_items i JOIN public.menu_categories c ON c.id = i.category_id WHERE c.business_id = $1`, [biz]),
    sizes: await count(
      `SELECT count(*)::int AS n FROM public.menu_item_sizes s JOIN public.menu_items i ON i.id = s.item_id JOIN public.menu_categories c ON c.id = i.category_id WHERE c.business_id = $1`,
      [biz],
    ),
    tables: await count(`SELECT count(*)::int AS n FROM public.restaurant_tables WHERE business_id = $1`, [biz]),
  });

  it("gives the test restaurant a menu with a kitchen and a bar, sizes, and four tables", async () => {
    await seed("test-owner@example.test");
    expect(await counts(TEST_BIZ)).toEqual({ categories: 2, items: 5, sizes: 6, tables: 4 });
    const stations = (await db.query(`SELECT name, station FROM public.menu_categories WHERE business_id = $1 ORDER BY name`, [TEST_BIZ])).rows;
    expect(stations).toEqual([{ name: "Drinks", station: "bar" }, { name: "Mains", station: "kitchen" }]);
    const momo = (await db.query(
      `SELECT s.size_name, s.price::int AS price FROM public.menu_item_sizes s JOIN public.menu_items i ON i.id = s.item_id WHERE i.name = 'Pork Momo' ORDER BY s.display_order`,
    )).rows;
    expect(momo).toEqual([{ size_name: "Regular", price: 150 }, { size_name: "Large", price: 250 }]);
  });

  it("turns the separate bar on, so drinks go to the bar and food to the kitchen", async () => {
    await seed("test-owner@example.test");
    expect(await count(`SELECT count(*)::int AS n FROM public.business_settings WHERE business_id = $1 AND separate_bar`, [TEST_BIZ])).toBe(1);
    const station = async (name: string) =>
      (await db.query(`SELECT public.effective_station($1, i.id) AS s FROM public.menu_items i WHERE i.name = $2`, [TEST_BIZ, name])).rows[0].s;
    expect(await station("Pork Momo")).toBe("kitchen");
    expect(await station("Red Panda")).toBe("bar");
  });

  it("prints each table's QR link, and only the four real tables", async () => {
    await seed("test-owner@example.test");
    expect(notices).toHaveLength(4);
    expect(notices.map((n) => n.replace(/ \/t\/\w+$/, ""))).toEqual(["Table T1:", "Table T2:", "Table T3:", "Table T4:"]);
    for (const n of notices) expect(n).toMatch(/\/t\/[A-Za-z0-9]{12}$/);
  });

  it("is safe to run again: nothing is added twice and nothing the owner changed is overwritten", async () => {
    await seed("test-owner@example.test");
    await db.query(`UPDATE public.menu_item_sizes SET price = 999 WHERE size_name = 'Large'`);
    await db.query(`UPDATE public.menu_items SET is_available = false WHERE name = 'Suja'`);
    await seed("test-owner@example.test");
    await seed("TEST-Owner@Example.test"); // the email is matched without regard to case
    expect(await counts(TEST_BIZ)).toEqual({ categories: 2, items: 5, sizes: 6, tables: 4 });
    expect(await count(`SELECT price::int AS n FROM public.menu_item_sizes WHERE size_name = 'Large'`)).toBe(999);
    expect(await count(`SELECT count(*)::int AS n FROM public.menu_items WHERE name = 'Suja' AND NOT is_available`)).toBe(1);
  });

  it("leaves the owner's other settings alone: customer ordering and the prep list window are theirs to switch", async () => {
    await db.query(`INSERT INTO public.business_settings (business_id, customer_ordering_enabled, batch_window_minutes) VALUES ($1, true, 10)
                    ON CONFLICT (business_id) DO UPDATE SET customer_ordering_enabled = true, batch_window_minutes = 10`, [TEST_BIZ]);
    await seed("test-owner@example.test");
    const row = (await db.query(`SELECT customer_ordering_enabled AS ordering, batch_window_minutes AS batch, separate_bar AS bar FROM public.business_settings WHERE business_id = $1`, [TEST_BIZ])).rows[0];
    expect(row).toEqual({ ordering: true, batch: 10, bar: true });
  });

  it("does not touch any other restaurant", async () => {
    const before = await counts(REAL_BIZ);
    await seed("test-owner@example.test");
    expect(await counts(REAL_BIZ)).toEqual(before);
    expect(before).toEqual({ categories: 0, items: 0, sizes: 0, tables: 0 });
  });

  describe("refuses, and writes nothing", () => {
    const nothingWritten = async () => {
      expect(await counts(TEST_BIZ)).toEqual({ categories: 0, items: 0, sizes: 0, tables: 0 });
      expect(await counts(REAL_BIZ)).toEqual({ categories: 0, items: 0, sizes: 0, tables: 0 });
    };

    it("an email nobody has", async () => {
      await expect(seed("nobody@example.test")).rejects.toThrow(/No user with the email/);
      await nothingWritten();
    });

    it("a real restaurant: its business name does not start with TEST", async () => {
      await expect(seed("real-owner@example.test")).rejects.toThrow(/starts with TEST/);
      await nothingWritten();
    });

    it("a test owner who is not approved yet", async () => {
      await db.query(`UPDATE public.user_profiles SET status = 'pending' WHERE id = $1`, [TEST_USER]);
      await expect(seed("test-owner@example.test")).rejects.toThrow(/Refused/);
      await nothingWritten();
    });

    it("a login that is not an owner, even with TEST in the name", async () => {
      // A staff login belongs to a restaurant, so give it its employer in the same write (as a real one has).
      await db.query(
        `UPDATE public.user_profiles
            SET role = 'waiter',
                employer_business_id = (SELECT id FROM public.business_information WHERE user_id = $1)
          WHERE id = $1`,
        [TEST_USER],
      );
      await expect(seed("test-owner@example.test")).rejects.toThrow(/Refused/);
      await nothingWritten();
    });

    it("a test owner who has not finished the information setup (no restaurant yet)", async () => {
      const lonely = randomUUID();
      await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'lonely@example.test', 'x')`, [lonely]);
      await db.query(`INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, 'TEST New', '17000000', 'restaurant-owner', 'approved', true)`, [lonely]);
      await expect(seed("lonely@example.test")).rejects.toThrow(/information setup/);
      await nothingWritten();
    });
  });

  it("is not a migration: deploy.sh applies every file in db/local to every database, and this must never be one of them", () => {
    expect(readdirSync(path.join(process.cwd(), "db", "local"))).not.toContain("seed-test-restaurant.sql");
    expect(script.replace(/\r?\n-- /g, " ")).toContain("NOT a migration");
  });
});
