import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// The owner's "Cancel order" on a phone group's card (plan next-party D33), against a REAL Postgres: only the dishes
// nobody has started are cancelled; a dish being made, ready or served stays on the bill and is charged. When nothing
// is left the group closes and its empty bill is cleared at Nu. 0 (never a loss). Only the group's own bill: THIS test
// database holds two bills at one table, which migration 044 allows. Runs only
// with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const T1 = "33333333-1111-0000-0000-000000000001";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";

suite("Cancel order: the dishes not started only (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let tabs: typeof import("@/lib/sessions/tab");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let rounds: typeof import("@/lib/sessions/rounds");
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
    sessions = await import("@/lib/sessions/service");
    tabs = await import("@/lib/sessions/tab");
    basket = await import("@/lib/sessions/basket");
    first = await import("@/lib/sessions/first-order");
    rounds = await import("@/lib/sessions/rounds");
    orders = await import("@/lib/orders/service");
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
      `TRUNCATE public.order_items, public.order_submissions, public.payments, public.orders, public.table_session_events,
                public.restaurant_tables, public.menu_items, public.menu_categories, public.business_information,
                public.user_profiles, public.users CASCADE`,
    );
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'a@example.test', 'x')`, [USER_A]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login)
       VALUES ($1, 'Cafe a', '17000000', 'restaurant-owner', 'approved', false)`,
      [USER_A],
    );
    await db.query(
      `INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate)
       VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`,
      [BIZ_A, USER_A],
    );
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T1')`, [T1, BIZ_A]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $2, 'Food')`, [CAT, BIZ_A]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $3, 'Pork Momo'), ($2, $3, 'Suja')`, [MOMO, TEA, CAT]);
    await db.query(
      `INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $3, 'Regular', 100), ($2, $4, 'Cup', 40)`,
      [MOMO_R, TEA_R, MOMO, TEA],
    );
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const owner = { businessId: BIZ_A, userId: USER_A };
  let keys = 0;
  const key = () => `cancel-key-${++keys}-${Math.random().toString(36).slice(2, 8)}`;
  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity });
    if (!r.ok) throw new Error(r.reason);
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));

  // A group at T1 orders by phone (Pork Momo × 2) and the owner accepts it onto its own new bill: Nu. 230.
  async function openGroup() {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
    if (!started.ok) throw new Error(started.reason);
    await add(started.token, MOMO, MOMO_R, 2);
    const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
    if (!sent.ok) throw new Error(sent.reason);
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
    if (!accepted.ok) throw new Error(accepted.reason);
    return { token: started.token, sessionId: started.sessionId, orderId: accepted.orderId! };
  }
  // A later round from the same group (Suja × 1, Nu. 40 before charges) onto its bill.
  async function laterRound(token: string) {
    // a phone may not send again within seconds of its last send
    await db.query(`UPDATE public.order_submissions SET created_at = created_at - interval '1 minute'`);
    await add(token, TEA, TEA_R, 1);
    const sent = await rounds.sendRound({ cookieToken: token, rows: await rowsOf(token), clientRequestId: key() });
    if (!sent.ok) throw new Error(sent.reason);
  }
  // The kitchen presses Start (or Ready, or the owner serves): the real way, after the guests' undo window.
  async function setDish(orderId: string, status: "preparing" | "ready" | "served", menuItemId = MOMO, sizeId = MOMO_R) {
    await db.query(`UPDATE public.order_submissions SET decided_at = decided_at - interval '1 minute'`);
    for (const step of ["preparing", "ready", "served"] as const) {
      const r = await orders.setLineStatus({ businessId: BIZ_A, orderId, role: "restaurant-owner", menuItemId, sizeId, status: step });
      if (!r.ok) throw new Error(r.error);
      if (step === status) return;
    }
  }
  const lines = async (orderId: string) =>
    (await db.query(`SELECT item_name, status, cancel_reason FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [orderId])).rows;
  const bill = async (orderId: string) => {
    const row = (await db.query(`SELECT payment_status, write_off_reason, written_off_amount, total FROM public.orders WHERE id = $1`, [orderId])).rows[0];
    return { ...row, written_off_amount: row.written_off_amount === null ? null : Number(row.written_off_amount), total: Number(row.total) };
  };
  const session = async (sessionId: string) =>
    (await db.query(`SELECT status, close_reason FROM public.table_sessions WHERE id = $1`, [sessionId])).rows[0];
  const cancel = (g: { sessionId: string; orderId: string | null }, over: Partial<{ businessId: string; expectedOrderId: string | null }> = {}) =>
    tabs.cancelGroupOrder({ audit: ownerAudit(), ...owner, sessionId: g.sessionId, expectedOrderId: g.orderId, ...over });

  it("nothing started: every dish is cancelled, the table closes and the bill is cleared at Nu. 0 (no loss)", async () => {
    const g = await openGroup();
    expect((await orders.readStationQueue(BIZ_A, "kitchen")).length).toBe(1);
    expect(await cancel(g)).toEqual({ ok: true, cancelled: 1, kept: { dishes: 0, total: 0 }, closed: true });
    expect(await lines(g.orderId)).toEqual([{ item_name: "Pork Momo", status: "cancelled", cancel_reason: "table_reset" }]);
    expect(await bill(g.orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty", written_off_amount: 0, total: 0 });
    expect(await session(g.sessionId)).toEqual({ status: "closed", close_reason: "owner_reset" });
    expect(await orders.readStationQueue(BIZ_A, "kitchen")).toEqual([]);
    // the kitchen is told, as for any cancel by the owner; never counted as revenue
    expect((await orders.readStationCancellations(BIZ_A, "kitchen")).map((c) => c.lines.map((l) => l.started))).toEqual([[false]]);
    expect((await db.query(`SELECT 1 FROM public.orders WHERE payment_status = 'completed'`)).rowCount).toBe(0);
    // recorded with who did it
    const [event] = (await db.query(`SELECT actor_user_id, detail FROM public.table_session_events WHERE kind = 'order_cancelled'`)).rows;
    expect(event).toEqual({ actor_user_id: USER_A, detail: { orderId: g.orderId, cancelled: 1, kept: 0 } });
    // and in the activity log, in the same transaction: who, which restaurant, which bill and table
    const logged = (await db.query(`SELECT * FROM public.audit_log WHERE action = 'order.cancel' AND target_id = $1`, [g.orderId])).rows;
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ category: "audit", actor_id: USER_A, business_id: BIZ_A, target_type: "order", target_id: g.orderId, ip: null });
    expect(logged[0].target_label).toMatch(/^Table /);
    // the table is free for the next party
    expect((await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Next" })).ok).toBe(true);
  });

  it("some started: only the dishes not started are cancelled; the rest stays on the bill, charged, and the table stays open", async () => {
    const g = await openGroup();
    await setDish(g.orderId, "preparing");
    await laterRound(g.token);
    const result = await cancel(g);
    expect(result).toEqual({ ok: true, cancelled: 1, kept: { dishes: 2, total: 230 }, closed: false });
    expect(await lines(g.orderId)).toEqual([
      { item_name: "Pork Momo", status: "preparing", cancel_reason: null },
      { item_name: "Suja", status: "cancelled", cancel_reason: "table_reset" },
    ]);
    expect(await bill(g.orderId)).toMatchObject({ payment_status: "pending", write_off_reason: null, total: 230 });
    expect((await session(g.sessionId)).status).toBe("open");
  });

  it("ready and served dishes are charged too", async () => {
    const g = await openGroup();
    await setDish(g.orderId, "served");
    await laterRound(g.token);
    await setDish(g.orderId, "ready", TEA, TEA_R);
    expect(await cancel(g)).toEqual({ ok: true, cancelled: 0, kept: { dishes: 3, total: 276 }, closed: false });
    expect((await lines(g.orderId)).map((l) => l.status)).toEqual(["served", "ready"]);
    expect(await bill(g.orderId)).toMatchObject({ payment_status: "pending", total: 276 });
  });

  it("everything started: nothing is cancelled and nothing changes", async () => {
    const g = await openGroup();
    await setDish(g.orderId, "preparing");
    expect(await cancel(g)).toEqual({ ok: true, cancelled: 0, kept: { dishes: 2, total: 230 }, closed: false });
    expect(await lines(g.orderId)).toEqual([{ item_name: "Pork Momo", status: "preparing", cancel_reason: null }]);
    expect((await session(g.sessionId)).status).toBe("open");
  });

  it("acts on the group's own bill only: a waiter's bill at the same table is untouched", async () => {
    const g = await openGroup();
    const placed = await orders.placeStaffOrder({ newBill: true,
      businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate: 5, serviceChargeRate: 10, specialNote: null, clientRequestId: key(),
      lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 3 }],
    });
    if (!placed.ok) throw new Error(placed.code);
    expect(await cancel(g)).toMatchObject({ ok: true, closed: true });
    expect(await bill(placed.order.id)).toMatchObject({ payment_status: "pending" });
    expect((await lines(placed.order.id)).map((l) => l.status)).toEqual(["pending"]);
  });

  it("changes nothing when the bill is not the one the owner was shown, or the group is not this restaurant's or not seated", async () => {
    const g = await openGroup();
    expect(await cancel(g, { expectedOrderId: null })).toEqual({ ok: false, reason: "changed" });
    expect(await cancel(g, { businessId: BIZ_B })).toEqual({ ok: false, reason: "no_session" });
    expect((await lines(g.orderId)).map((l) => l.status)).toEqual(["pending"]);
    expect((await session(g.sessionId)).status).toBe("open");
    expect((await db.query(`SELECT 1 FROM public.audit_log WHERE action = 'order.cancel' AND target_id = $1`, [g.orderId])).rowCount).toBe(0); // nothing changed, nothing recorded
    // once closed, a repeated tap finds nothing to do
    expect(await cancel(g)).toMatchObject({ ok: true, closed: true });
    expect(await cancel(g)).toEqual({ ok: false, reason: "no_session" });
  });
});
