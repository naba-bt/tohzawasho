import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// What is waiting for each staff member (lib/staff/attention.ts; plan "staff notifications", 5.1), against a REAL
// Postgres: the owner's requests and new orders, a waiter's new orders, nothing for the stations, and the orders a
// person placed or accepted left out. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const WAITER = "11111111-0000-0000-0000-0000000000a1";
const T1 = "33333333-3333-0000-0000-000000000001";
const T2 = "33333333-3333-0000-0000-000000000002";
const TB = "33333333-3333-0000-0000-00000000000b";
const CAT = "66666666-3333-0000-0000-000000000001";
const CAT_B = "66666666-3333-0000-0000-000000000002";
const MOMO = "44444444-3333-0000-0000-000000000001";
const MOMO_R = "55555555-3333-0000-0000-000000000001";
const OTHER = "44444444-3333-0000-0000-000000000009";
const OTHER_R = "55555555-3333-0000-0000-000000000009";

suite("what is waiting for staff (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let attention: typeof import("@/lib/staff/attention");
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let orders: typeof import("@/lib/orders/service");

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
    attention = await import("@/lib/staff/attention");
    sessions = await import("@/lib/sessions/service");
    basket = await import("@/lib/sessions/basket");
    first = await import("@/lib/sessions/first-order");
    orders = await import("@/lib/orders/service");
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

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.order_items, public.order_submissions, public.payments, public.orders, public.table_session_events,
                public.restaurant_tables, public.menu_items, public.menu_categories, public.business_information,
                public.user_profiles, public.users CASCADE`,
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
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'waiter1@tzs.internal', 'x')`, [WAITER]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, 'Cafe a', '17000001', 'waiter', 'approved', false, $2, 'waiter1')`,
      [WAITER, BIZ_A],
    );
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ_A]);
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'B1')`, [TB, BIZ_B]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $3, 'Food'), ($2, $4, 'Other')`, [CAT, CAT_B, BIZ_A, BIZ_B]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $3, 'Pork Momo'), ($2, $4, 'Foreign Dish')`, [MOMO, OTHER, CAT, CAT_B]);
    await db.query(
      `INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $3, 'Regular', 100), ($2, $4, 'Regular', 70)`,
      [MOMO_R, OTHER_R, MOMO, OTHER],
    );
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const read = (role: "restaurant-owner" | "restaurant-admin" | "waiter" | "kitchen" | "bar", userId = role === "waiter" ? WAITER : USER_A, businessId = BIZ_A) =>
    attention.readAttention({ businessId, userId, role });

  // A guest at T1 starts the table and sends a first order (it waits for the owner).
  async function guestSendsFirstOrder() {
    const captain = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
    if (!captain.ok) throw new Error(captain.reason);
    const added = await basket.addToBasket({ cookieToken: captain.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 2 });
    if (!added.ok) throw new Error(added.reason);
    const rows = (await basket.readBasket(captain.token))!.rows.map((r) => ({ id: r.id, version: r.version }));
    const sent = await first.sendFirstOrder({ cookieToken: captain.token, rows, clientRequestId: "req-key-0001" });
    if (!sent.ok) throw new Error(sent.reason);
    return sent.requestId;
  }
  const staffOrder = async (userId: string, tableId = T2, businessId = BIZ_A, item = { id: MOMO, size: MOMO_R }) => {
    const placed = await orders.placeStaffOrder({
      businessId, userId, tableId, specialNote: null, gstRate: 0, serviceChargeRate: 0, clientRequestId: `req-${randomUUID()}`,
      lines: [{ menu_item_id: item.id, size_id: item.size, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 1, note: null }],
    });
    if (!placed.ok) throw new Error(placed.error);
    return placed.order;
  };

  it("shows the owner a guest's first order as a request; the waiter and the stations get nothing", async () => {
    const requestId = await guestSendsFirstOrder();
    expect(await read("restaurant-owner")).toEqual([{ id: requestId, kind: "first_order", table: "T1", at: expect.any(String) }]);
    expect(await read("waiter")).toEqual([]);
    expect(await read("kitchen")).toEqual([]);
    expect(await read("bar")).toEqual([]);
  });

  it("shows a waiter the owner's requests only when the waiter may answer them (session:answer)", async () => {
    const requestId = await guestSendsFirstOrder();
    expect(await attention.readAttention({ businessId: BIZ_A, userId: WAITER, role: "waiter" })).toEqual([]);
    expect(await attention.readAttention({ businessId: BIZ_A, userId: WAITER, role: "waiter", answersRequests: true })).toEqual([
      { id: requestId, kind: "first_order", table: "T1", at: expect.any(String) },
    ]);
    // Kitchen and bar never get any, whatever the route says.
    expect(await attention.readAttention({ businessId: BIZ_A, userId: USER_A, role: "kitchen", answersRequests: true })).toEqual([]);
  });

  it("shows a restaurant admin the same requests as the owner", async () => {
    const requestId = await guestSendsFirstOrder();
    expect(await read("restaurant-admin")).toEqual([{ id: requestId, kind: "first_order", table: "T1", at: expect.any(String) }]);
  });

  it("once accepted, it is a new order for the waiter, and not for the owner who accepted it", async () => {
    const requestId = await guestSendsFirstOrder();
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === requestId)!;
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId, businessId: BIZ_A, userId: USER_A, decision: "accept", expectedTotal: card.total });
    expect(accepted.ok).toBe(true);
    expect(await read("restaurant-owner")).toEqual([]);
    expect(await read("waiter")).toEqual([{ id: expect.any(String), kind: "new_order", table: "T1", at: expect.any(String) }]);
  });

  it("an order a waiter types in is new for the owner, not for that waiter; the owner's own is new for the waiter", async () => {
    await staffOrder(WAITER, T2);
    expect((await read("restaurant-owner")).map((i) => [i.kind, i.table])).toEqual([["new_order", "T2"]]);
    expect(await read("waiter")).toEqual([]);
    await staffOrder(USER_A, T1);
    expect((await read("waiter")).map((i) => [i.kind, i.table])).toEqual([["new_order", "T1"]]);
    expect((await read("restaurant-owner")).map((i) => i.table)).toEqual(["T2"]);
  });

  it("forgets an order older than 10 minutes, one whose dishes were all cancelled, and a practice order", async () => {
    const order = await staffOrder(WAITER, T2);
    expect(await read("restaurant-owner")).toHaveLength(1);
    await db.query(`UPDATE public.order_submissions SET created_at = now() - interval '11 minutes', decided_at = now() - interval '11 minutes' WHERE order_id = $1`, [order.id]);
    expect(await read("restaurant-owner")).toEqual([]);
    await db.query(`UPDATE public.order_submissions SET created_at = now(), decided_at = now() WHERE order_id = $1`, [order.id]);
    await db.query(`UPDATE public.order_items SET status = 'cancelled' WHERE order_id = $1`, [order.id]);
    expect(await read("restaurant-owner")).toEqual([]);
    await db.query(`UPDATE public.order_items SET status = 'pending' WHERE order_id = $1`, [order.id]);
    await db.query(`UPDATE public.order_submissions SET is_test = true WHERE order_id = $1`, [order.id]);
    expect(await read("restaurant-owner")).toEqual([]);
  });

  it("never shows another restaurant's orders", async () => {
    await staffOrder(USER_B, TB, BIZ_B, { id: OTHER, size: OTHER_R });
    expect(await read("restaurant-owner")).toEqual([]);
    expect(await read("waiter")).toEqual([]);
    expect((await read("restaurant-owner", USER_A, BIZ_B)).map((i) => i.table)).toEqual(["B1"]);
  });

  it("carries ids, kinds, table numbers and times only: never a name or a dish", async () => {
    await guestSendsFirstOrder();
    await staffOrder(WAITER, T2);
    const items = await read("restaurant-owner");
    expect(items).toHaveLength(2);
    for (const item of items) expect(Object.keys(item).sort()).toEqual(["at", "id", "kind", "table"]);
    expect(JSON.stringify(items)).not.toMatch(/Pema|Momo/i);
    // oldest first
    expect(items.map((i) => i.kind)).toEqual(["first_order", "new_order"]);
  });
});
