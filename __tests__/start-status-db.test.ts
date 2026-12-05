import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";

// A dish added already preparing, ready or served (a wrong plate eaten at another table), against a REAL Postgres:
// it is saved with that status and its times, it joins no batch and is not announced to the kitchen, and a dish added
// the usual way still starts "pending". Same harness as line-moves-db.test.ts. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ = "22222222-0000-0000-0000-00000000000a";
const USER = "11111111-0000-0000-0000-00000000000a";
const T1 = "33333333-1111-0000-0000-000000000001";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const ownerAudit = (): AuditContext => ({ actorId: USER, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ, requestId: null, ip: null, userAgent: null });

suite("dishes added with a status (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: typeof import("@/lib/orders/service");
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
    service = await import("@/lib/orders/service");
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
      `TRUNCATE public.notification_outbox, public.order_items, public.order_submissions, public.payments, public.orders,
                public.restaurant_tables, public.menu_items, public.menu_categories,
                public.business_information, public.user_profiles, public.users CASCADE`,
    );
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'a@example.test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login)
       VALUES ($1, 'Cafe a', '17000000', 'restaurant-owner', 'approved', false)`,
      [USER],
    );
    await db.query(
      `INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate)
       VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`,
      [BIZ, USER],
    );
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T1')`, [T1, BIZ]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $2, 'Food', 'kitchen')`, [CAT, BIZ]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $2, 'Pork Momo', NULL)`, [MOMO, CAT]);
    await db.query(`UPDATE public.business_settings SET batch_window_minutes = 5 WHERE business_id = $1`, [BIZ]);
  });

  const momo = (quantity = 1, status?: "pending" | "preparing" | "ready" | "served") => ({
    menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity, note: null, status,
  });
  const lines = async () =>
    (await db.query(`SELECT status, quantity, batch_id, preparing_started_at, ready_at, served_at FROM public.order_items ORDER BY seq`)).rows;

  it("saves a new order's dish as served, with its times, outside any batch", async () => {
    const placed = await service.placeStaffOrder({
      businessId: BIZ, userId: USER, tableId: T1, lines: [momo(1, "served")], specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
    });
    expect(placed.ok).toBe(true);
    const [row] = await lines();
    expect(row.status).toBe("served");
    expect(row.batch_id).toBeNull();
    expect(row.preparing_started_at).not.toBeNull();
    expect(row.ready_at).not.toBeNull();
    expect(row.served_at).not.toBeNull();
  });

  it("keeps a dish without a status pending, in a batch", async () => {
    await service.placeStaffOrder({
      businessId: BIZ, userId: USER, tableId: T1, lines: [momo(2)], specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
    });
    const [row] = await lines();
    expect(row.status).toBe("pending");
    expect(row.batch_id).not.toBeNull();
    expect(row.served_at).toBeNull();
  });

  it("adds served and preparing dishes to an existing order without waking the kitchen", async () => {
    const placed = await service.placeStaffOrder({
      businessId: BIZ, userId: USER, tableId: T1, lines: [momo(1)], specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
    });
    if (!placed.ok) throw new Error(placed.error);
    const before = (await db.query(`SELECT count(*)::int AS n FROM public.batches`)).rows[0].n;
    const edited = await service.editStaffOrder({
      audit: ownerAudit(), businessId: BIZ, userId: USER, orderId: placed.order.id,
      startedLines: [momo(2, "served"), momo(1, "preparing")],
      rates: { gstRate: 5, serviceChargeRate: 10 },
    });
    expect(edited.ok).toBe(true);
    const rows = await lines();
    expect(rows.map((r) => `${r.quantity}:${r.status}`)).toEqual(["1:pending", "2:served", "1:preparing"]);
    expect(rows[1].served_at).not.toBeNull();
    expect(rows[2].preparing_started_at).not.toBeNull();
    expect(rows[2].ready_at).toBeNull();
    expect((await db.query(`SELECT count(*)::int AS n FROM public.batches`)).rows[0].n).toBe(before);
  });

  it("adds a ready dish without an alert or a batch, and records that it was added with a status", async () => {
    const placed = await service.placeStaffOrder({
      businessId: BIZ, userId: USER, tableId: T1, lines: [momo(1, "served")], specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
    });
    if (!placed.ok) throw new Error(placed.error);
    await db.query(`TRUNCATE public.notification_outbox`);
    // Only started dishes (no `requested`): the edit must still be recorded.
    const edited = await service.editStaffOrder({
      audit: ownerAudit(), businessId: BIZ, userId: USER, orderId: placed.order.id,
      startedLines: [momo(1, "ready")], rates: { gstRate: 5, serviceChargeRate: 10 },
    });
    expect(edited.ok).toBe(true);
    expect((await lines()).map((r) => r.status)).toEqual(["served", "ready"]);
    expect((await db.query(`SELECT count(*)::int AS n FROM public.notification_outbox`)).rows[0].n).toBe(0);
    const audit = await db.query(`SELECT detail FROM public.audit_log WHERE action = 'order.update' AND target_id = $1`, [placed.order.id]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].detail.added_with_status).toEqual([{ item: "Pork Momo", quantity: 1, status: "ready" }]);
  });

  it("does not add the started dishes twice when the same press is retried", async () => {
    const placed = await service.placeStaffOrder({
      businessId: BIZ, userId: USER, tableId: T1, lines: [momo(1)], specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
    });
    if (!placed.ok) throw new Error(placed.error);
    const key = randomUUID();
    const edit = () => service.editStaffOrder({
      audit: ownerAudit(), businessId: BIZ, userId: USER, orderId: placed.order.id,
      startedLines: [momo(2, "served")], startedRequestId: key, rates: { gstRate: 5, serviceChargeRate: 10 },
    });
    expect((await edit()).ok).toBe(true);
    expect((await edit()).ok).toBe(true);
    expect((await lines()).map((r) => `${r.quantity}:${r.status}`)).toEqual(["1:pending", "2:served"]);
  });
});
