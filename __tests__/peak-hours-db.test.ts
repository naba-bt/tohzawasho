import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Busiest hours against a REAL Postgres (issue #160): get_peak_hours counts the orders customers placed by the hour
// they were created, in the restaurant's time zone, and leaves out practice orders and empty bills. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const T_PRACTICE = "33333333-1111-0000-0000-0000000000f1";
const TB = "33333333-1111-0000-0000-0000000000b1";
const TZ = "Asia/Thimphu"; // UTC+6, no daylight saving

suite("get_peak_hours (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;

  beforeAll(async () => {
    dbName = `tzs_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
    const files = readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
  }, 120_000);

  afterAll(async () => {
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.order_items, public.order_submissions, public.payments, public.orders, public.table_session_events,
                public.restaurant_tables, public.business_information, public.user_profiles, public.users CASCADE`,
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
      `INSERT INTO public.business_information (id, user_id, business_type, location) VALUES ($1, $2, 'cafe', 'Thimphu'), ($3, $4, 'cafe', 'Paro')`,
      [BIZ_A, USER_A, BIZ_B, USER_B],
    );
    await db.query(
      `INSERT INTO public.restaurant_tables (id, business_id, table_number, is_test) VALUES
         ($1, $5, 'T1', false), ($2, $5, 'T2', false), ($3, $5, 'Practice', true), ($4, $6, 'B1', false)`,
      [T1, T2, T_PRACTICE, TB, BIZ_A, BIZ_B],
    );
  });

  // An order created at `at` (a UTC time), in the given state.
  async function order(opts: {
    at: string;
    table?: string;
    business?: string;
    status?: "pending" | "completed" | "written_off";
    total?: number;
    reason?: "owner" | "new_party" | "empty";
    amount?: number | null;
  }) {
    const status = opts.status ?? "completed";
    await db.query(
      `INSERT INTO public.orders (business_id, table_id, items, total, payment_status, created_at, written_off_at, write_off_reason, written_off_amount)
       VALUES ($1, $2, '[]'::jsonb, $3, $4, $5, $6, $7, $8)`,
      [
        opts.business ?? BIZ_A,
        opts.table ?? T1,
        opts.total ?? 100,
        status,
        opts.at,
        status === "written_off" ? opts.at : null,
        status === "written_off" ? (opts.reason ?? "owner") : null,
        opts.amount ?? null,
      ],
    );
  }

  const peak = async (business = BIZ_A, start = "2026-12-01T00:00:00Z", end = "2026-12-02T00:00:00Z") =>
    (await db.query(`SELECT hour, order_count::int AS order_count, revenue::float AS revenue FROM public.get_peak_hours($1, $2, $3, $4)`, [business, start, end, TZ])).rows;

  it("counts paid, unpaid and person-written-off orders, by the hour they were placed", async () => {
    await order({ at: "2026-12-01T04:15:00Z", total: 100 }); // 10:15 in Thimphu, paid
    await order({ at: "2026-12-01T04:45:00Z", status: "pending", total: 60 }); // 10:45, still open
    await order({ at: "2026-12-01T04:20:00Z", status: "written_off", reason: "owner", amount: 80, total: 80 }); // 10:20

    expect(await peak()).toEqual([{ hour: 10, order_count: 3, revenue: 100 }]);
  });

  it("leaves out practice orders and empty bills, but keeps a reset bill and any bill a person wrote off", async () => {
    await order({ at: "2026-12-01T04:10:00Z" }); // 10:10, a real order
    await order({ at: "2026-12-01T04:30:00Z", table: T_PRACTICE, status: "pending" }); // a practice order
    await order({ at: "2026-12-01T04:35:00Z", status: "written_off", reason: "empty", amount: 0, total: 0 }); // cleared at Nu. 0
    await order({ at: "2026-12-01T04:36:00Z", table: T2, status: "written_off", reason: "empty", amount: null, total: 0 }); // an old one, no amount
    await order({ at: "2026-12-01T05:10:00Z", table: T2, status: "written_off", reason: "empty", amount: 50, total: 0 }); // 11:10, reset after dishes
    // A person's write-off the previous app version wrote without an amount (after a rollback): still an order.
    await order({ at: "2026-12-01T06:10:00Z", table: T2, status: "written_off", reason: "owner", amount: null, total: 70 }); // 12:10

    const practice = await db.query(`SELECT is_test FROM public.orders WHERE table_id = $1`, [T_PRACTICE]);
    expect(practice.rows).toEqual([{ is_test: true }]);
    expect(await peak()).toEqual([
      { hour: 10, order_count: 1, revenue: 100 },
      { hour: 11, order_count: 1, revenue: 0 },
      { hour: 12, order_count: 1, revenue: 0 },
    ]);
  });

  it("uses the restaurant's time zone for the hour, and the dates for the window", async () => {
    await order({ at: "2026-12-01T17:30:00Z" }); // 23:30 in Thimphu
    await order({ at: "2026-12-01T18:30:00Z" }); // 00:30 the next day in Thimphu: hour 0, not 18
    await order({ at: "2026-11-30T04:00:00Z" }); // before the window

    expect(await peak()).toEqual([
      { hour: 0, order_count: 1, revenue: 100 },
      { hour: 23, order_count: 1, revenue: 100 },
    ]);
  });

  it("never includes another restaurant's orders", async () => {
    await order({ at: "2026-12-01T04:15:00Z" });
    await order({ at: "2026-12-01T04:20:00Z", business: BIZ_B, table: TB });

    expect(await peak(BIZ_A)).toEqual([{ hour: 10, order_count: 1, revenue: 100 }]);
    expect(await peak(BIZ_B)).toEqual([{ hour: 10, order_count: 1, revenue: 100 }]);
  });

  it("keeps the arguments and columns the previous app version calls", async () => {
    const r = await db.query(`SELECT * FROM public.get_peak_hours($1, $2, $3)`, [BIZ_A, "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"]);
    expect(r.fields.map((f) => f.name)).toEqual(["hour", "order_count", "revenue"]);
  });
});
