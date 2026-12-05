import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The host's name on the Orders cards (readBillHosts), against a REAL Postgres: it is the table session's current
// captain, the same guest the Guest ordering board names, and it is shown only when the guest gave the name under the
// words that say the restaurant sees it. Same harness as start-status-db.test.ts. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ = "22222222-0000-0000-0000-00000000000b";
const USER = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-2222-0000-0000-000000000001";
const T2 = "33333333-2222-0000-0000-000000000002";

suite("bill host name (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let readBillHosts: typeof import("@/lib/orders/bill-host").readBillHosts;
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
    ({ readBillHosts } = await import("@/lib/orders/bill-host"));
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
      `TRUNCATE public.table_session_devices, public.table_sessions, public.orders, public.restaurant_tables,
                public.business_information, public.user_profiles, public.users CASCADE`,
    );
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'b@example.test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login)
       VALUES ($1, 'Cafe b', '17000001', 'restaurant-owner', 'approved', false)`,
      [USER],
    );
    await db.query(
      `INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate)
       VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`,
      [BIZ, USER],
    );
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ]);
  });

  // A bill ordered from phones: an open session on it, with a device per guest.
  const bill = async (table = T1) => {
    const order = (await db.query(
      `INSERT INTO public.orders (business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
       VALUES ($1, $2, '[]'::jsonb, 0, 5, 10, 0, 'pending') RETURNING id`,
      [BIZ, table],
    )).rows[0].id as string;
    const session = (await db.query(
      `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, order_id) VALUES ($1, $2, 'open', 'staff_accept', $3) RETURNING id`,
      [BIZ, table, order],
    )).rows[0].id as string;
    return { order, session, table };
  };
  const guest = async (session: string, guestNumber: number, nickname: string | null, notice: number | null, role = "member", table = T1) =>
    (await db.query(
      `INSERT INTO public.table_session_devices (business_id, table_id, session_id, token_hash, role, nickname, guest_number, name_notice)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [BIZ, table, session, randomUUID(), role, nickname, guestNumber, notice],
    )).rows[0].id as string;
  const makeCaptain = (session: string, device: string) =>
    db.query(`UPDATE public.table_sessions SET captain_device_id = $2 WHERE id = $1`, [session, device]);

  it("names the captain when the name was given under the current notice", async () => {
    const { order, session } = await bill();
    await makeCaptain(session, await guest(session, 1, "Pema", 2, "captain"));
    await guest(session, 2, "Karma", 2);
    expect((await readBillHosts(BIZ, [order])).get(order)).toBe("Pema");
  });

  it("shows no name given under the older words, or with no notice at all", async () => {
    const older = await bill();
    await makeCaptain(older.session, await guest(older.session, 1, "Pema", 1, "captain"));
    const none = await bill(T2);
    await makeCaptain(none.session, await guest(none.session, 1, "Sonam", null, "captain", T2));
    const hosts = await readBillHosts(BIZ, [older.order, none.order]);
    expect(hosts.has(older.order)).toBe(false);
    expect(hosts.has(none.order)).toBe(false);
  });

  it("names the host of the newest live session when a bill has two", async () => {
    const older = await bill();
    await makeCaptain(older.session, await guest(older.session, 1, "Pema", 2, "captain"));
    await db.query(`UPDATE public.table_sessions SET created_at = now() - interval '1 hour' WHERE id = $1`, [older.session]);
    const newer = (await db.query(
      `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, order_id) VALUES ($1, $2, 'open', 'staff_accept', $3) RETURNING id`,
      [BIZ, T2, older.order],
    )).rows[0].id as string;
    await makeCaptain(newer, await guest(newer, 1, "Karma", 2, "captain", T2));
    expect((await readBillHosts(BIZ, [older.order])).get(older.order)).toBe("Karma");
  });

  it("follows the captain role when it changes hands", async () => {
    const { order, session } = await bill();
    const first = await guest(session, 1, "Pema", 2, "captain");
    await makeCaptain(session, first);
    const second = await guest(session, 2, "Karma", 2);
    await makeCaptain(session, second);
    expect((await readBillHosts(BIZ, [order])).get(order)).toBe("Karma");
  });
});
