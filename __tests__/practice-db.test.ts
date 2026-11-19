import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The practice table against a REAL Postgres (migration 028; plan 9.6, E64, S23): a pretend order on a pretend
// table that goes through the real screens' code, can never be paid or written off, never reaches a report, and
// is deleted when the owner ends it, when "Try it" is pressed again, or after 3 hours. The rules live in
// triggers and SQL functions, so a fake would prove nothing. Runs only with TEST_DATABASE_ADMIN_URL
// (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const CAT_FOOD = "66666666-0000-0000-0000-000000000001";
const CAT_DRINKS = "66666666-0000-0000-0000-000000000002";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const BEER = "44444444-1111-0000-0000-000000000002";
const BEER_R = "55555555-1111-0000-0000-000000000002";


suite("the practice table (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let practice: typeof import("@/lib/practice/service");
  let service: typeof import("@/lib/orders/service");
  let tick: typeof import("@/lib/jobs/tick");
  let closePool: () => Promise<void>;

  const migrationFiles = () =>
    readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();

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
    for (const file of migrationFiles()) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
    practice = await import("@/lib/practice/service");
    service = await import("@/lib/orders/service");
    tick = await import("@/lib/jobs/tick");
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
      `TRUNCATE public.notification_outbox, public.batches, public.order_items, public.order_submissions, public.payments, public.orders,
                public.restaurant_tables, public.menu_items, public.menu_categories,
                public.business_information, public.user_profiles, public.users CASCADE`,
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
       VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10), ($3, $4, 'cafe', 'Paro', 0, 0)`,
      [BIZ_A, USER_A, BIZ_B, USER_B],
    );
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ_A]);
    await db.query(
      `INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $3, 'Food', 'kitchen'), ($2, $3, 'Drinks', 'bar')`,
      [CAT_FOOD, CAT_DRINKS, BIZ_A],
    );
    await db.query(
      `INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $3, 'Pork Momo', NULL), ($2, $4, 'Red Panda', NULL)`,
      [MOMO, BEER, CAT_FOOD, CAT_DRINKS],
    );
    await db.query(
      `INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $3, 'Regular', 100), ($2, $4, 'Regular', 120)`,
      [MOMO_R, BEER_R, MOMO, BEER],
    );
  });

  const start = (business = BIZ_A, user = USER_A) => practice.startPractice({ businessId: business, userId: user });
  const separateBar = () => db.query(`UPDATE public.business_settings SET separate_bar = true WHERE business_id = $1`, [BIZ_A]);
  const practiceOrders = async (business = BIZ_A) =>
    (await db.query(`SELECT id, payment_status, is_test, table_id FROM public.orders WHERE business_id = $1 AND is_test`, [business])).rows;
  const realOrder = async () => {
    const placed = await service.placeStaffOrder({
      businessId: BIZ_A, userId: USER_A, tableId: T1, specialNote: null, gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
      lines: [{ menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 1, note: null }],
    });
    if (!placed.ok) throw new Error(placed.error);
    return placed.order;
  };

  describe("Try it", () => {
    it("puts a pretend order on a table named TEST that every table list already hides", async () => {
      const result = await start();
      expect(result).toEqual({ ok: true, stations: ["kitchen"] });
      const table = (await db.query(`SELECT table_number, is_active, archived_at, is_test FROM public.restaurant_tables WHERE is_test`)).rows;
      expect(table).toHaveLength(1);
      expect(table[0]).toMatchObject({ table_number: "TEST", is_active: false, is_test: true });
      expect(table[0].archived_at).not.toBeNull();
      const orders = await practiceOrders();
      expect(orders).toHaveLength(1);
      expect(orders[0]).toMatchObject({ payment_status: "pending", is_test: true });
    });

    it("reaches the kitchen screen as table TEST, like any order", async () => {
      await start();
      const tickets = await service.readStationQueue(BIZ_A, "kitchen");
      expect(tickets).toHaveLength(1);
      expect(tickets[0].table_number).toBe("TEST");
      expect(tickets[0].lines.map((l) => [l.item_name, l.status])).toEqual([["Pork Momo", "pending"]]);
    });

    it("sends one line to the kitchen and one to the bar when there is a separate bar", async () => {
      await separateBar();
      const result = await start();
      expect(result).toEqual({ ok: true, stations: ["kitchen", "bar"] });
      expect((await service.readStationQueue(BIZ_A, "bar"))[0].lines.map((l) => l.item_name)).toEqual(["Red Panda"]);
      expect((await service.readStationQueue(BIZ_A, "kitchen"))[0].lines.map((l) => l.item_name)).toEqual(["Pork Momo"]);
    });

    it("asks for a dish when the menu has nothing available", async () => {
      await db.query(`UPDATE public.menu_items SET is_available = false`);
      const result = await start();
      expect(result).toMatchObject({ ok: false });
      expect(await practiceOrders()).toHaveLength(0);
    });

    it("replaces the earlier practice order, so there is one table and one order", async () => {
      await start();
      const first = (await practiceOrders())[0].id;
      await start();
      const orders = await practiceOrders();
      expect(orders).toHaveLength(1);
      expect(orders[0].id).not.toBe(first);
      expect((await db.query(`SELECT 1 FROM public.restaurant_tables WHERE is_test`)).rowCount).toBe(1);
      expect((await db.query(`SELECT 1 FROM public.order_items`)).rowCount).toBe(1);
    });

    it("does nothing to a real order on a real table", async () => {
      const real = await realOrder();
      await start();
      expect((await db.query(`SELECT is_test FROM public.orders WHERE id = $1`, [real.id])).rows[0].is_test).toBe(false);
      await practice.endPractice(BIZ_A);
      expect((await db.query(`SELECT 1 FROM public.orders WHERE id = $1`, [real.id])).rowCount).toBe(1);
    });
  });

  describe("never billed, never in a report", () => {
    it("cannot be completed or written off, however the update is made", async () => {
      await start();
      const [order] = await practiceOrders();
      await expect(db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [order.id])).rejects.toThrow(/practice order/);
      await expect(
        db.query(`UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'owner' WHERE id = $1`, [order.id]),
      ).rejects.toThrow(/practice order/);
      expect((await practiceOrders())[0].payment_status).toBe("pending");
    });

    it("cannot have a payment recorded", async () => {
      await start();
      const [order] = await practiceOrders();
      await expect(
        db.query(`INSERT INTO public.payments (order_id, business_id, total_amount) VALUES ($1, $2, 100)`, [order.id, BIZ_A]),
      ).rejects.toThrow(/practice order/);
      expect((await db.query(`SELECT 1 FROM public.payments`)).rowCount).toBe(0);
    });

    it("never appears among completed orders or payments, which is what every report and receipt reads", async () => {
      const real = await realOrder();
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [real.id]);
      await db.query(`INSERT INTO public.payments (order_id, business_id, total_amount) VALUES ($1, $2, 100)`, [real.id, BIZ_A]);
      await start();
      const completed = (await db.query(`SELECT id, is_test FROM public.orders WHERE payment_status = 'completed'`)).rows;
      expect(completed).toEqual([{ id: real.id, is_test: false }]);
      const paid = (await db.query(`SELECT o.is_test FROM public.payments p JOIN public.orders o ON o.id = p.order_id`)).rows;
      expect(paid).toEqual([{ is_test: false }]);
    });

    it("cannot be moved to a real table, and a real order cannot be moved onto the practice table", async () => {
      const real = await realOrder();
      await start();
      const [pretend] = await practiceOrders();
      await expect(db.query(`UPDATE public.orders SET table_id = $1 WHERE id = $2`, [T2, pretend.id])).rejects.toThrow(/practice order/);
      await expect(db.query(`UPDATE public.orders SET table_id = $1 WHERE id = $2`, [pretend.table_id, real.id])).rejects.toThrow(/practice order/);
    });

    it("is marked by the database from the table, whatever an insert says", async () => {
      await start();
      const [pretend] = await practiceOrders();
      await db.query(`DELETE FROM public.orders WHERE id = $1`, [pretend.id]);
      const inserted = await db.query(
        `INSERT INTO public.orders (business_id, table_id, items, subtotal, total, is_test) VALUES ($1, $2, '[]'::jsonb, 0, 0, false) RETURNING is_test`,
        [BIZ_A, pretend.table_id],
      );
      expect(inserted.rows[0].is_test).toBe(true);
      const real = await db.query(
        `INSERT INTO public.orders (business_id, table_id, items, subtotal, total, is_test) VALUES ($1, $2, '[]'::jsonb, 0, 0, true) RETURNING is_test`,
        [BIZ_A, T2],
      );
      expect(real.rows[0].is_test).toBe(false);
    });
  });

  describe("ending it", () => {
    it("deletes the order, its lines and its submission, and keeps the table for next time", async () => {
      await separateBar();
      await start();
      expect(await practice.endPractice(BIZ_A)).toBe(1);
      expect(await practiceOrders()).toHaveLength(0);
      expect((await db.query(`SELECT 1 FROM public.order_items`)).rowCount).toBe(0);
      expect((await db.query(`SELECT 1 FROM public.order_submissions`)).rowCount).toBe(0);
      expect((await db.query(`SELECT 1 FROM public.restaurant_tables WHERE is_test`)).rowCount).toBe(1);
      expect((await practice.readPractice(BIZ_A)).active).toBe(false);
    });

    it("leaves another restaurant's practice alone", async () => {
      await db.query(`INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $2, 'Food', 'kitchen')`, [randomUUID(), BIZ_B]);
      const cat = (await db.query(`SELECT id FROM public.menu_categories WHERE business_id = $1`, [BIZ_B])).rows[0].id;
      const item = randomUUID();
      await db.query(`INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $2, 'Thukpa')`, [item, cat]);
      await db.query(`INSERT INTO public.menu_item_sizes (item_id, size_name, price) VALUES ($1, 'Regular', 90)`, [item]);
      expect((await start(BIZ_B, USER_B)).ok).toBe(true);
      await start();
      await practice.endPractice(BIZ_A);
      expect(await practiceOrders(BIZ_A)).toHaveLength(0);
      expect(await practiceOrders(BIZ_B)).toHaveLength(1);
    });

    it("is done by the tick for a practice nobody ended, after 3 hours", async () => {
      await start();
      await db.query(`UPDATE public.order_items SET placed_at = now() - interval '2 hours'`);
      expect(await db.query(`SELECT public.end_practice(NULL, interval '3 hours') AS n`).then((r) => r.rows[0].n)).toBe(0);
      await db.query(`UPDATE public.order_items SET placed_at = now() - interval '4 hours'`);
      const result = await tick.runTick();
      expect(result).toMatchObject({ ran: true, pruned: { practice: 1 } });
      expect(await practiceOrders()).toHaveLength(0);
    });

    it("keeps a fresh practice when the tick runs", async () => {
      await start();
      await tick.runTick();
      expect(await practiceOrders()).toHaveLength(1);
    });
  });

  describe("the owner's card", () => {
    it("reads each line and how far it has got", async () => {
      await start();
      await db.query(`UPDATE public.order_items SET status = 'preparing'`);
      const state = await practice.readPractice(BIZ_A);
      expect(state).toEqual({ active: true, lines: [{ station: "kitchen", item_name: "Pork Momo", quantity: 1, status: "preparing" }] });
    });
  });

  describe("how it ships", () => {
    it("can be applied again without harm", async () => {
      await start();
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "028_practice_table.sql"), "utf8"));
      expect(await practiceOrders()).toHaveLength(1);
    });
  });
});
