import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The staff screens' read side for two groups' bills at one table (plan next-party 3.4, 6.2 and S5, PR 4), against a REAL
// Postgres: each bill's "since" time (the time of its first dish), carried on the kitchen and bar tickets, the cancelled
// notices and the live order change, and never mixed between the bills of one table. THIS test database drops the
// one-bill index so a table can hold two unpaid bills, as it will after migration 042. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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

suite("staff screens read each bill's start time (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let service: typeof import("@/lib/orders/service");
  let since: typeof import("@/lib/orders/bill-since");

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
    // THIS test database only: a table may hold two unpaid bills, as after migration 042.
    await db.query(`DROP INDEX public.orders_one_pending_order_per_table_idx`);
    service = await import("@/lib/orders/service");
    since = await import("@/lib/orders/bill-since");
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

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.order_items, public.order_submissions, public.payments, public.orders,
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
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, '1'), ($2, $3, '2')`, [T1, T2, BIZ_A]);
    await db.query(
      `INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $3, 'Food', 'kitchen'), ($2, $3, 'Drinks', 'bar')`,
      [CAT_FOOD, CAT_DRINKS, BIZ_A],
    );
    await db.query(
      `INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $3, 'Pork Momo', NULL), ($2, $4, 'Red Panda', NULL)`,
      [MOMO, BEER, CAT_FOOD, CAT_DRINKS],
    );
  });

  const NAMES: Record<string, string> = { [MOMO]: "Pork Momo", [BEER]: "Red Panda" };
  const line = (menu_item_id: string, size_id: string, quantity = 1) => ({
    menu_item_id,
    size_id,
    item_name: NAMES[menu_item_id],
    size_name: "Regular",
    unit_price: 100,
    quantity,
  });

  // A bill the way the staff place one; the TIME of its first dish is then set to a known minute, so the test reads
  // "3:30 pm" and "4:30 pm" and not "now".
  async function bill(tableId: string, lines: ReturnType<typeof line>[], placedAt: string, specialNote: string | null = null) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A,
      userId: USER_A,
      tableId,
      lines,
      specialNote,
      gstRate: 5,
      serviceChargeRate: 10,
      clientRequestId: `req-${randomUUID()}`,
    });
    if (!result.ok) throw new Error(`place failed: ${result.error}`);
    await db.query(`UPDATE public.order_items SET placed_at = $2::timestamptz WHERE order_id = $1`, [result.order.id, placedAt]);
    return result.order.id;
  }

  const FIRST = "2026-12-04T09:30:00.000Z"; // 3:30 pm in Bhutan
  const SECOND = "2026-12-04T10:30:00.000Z"; // 4:30 pm

  it("reads each bill's start time: the time of its first dish", async () => {
    const a = await bill(T1, [line(MOMO, MOMO_R)], FIRST);
    const b = await bill(T1, [line(MOMO, MOMO_R)], SECOND);
    const read = await since.readBillSince(BIZ_A, [a, b]);
    expect(read.get(a)).toBe(FIRST);
    expect(read.get(b)).toBe(SECOND);
  });

  it("leaves a bill with no dish out, reads nothing for no bills, and never reads another restaurant's bill", async () => {
    const a = await bill(T1, [line(MOMO, MOMO_R)], FIRST);
    const empty = randomUUID();
    expect([...(await since.readBillSince(BIZ_A, [empty])).keys()]).toEqual([]);
    expect((await since.readBillSince(BIZ_A, [])).size).toBe(0);
    expect((await since.readBillSince(BIZ_B, [a])).size).toBe(0);
  });

  it("the kitchen's tickets carry their own bill's start, two bills at one table stay two tickets", async () => {
    const a = await bill(T1, [line(MOMO, MOMO_R)], FIRST, "No chilli");
    const b = await bill(T1, [line(MOMO, MOMO_R, 2)], SECOND, "Extra rice");
    const tickets = await service.readStationQueue(BIZ_A, "kitchen");
    expect(tickets.map((t) => [t.order_id, t.table_number, t.bill_since, t.special_note])).toEqual([
      [a, "1", FIRST, "No chilli"],
      [b, "1", SECOND, "Extra rice"],
    ]);
  });

  it("a ticket's bill start counts the dishes of every station, not only this one", async () => {
    // the food dish was placed at 3:30; the drink of the same bill is later: the bar's ticket still says 3:30
    await db.query(`UPDATE public.business_settings SET separate_bar = true WHERE business_id = $1`, [BIZ_A]);
    const a = await bill(T1, [line(MOMO, MOMO_R), line(BEER, BEER_R)], FIRST);
    await db.query(`UPDATE public.order_items SET placed_at = $2::timestamptz WHERE order_id = $1 AND menu_item_id = $3`, [a, SECOND, BEER]);
    const bar = await service.readStationQueue(BIZ_A, "bar");
    expect(bar).toHaveLength(1);
    expect(bar[0].bill_since).toBe(FIRST);
    expect(bar[0].lines[0].placed_at).toBe(SECOND);
  });

  it("the cancelled notice names its own bill", async () => {
    const a = await bill(T1, [line(MOMO, MOMO_R)], FIRST);
    const b = await bill(T1, [line(MOMO, MOMO_R)], SECOND);
    // the owner's write-off cancels the second bill's dishes, the way the service does it
    const { withTransaction } = await import("@/lib/db");
    await withTransaction((client) => service.cancelBillLines(client, { businessId: BIZ_A, orderId: b, reason: "table_reset" }));
    const notices = await service.readStationCancellations(BIZ_A, "kitchen");
    expect(notices.map((n) => [n.order_id, n.table_number, n.bill_since])).toEqual([[b, "1", SECOND]]);
    // the first bill is still being made
    expect((await service.readStationQueue(BIZ_A, "kitchen")).map((t) => t.order_id)).toEqual([a]);
  });

  it("a table with one bill reads the same way", async () => {
    const a = await bill(T2, [line(MOMO, MOMO_R)], FIRST);
    const tickets = await service.readStationQueue(BIZ_A, "kitchen");
    expect(tickets.map((t) => [t.order_id, t.table_number, t.bill_since])).toEqual([[a, "2", FIRST]]);
  });
});
