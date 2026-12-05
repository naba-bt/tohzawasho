import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// Write-off, "nobody at this table", the empty timeout and the payment and QR triggers against a REAL
// Postgres (migrations 013 to 018): the triggers and the expiry function are SQL, so a fake would prove nothing. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const CAT = "66666666-0000-0000-0000-000000000001";
const CAT_B = "66666666-0000-0000-0000-000000000002";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const MOMO_L = "55555555-1111-0000-0000-000000000011";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";
const OTHER = "44444444-1111-0000-0000-000000000009";
const OTHER_R = "55555555-1111-0000-0000-000000000009";

suite("tabs, write-off and session cleanup (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let orders: typeof import("@/lib/orders/service");
  let tabs: typeof import("@/lib/sessions/tab");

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
    basket = await import("@/lib/sessions/basket");
    first = await import("@/lib/sessions/first-order");
    orders = await import("@/lib/orders/service");
    tabs = await import("@/lib/sessions/tab");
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
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $3, 'Food'), ($2, $4, 'Other')`, [CAT, CAT_B, BIZ_A, BIZ_B]);
    await db.query(
      `INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $4, 'Pork Momo'), ($2, $4, 'Suja'), ($3, $5, 'Foreign Dish')`,
      [MOMO, TEA, OTHER, CAT, CAT_B],
    );
    await db.query(
      `INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES
         ($1, $4, 'Regular', 100), ($2, $5, 'Cup', 40), ($3, $6, 'Regular', 70), ($7, $4, 'Large', 150)`,
      [MOMO_R, TEA_R, OTHER_R, MOMO, TEA, OTHER, MOMO_L],
    );
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const owner = { businessId: BIZ_A, userId: USER_A };
  const captainStarts = async (nickname = "Pema") => {
    const r = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname });
    if (!r.ok) throw new Error(r.reason);
    return r;
  };
  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1, note?: string) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity, note });
    if (!r.ok) throw new Error(r.reason);
    return r.rowId;
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));
  const send = (token: string | undefined, rows: Array<{ id: string; version: number }>, key = "req-key-0001") =>
    first.sendFirstOrder({ cookieToken: token, rows, clientRequestId: key });
  // What the owner's Accept sends back: the total on the card in front of them.
  const accept = async (requestId: string, extra: { unpaidTab?: "continue" | "write_off" } = {}) => {
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === requestId);
    return first.decideFirstOrder({ audit: ownerAudit(), requestId, ...owner, decision: "accept", expectedTotal: card?.total ?? 0, ...extra });
  };

  async function openTable(nickname = "Pema") {
    const captain = await captainStarts(nickname);
    await add(captain.token, MOMO, MOMO_R, 2);
    const sent = await send(captain.token, await rowsOf(captain.token));
    if (!sent.ok) throw new Error(sent.reason);
    const accepted = await accept(sent.requestId);
    if (!accepted.ok) throw new Error(`accept: ${accepted.reason}`);
    return { captain, orderId: accepted.orderId! };
  }
  // Cancel every line the way the kitchen or owner does (through the service), so the JSON copy and the
  // rows agree; optionally as if it happened some minutes ago.
  const cancelAllLines = async (orderId: string, minutesAgo = 0) => {
    const lines = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1 AND status = 'pending'`, [orderId])).rows;
    for (const line of lines) {
      const r = await orders.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId, userId: USER_A, role: "restaurant-owner", lineId: line.id, reason: "test" });
      if (!r.ok) throw new Error(r.error);
    }
    if (minutesAgo) await db.query(`UPDATE public.order_items SET cancelled_at = now() - make_interval(mins => $1)`, [minutesAgo]);
  };
  // A dish's state changed the way the app does it (the order's JSON copy follows); raw SQL would be put back by the re-sync.
  const setDish = async (orderId: string, status: string, menuItemId = MOMO, sizeId = MOMO_R) => {
    // a customer's send cannot be started until its undo window has passed
    await db.query(`UPDATE public.order_submissions SET decided_at = decided_at - interval '1 minute'`);
    const r = await orders.setLineStatus({ businessId: BIZ_A, orderId, role: "restaurant-owner", menuItemId, sizeId, status });
    if (!r.ok) throw new Error(r.error);
  };
  const sessionRow = async () => (await db.query(`SELECT status, close_reason FROM public.table_sessions ORDER BY created_at DESC LIMIT 1`)).rows[0];
  const order = async (id: string) =>
    (await db.query(`SELECT payment_status, write_off_reason, written_off_at, total FROM public.orders WHERE id = $1`, [id])).rows[0];
  const namesLeft = async () => (await db.query(`SELECT 1 FROM public.table_session_devices WHERE nickname IS NOT NULL`)).rowCount;

  describe("written_off orders (migration 018)", () => {
    it("need a time and a known reason, and free the table for a new open order", async () => {
      const { orderId } = await openTable();
      await expect(db.query(`UPDATE public.orders SET payment_status = 'written_off' WHERE id = $1`, [orderId])).rejects.toThrow();
      await expect(
        db.query(`UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'because' WHERE id = $1`, [orderId]),
      ).rejects.toThrow();
      await expect(
        db.query(`UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = NULL WHERE id = $1`, [orderId]),
      ).rejects.toThrow();
      await db.query(`UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'owner' WHERE id = $1`, [orderId]);
      await db.query(
        `INSERT INTO public.orders (business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
         VALUES ($1, $2, '[]'::jsonb, 0, 0, 0, 0, 'pending')`,
        [BIZ_A, T1],
      );
      await expect(db.query(`UPDATE public.orders SET payment_status = 'banana' WHERE id = $1`, [orderId])).rejects.toThrow();
    });

    it("the owner writes off an unpaid tab: it is a loss, not revenue, and an open session over it closes", async () => {
      const { orderId } = await openTable();
      expect(await tabs.writeOffTab({ audit: ownerAudit(), businessId: BIZ_B, userId: USER_B, orderId })).toEqual({ ok: false, reason: "not_found" });
      const result = await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId });
      expect(result.ok).toBe(true);
      expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "owner" });
      expect((await db.query(`SELECT written_off_by FROM public.orders WHERE id = $1`, [orderId])).rows[0].written_off_by).toBe(USER_A);
      expect(await sessionRow()).toEqual({ status: "closed", close_reason: "unpaid_walkout" });
      expect(await namesLeft()).toBe(0);
      expect(await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId })).toEqual({ ok: false, reason: "not_open" });
      expect(await orders.readStationQueue(BIZ_A, "kitchen")).toEqual([]); // its lines leave the queue
      expect((await db.query(`SELECT 1 FROM public.orders WHERE payment_status = 'completed'`)).rowCount).toBe(0);
      // the table is free for the next party
      expect((await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Next" })).ok).toBe(true);
    });

    it("a tab with no live lines is written off as empty", async () => {
      const { orderId } = await openTable();
      await cancelAllLines(orderId);
      expect((await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId })).ok).toBe(true);
      expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
    });

    it("Accept can write off the old tab and start this party on a fresh order", async () => {
      const staff = await orders.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate: 5, serviceChargeRate: 10, specialNote: null,
        clientRequestId: "staff-key-0001",
        lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 3 }],
      });
      if (!staff.ok) throw new Error("staff");
      const captain = await captainStarts();
      await add(captain.token);
      const sent = await send(captain.token, await rowsOf(captain.token));
      if (!sent.ok) throw new Error("send");
      expect(await accept(sent.requestId)).toMatchObject({ ok: false, reason: "unpaid_tab" });

      const result = await accept(sent.requestId, { unpaidTab: "write_off" });
      expect(result).toMatchObject({ ok: true });
      expect(await order(staff.order.id)).toMatchObject({ payment_status: "written_off", write_off_reason: "new_party" });
      const open = (await db.query(`SELECT id FROM public.orders WHERE payment_status = 'pending'`)).rows;
      expect(open).toHaveLength(1);
      expect(open[0].id).not.toBe(staff.order.id);
      expect((await orders.readStationQueue(BIZ_A, "kitchen"))[0].lines.map((l) => l.item_name)).toEqual(["Pork Momo"]);
    });
  });

  describe("payment and QR replacement close the session", () => {
    it("payment closes the open session as paid and clears its names", async () => {
      const { orderId } = await openTable();
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
      expect(await sessionRow()).toEqual({ status: "closed", close_reason: "paid" });
      expect(await namesLeft()).toBe(0);
    });

    it("payment of an old tab leaves a new party's waiting session alone", async () => {
      const staff = await orders.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate: 0, serviceChargeRate: 0, specialNote: null,
        clientRequestId: "staff-key-0002",
        lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 1 }],
      });
      if (!staff.ok) throw new Error("staff");
      const captain = await captainStarts();
      await add(captain.token);
      await send(captain.token, await rowsOf(captain.token));
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [staff.order.id]);
      expect(await sessionRow()).toEqual({ status: "awaiting_staff", close_reason: null });
    });

    it("replacing, archiving or deactivating a table closes its live session; renaming does not", async () => {
      await openTable();
      await db.query(`UPDATE public.restaurant_tables SET table_number = 'Window' WHERE id = $1`, [T1]);
      expect((await sessionRow()).status).toBe("open");

      await db.query(`UPDATE public.restaurant_tables SET public_token = 'newtoken0001' WHERE id = $1`, [T1]);
      expect(await sessionRow()).toEqual({ status: "closed", close_reason: "table_replaced" });
      expect(await namesLeft()).toBe(0);
      // the tab stays
      expect((await db.query(`SELECT 1 FROM public.orders WHERE payment_status = 'pending'`)).rowCount).toBe(1);

      const draft = await captainStarts("Karma");
      expect(draft.ok).toBe(true);
      await db.query(`UPDATE public.restaurant_tables SET archived_at = now(), is_active = false WHERE id = $1`, [T1]);
      expect(await sessionRow()).toEqual({ status: "closed", close_reason: "table_replaced" });
    });
  });

  describe("the empty timeout", () => {
    const cancelAll = async (minutesAgo = 0) => {
      const orderId = (await db.query(`SELECT id FROM public.orders WHERE payment_status = 'pending'`)).rows[0].id;
      await cancelAllLines(orderId, minutesAgo);
    };

    it("closes an open session whose lines were all cancelled after 10 quiet minutes, and writes off the empty tab", async () => {
      const { captain, orderId } = await openTable();
      await cancelAll();
      expect((await sessions.readMemberView(captain.token)).state).toBe("member"); // just emptied: still there

      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '11 minutes'`);
      expect(await sessions.readMemberView(captain.token)).toEqual({ state: "none" });
      expect(await sessions.sweepExpiredSessions()).toMatchObject({ closed: 1 });
      expect(await sessionRow()).toEqual({ status: "closed", close_reason: "empty_timeout" });
      expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
      expect(Number((await order(orderId)).total)).toBe(0);
      expect(await namesLeft()).toBe(0);
      expect((await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Next" })).ok).toBe(true);
    });

    it("has a hard cap: touching the list does not hold a table for more than 30 minutes", async () => {
      const { captain } = await openTable();
      await cancelAll(31);
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now()`); // a squatter keeps touching it
      expect(await sessions.readMemberView(captain.token)).toEqual({ state: "none" });
    });

    it("does not apply while a live line exists, nor to a draft", async () => {
      const { captain } = await openTable();
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '90 minutes'`);
      expect((await sessions.readMemberView(captain.token)).state).toBe("member");

      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'owner_closed'`);
      const draft = await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Draftee" });
      if (!draft.ok) throw new Error("draft");
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '11 minutes' WHERE table_id = $1`, [T2]);
      expect((await sessions.readMemberView(draft.token)).state).toBe("member");
    });

    it("takes its limits from the settings", async () => {
      const { captain } = await openTable();
      await cancelAll();
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '11 minutes'`);
      await db.query(`UPDATE public.business_settings SET empty_session_minutes = 20 WHERE business_id = $1`, [BIZ_A]);
      expect((await sessions.readMemberView(captain.token)).state).toBe("member");
    });
  });

  describe("Nobody at this table?", () => {
    it("cancels the order's lines, closes the session, blocks the captain and clears the tab", async () => {
      const { captain, orderId } = await openTable();
      const result = await tabs.nobodyAtTable({ audit: ownerAudit(), ...owner, tableId: T1 });
      expect(result).toEqual({ ok: true, cancelledLines: 1 });

      expect((await db.query(`SELECT status, cancel_reason FROM public.order_items`)).rows).toEqual([{ status: "cancelled", cancel_reason: "nobody_there" }]);
      expect(await sessionRow()).toEqual({ status: "closed", close_reason: "nobody_there" });
      expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
      expect(await namesLeft()).toBe(0);
      expect(await orders.readStationQueue(BIZ_A, "kitchen")).toEqual([]);
      expect(await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Pema", cookieToken: captain.token })).toEqual({ ok: false, reason: "blocked" });
    });

    it("works for two minutes only, and only on an open session", async () => {
      expect(await tabs.nobodyAtTable({ audit: ownerAudit(), ...owner, tableId: T1 })).toEqual({ ok: false, reason: "no_session" });
      await openTable();
      await db.query(`UPDATE public.table_sessions SET first_sent_at = now() - interval '3 minutes'`);
      expect(await tabs.nobodyAtTable({ audit: ownerAudit(), ...owner, tableId: T1 })).toEqual({ ok: false, reason: "too_late" });
      expect(await tabs.nobodyAtTable({ audit: ownerAudit(), businessId: BIZ_B, userId: USER_B, tableId: T1 })).toEqual({ ok: false, reason: "no_session" });
      expect((await sessionRow()).status).toBe("open");
    });

    it("on a continued tab it cancels only this session's lines and leaves the tab open", async () => {
      const staff = await orders.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate: 0, serviceChargeRate: 0, specialNote: null,
        clientRequestId: "staff-key-0003",
        lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 1 }],
      });
      if (!staff.ok) throw new Error("staff");
      const captain = await captainStarts();
      await add(captain.token);
      const sent = await send(captain.token, await rowsOf(captain.token));
      if (!sent.ok) throw new Error("send");
      expect((await accept(sent.requestId, { unpaidTab: "continue" })).ok).toBe(true);

      expect(await tabs.nobodyAtTable({ audit: ownerAudit(), ...owner, tableId: T1 })).toEqual({ ok: true, cancelledLines: 1 });
      expect(await order(staff.order.id)).toMatchObject({ payment_status: "pending" });
      expect((await db.query(`SELECT item_name, status FROM public.order_items ORDER BY seq`)).rows).toEqual([
        { item_name: "Suja", status: "pending" },
        { item_name: "Pork Momo", status: "cancelled" },
      ]);
    });
  });


  describe("review fixes (PR 46)", () => {
    const legacyLine = (menuItemId: string, sizeId: string, name: string, size: string, price: number, qty: number) => ({
      line_id: `line-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, menu_item_id: menuItemId, size_id: sizeId,
      item_name: name, size_name: size, unit_price: price, quantity: qty, subtotal: price * qty, status: "pending",
    });

    it("a never-converted legacy order keeps its bill when the owner writes it off", async () => {
      const lines = [legacyLine(MOMO, MOMO_R, "Pork Momo", "Regular", 100, 2)];
      const inserted = await db.query(
        `INSERT INTO public.orders (business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
         VALUES ($1, $2, $3::jsonb, 200, 5, 10, 230, 'pending') RETURNING id`,
        [BIZ_A, T1, JSON.stringify(lines)],
      );
      const orderId = inserted.rows[0].id;
      expect(await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId })).toEqual({ ok: true, tabTotal: 230, empty: false });
      const row = (await db.query(`SELECT payment_status, write_off_reason, subtotal, total, items FROM public.orders WHERE id = $1`, [orderId])).rows[0];
      expect(row).toMatchObject({ payment_status: "written_off", write_off_reason: "owner" });
      expect([Number(row.subtotal), Number(row.total)]).toEqual([200, 230]);
      expect(row.items).toHaveLength(1);
    });

    it("an order a legacy writer changed after its rows were made is never cleared as empty, by the owner or a late sweep", async () => {
      const { orderId } = await openTable();
      await cancelAllLines(orderId); // rows: all cancelled, JSON: no lines (they agree: genuinely empty)
      // the previous app version adds a dish to the JSON only
      const legacy = [legacyLine(TEA, TEA_R, "Suja", "Cup", 40, 1)];
      await db.query(`UPDATE public.orders SET items = $2::jsonb, subtotal = 40, total = 46 WHERE id = $1`, [orderId, JSON.stringify(legacy)]);
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '3 hours'`);
      await db.query(`UPDATE public.order_items SET cancelled_at = now() - interval '3 hours'`);

      await sessions.sweepExpiredSessions();
      const row = await order(orderId);
      expect(row.payment_status).toBe("pending"); // the bill survives
      expect(Number(row.total)).toBe(46);
      expect((await db.query(`SELECT item_name, status FROM public.order_items WHERE status <> 'cancelled'`)).rows).toEqual([{ item_name: "Suja", status: "pending" }]);
      expect((await sessionRow()).close_reason).toBe("idle");
    });

    it("does not treat a tab as empty while its JSON and rows disagree, so the session is not cut short", async () => {
      const { captain } = await openTable();
      await db.query(`DELETE FROM public.order_items`); // the dishes exist only in the JSON now
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '11 minutes'`);
      expect((await sessions.readMemberView(captain.token)).state).toBe("member");
    });

    it("a write-off of a tab changed by a legacy writer converts it first and writes it off with its lines", async () => {
      const { orderId } = await openTable();
      const legacy = [legacyLine(TEA, TEA_R, "Suja", "Cup", 40, 2)];
      await db.query(`UPDATE public.orders SET items = $2::jsonb, subtotal = 80, total = 92 WHERE id = $1`, [orderId, JSON.stringify(legacy)]);
      expect((await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId })).ok).toBe(true);
      expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "owner" });
      expect(Number((await order(orderId)).total)).toBe(92);
    });

    it("a late sweep after both the empty and the idle deadline still clears the empty tab", async () => {
      const { orderId } = await openTable();
      await cancelAllLines(orderId, 180);
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '3 hours'`);
      expect(await sessions.sweepExpiredSessions()).toMatchObject({ closed: 1 });
      expect((await sessionRow()).close_reason).toBe("idle");
      expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
      expect((await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Next" })).ok).toBe(true);
    });

    it("an owner's close of an empty open session clears the empty tab too", async () => {
      const { orderId } = await openTable();
      await cancelAllLines(orderId);
      await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
      expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
    });

    describe("an owner's reset wipes the table's orders", () => {
      const lineStates = async (orderId: string) =>
        (await db.query(`SELECT status, cancel_reason FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [orderId])).rows;

      it("cancels every line (started and served too), writes the bill off as the owner's loss with its amount and empties the queues", async () => {
        const { orderId } = await openTable();
        await setDish(orderId, "preparing");
        expect((await orders.readStationQueue(BIZ_A, "kitchen")).length).toBe(1);
        const result = await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset" });
        expect(result).toEqual({ closed: true });
        expect(await lineStates(orderId)).toEqual([{ status: "cancelled", cancel_reason: "table_reset_started" }]); // it was being made
        // the bill itself ends at Nu. 0, and keeps what was thrown away (migration 039, plan next-party 3.6)
        expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "owner" });
        expect(Number((await order(orderId)).total)).toBe(0);
        expect(Number((await db.query(`SELECT written_off_amount FROM public.orders WHERE id = $1`, [orderId])).rows[0].written_off_amount)).toBe(230);
        expect(await orders.readStationQueue(BIZ_A, "kitchen")).toEqual([]);
        expect(await orders.readReadyLines(BIZ_A)).toEqual([]);
        expect((await db.query(`SELECT 1 FROM public.orders WHERE payment_status = 'completed'`)).rowCount).toBe(0); // never revenue
        expect(await sessionRow()).toEqual({ status: "closed", close_reason: "owner_reset" });
        // the table is free: the next party starts a fresh tab
        expect((await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Next" })).ok).toBe(true);
      });

      // Plan next-party 6.1: a Reset wipes THE GROUP's bill only. With no group live at the table there is no group's
      // bill, so nothing is wiped: once a table can hold a paying group (PR 5), "the table's bill" may be theirs. A bill
      // nobody is ordering over is written off on its own card (Orders -> Tables, Write off). The owner's screen only
      // offers Reset on a live group's card, so this is a server rule, not a screen change.
      it("leaves a bill with no live session over it alone (it is written off on its own card)", async () => {
        const { orderId } = await openTable();
        await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
        await setDish(orderId, "served");
        await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset" });
        expect((await lineStates(orderId)).map((l) => l.status)).toEqual(["served"]);
        expect(await order(orderId)).toMatchObject({ payment_status: "pending" });
      });

      // #100 (F15): the wipe leaves the order at Nu. 0, so what was thrown away is recorded with who and why.
      describe("records what it throws away", () => {
        const events = async () =>
          (await db.query(`SELECT actor_user_id, session_id, detail FROM public.table_session_events WHERE kind = 'table_reset'`)).rows;

        it("keeps the owner's reason, the amount and the dishes in the audit trail, with who did it", async () => {
          const { orderId } = await openTable();
          await setDish(orderId, "preparing");
          const result = await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "Guests left without paying", expectedTotal: 230 });
          expect(result).toEqual({ closed: true });
          const rows = await events();
          expect(rows).toHaveLength(1);
          expect(rows[0].actor_user_id).toBe(USER_A);
          expect(rows[0].session_id).not.toBeNull();
          expect(rows[0].detail).toEqual({
            tableId: T1,
            orderId,
            note: "Guests left without paying",
            amount: 230,
            dishes: { waiting: 0, preparing: 2, ready: 0, served: 0 },
          });
          // the order itself still ends at Nu. 0, written off by this owner; every line says who cancelled it
          expect(Number((await order(orderId)).total)).toBe(0);
          expect((await db.query(`SELECT written_off_by FROM public.orders WHERE id = $1`, [orderId])).rows[0].written_off_by).toBe(USER_A);
          expect((await db.query(`SELECT cancelled_by FROM public.order_items WHERE order_id = $1`, [orderId])).rows.map((r) => r.cancelled_by)).toEqual([USER_A]);
        });

        it("counts served and waiting dishes apart, in portions", async () => {
          const { orderId } = await openTable();
          await setDish(orderId, "served");
          await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "Owner's own meal" });
          expect((await events())[0].detail).toMatchObject({ amount: 230, dishes: { waiting: 0, preparing: 0, ready: 0, served: 2 } });
        });

        it("changes nothing when the bill is not the amount the owner saw", async () => {
          const { orderId } = await openTable();
          const result = await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "Guests left", expectedTotal: 100 });
          expect(result).toEqual({ closed: false, changed: { total: 230, replaced: false } });
          expect((await db.query(`SELECT status FROM public.order_items WHERE order_id = $1`, [orderId])).rows).toEqual([{ status: "pending" }]);
          expect((await order(orderId)).payment_status).toBe("pending");
          expect((await sessionRow()).status).toBe("open");
          expect(await events()).toEqual([]);
        });

        // Review of #106 (P1): the confirmation is for one bill and one table session, not for "whatever is on the table".
        it("changes nothing when another party's bill, at the same total, has taken the table", async () => {
          const first = await openTable();
          const firstSession = (await db.query(`SELECT id FROM public.table_sessions`)).rows[0].id as string;
          expect(await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "Guests left", expectedTotal: 230, expectedOrderId: first.orderId, expectedSessionId: firstSession })).toEqual({ closed: true });

          const second = await openTable("Karma");
          expect(second.orderId).not.toBe(first.orderId);
          expect(Number((await db.query(`SELECT total FROM public.orders WHERE id = $1`, [second.orderId])).rows[0].total)).toBe(230); // same amount
          // the first confirmation arrives again: it names the old bill and the old session
          const again = await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "Guests left", expectedTotal: 230, expectedOrderId: first.orderId, expectedSessionId: firstSession });
          expect(again).toEqual({ closed: false, changed: { total: 230, replaced: true } });
          expect((await order(second.orderId)).payment_status).toBe("pending");
          expect((await db.query(`SELECT status FROM public.order_items WHERE order_id = $1`, [second.orderId])).rows).toEqual([{ status: "pending" }]);
          // either identity alone is enough to refuse
          const secondSession = (await db.query(`SELECT id FROM public.table_sessions WHERE status = 'open'`)).rows[0].id as string;
          expect((await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "Guests left", expectedOrderId: first.orderId })).changed?.replaced).toBe(true);
          expect((await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "Guests left", expectedSessionId: firstSession })).changed?.replaced).toBe(true);
          expect((await order(second.orderId)).payment_status).toBe("pending");
          // its own confirmation works
          expect(await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "Guests left", expectedTotal: 230, expectedOrderId: second.orderId, expectedSessionId: secondSession })).toEqual({ closed: true });
        });

        it("goes ahead when the bill is the amount the owner saw", async () => {
          const { orderId } = await openTable();
          expect(await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "Guests left", expectedTotal: 230 })).toEqual({ closed: true });
          expect((await order(orderId)).payment_status).toBe("written_off");
        });

        it("a plain close records no write-off", async () => {
          await openTable();
          await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
          expect(await events()).toEqual([]);
        });

        it("shows the owner's board the bill and the dishes before anything is thrown away", async () => {
          const { orderId } = await openTable();
          await setDish(orderId, "ready");
          const [live] = await sessions.readStaffSessions(BIZ_A);
          expect(live.tab).toEqual({ total: 230, orderId, waiting: 0, preparing: 0, ready: 2, served: 0 });
        });
      });

      it("a plain close leaves the bill and the lines alone", async () => {
        const { orderId } = await openTable();
        await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
        expect((await lineStates(orderId))[0].status).toBe("pending");
        expect((await order(orderId)).payment_status).toBe("pending");
      });

      it("another restaurant's reset changes nothing", async () => {
        const { orderId } = await openTable();
        await sessions.closeTableSession({ audit: ownerAudit(), businessId: BIZ_B, userId: USER_B, tableId: T1, reason: "owner_reset" });
        expect((await lineStates(orderId))[0].status).toBe("pending");
        expect((await order(orderId)).payment_status).toBe("pending");
        expect(await sessionRow()).toMatchObject({ status: "open" });
      });
    });

    describe("moving a tab to another table (the existing switch-table update)", () => {
      const move = (orderId: string, to: string) =>
        db.query(`UPDATE public.orders SET table_id = $2, updated_at = now() WHERE id = $1 AND payment_status = 'pending'`, [orderId, to]);

      it("moves the session with the tab, so the members keep working and see the new table", async () => {
        const { captain, orderId } = await openTable();
        await move(orderId, T2);
        expect((await db.query(`SELECT table_id FROM public.table_sessions`)).rows[0].table_id).toBe(T2);
        expect((await db.query(`SELECT DISTINCT table_id FROM public.table_session_devices`)).rows).toEqual([{ table_id: T2 }]);
        expect(await sessions.readMemberView(captain.token)).toMatchObject({ state: "member", tableNumber: "T2", tableId: T2 });
        expect(await sessions.tableHasLiveSession(T1)).toBe(false);
        expect(await sessions.tableHasLiveSession(T2)).toBe(true);
      });

      it("move then pay: the session closes as paid and the names go", async () => {
        const { captain, orderId } = await openTable();
        await move(orderId, T2);
        await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
        expect(await sessionRow()).toEqual({ status: "closed", close_reason: "paid" });
        expect(await sessions.readMemberView(captain.token)).toEqual({ state: "none" });
        expect(await namesLeft()).toBe(0);
      });

      it("move then replace the QR: the new table's replacement closes it, the old table's does not", async () => {
        const { orderId } = await openTable();
        await move(orderId, T2);
        await db.query(`UPDATE public.restaurant_tables SET public_token = 'oldtablenew1' WHERE id = $1`, [T1]);
        expect((await sessionRow()).status).toBe("open");
        await db.query(`UPDATE public.restaurant_tables SET public_token = 'movedtablen1' WHERE id = $1`, [T2]);
        expect(await sessionRow()).toEqual({ status: "closed", close_reason: "table_replaced" });
        expect(await namesLeft()).toBe(0);
      });

      // Migration 044 (next-party PR 5): the target may have groups of its own, so a bill that arrives closes none of
      // them. A group starting there stays, beside the moved group.
      it("a draft someone started at the target table stays: the tab's group arrives beside it", async () => {
        const { orderId } = await openTable();
        const stranger = await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Stranger" });
        if (!stranger.ok) throw new Error("draft");
        await move(orderId, T2);
        const rows = (await db.query(`SELECT table_id, status, close_reason FROM public.table_sessions ORDER BY created_at`)).rows;
        expect(rows).toEqual([
          { table_id: T2, status: "open", close_reason: null },
          { table_id: T2, status: "draft", close_reason: null },
        ]);
        expect((await sessions.readMemberView(stranger.token)).state).not.toBe("none");
      });
    });

    describe("lock order: the order first, then the session", () => {
      async function holdOrderForPayment(orderId: string) {
        const payer = new pg.Client({ connectionString: process.env.DATABASE_URL });
        await payer.connect();
        await payer.query("BEGIN");
        await payer.query(`SELECT 1 FROM public.orders WHERE id = $1 FOR UPDATE`, [orderId]);
        return payer;
      }
      const sessionIsLockFree = async () => {
        const probe = new pg.Client({ connectionString: process.env.DATABASE_URL });
        await probe.connect();
        try {
          await probe.query("BEGIN");
          await probe.query(`SELECT 1 FROM public.table_sessions FOR UPDATE NOWAIT`);
          await probe.query("ROLLBACK");
          return true;
        } catch {
          return false;
        } finally {
          await probe.end();
        }
      };

      it("Nobody at this table? waits for the order without holding the session, so a payment cannot deadlock with it", async () => {
        const { orderId } = await openTable();
        const payer = await holdOrderForPayment(orderId);
        try {
          const cleanup = tabs.nobodyAtTable({ audit: ownerAudit(), ...owner, tableId: T1 });
          await new Promise((r) => setTimeout(r, 400));
          expect(await sessionIsLockFree()).toBe(true); // it is waiting on the order and holds no session lock
          await payer.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]); // trigger takes the session
          await payer.query("COMMIT");
          expect(await cleanup).toEqual({ ok: false, reason: "no_session" }); // payment won, nothing was torn
        } finally {
          await payer.end();
        }
        expect(await sessionRow()).toEqual({ status: "closed", close_reason: "paid" });
      });

      const probeNoWait = async (sql: string) => {
        const probe = new pg.Client({ connectionString: process.env.DATABASE_URL });
        await probe.connect();
        try {
          await probe.query("BEGIN");
          await probe.query(sql);
          await probe.query("ROLLBACK");
          return true;
        } catch {
          return false;
        } finally {
          await probe.end();
        }
      };

      it("removing a member takes the order and the session before the member's device, so a payment cannot deadlock with it", async () => {
        const { orderId } = await openTable();
        const joined = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Dorji" });
        if (!joined.ok) throw new Error(joined.reason);
        expect((await sessions.decideJoinRequest({ requestId: joined.requestId, decision: "allow", by: { kind: "owner", audit: ownerAudit(), ...owner } })).ok).toBe(true);
        const sessionId = (await db.query(`SELECT id FROM public.table_sessions`)).rows[0].id;
        const payer = await holdOrderForPayment(orderId);
        try {
          await payer.query(`SELECT 1 FROM public.table_sessions WHERE id = $1 FOR UPDATE`, [sessionId]); // payment's trigger, before it clears the devices
          const removal = sessions.removeMember({ sessionId, guestNumber: 2, by: { kind: "owner", audit: ownerAudit(), ...owner } });
          await new Promise((r) => setTimeout(r, 400));
          // it waits on the order and has not touched the member's device
          expect(await probeNoWait(`SELECT 1 FROM public.table_session_devices WHERE guest_number = 2 FOR UPDATE NOWAIT`)).toBe(true);
          await payer.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]); // clears the devices
          await payer.query("COMMIT");
          expect(await removal).toEqual({ ok: false, reason: "not_found" }); // payment won, no deadlock abort
        } finally {
          await payer.end();
        }
        expect(await sessionRow()).toEqual({ status: "closed", close_reason: "paid" });
      });

      it("a sweep that waits while the tab moves to another table clears the tab where it is now", async () => {
        const { orderId } = await openTable();
        await cancelAllLines(orderId);
        await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '11 minutes'`);
        const mover = new pg.Client({ connectionString: process.env.DATABASE_URL });
        await mover.connect();
        try {
          await mover.query("BEGIN");
          await mover.query(`UPDATE public.orders SET table_id = $2, updated_at = now() WHERE id = $1 AND payment_status = 'pending'`, [orderId, T2]);
          const sweep = sessions.sweepExpiredSessions(); // still sees the session at T1, then waits for the moving order
          await new Promise((r) => setTimeout(r, 400));
          await mover.query("COMMIT");
          await sweep;
        } finally {
          await mover.end();
        }
        expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
        expect(await sessionRow()).toEqual({ status: "closed", close_reason: "empty_timeout" });
        expect((await db.query(`SELECT 1 FROM public.orders WHERE payment_status = 'pending'`)).rowCount).toBe(0);
      });

      // A real connection that stops right after the first query containing `match` returns, until
      // resume() is called (nothing is faked: the query ran and its real result is what the code sees).
      function parkedClient(match: string) {
        const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
        let reached!: () => void;
        const paused = new Promise<void>((r) => (reached = r));
        let resume!: () => void;
        const barrier = new Promise<void>((r) => (resume = r));
        let first = true;
        const db = {
          query: async (sql: string, params?: unknown[]) => {
            const result = await client.query(sql, params);
            if (first && sql.includes(match)) {
              first = false;
              reached();
              await barrier;
            }
            return result;
          },
        } as unknown as Parameters<typeof sessions.closeExpiredSession>[0];
        return { client, db, paused, resume };
      }

      // The same for a service function that opens its own transaction: the next pool connection is parked.
      async function parkNextTransaction(match: string) {
        const { pool } = await import("@/lib/db");
        let reached!: () => void;
        const paused = new Promise<void>((r) => (reached = r));
        let resume!: () => void;
        const barrier = new Promise<void>((r) => (resume = r));
        const original = pool.connect.bind(pool) as unknown as () => Promise<pg.PoolClient>;
        const spy = vi.spyOn(pool, "connect").mockImplementationOnce((async () => {
          const client = await original();
          const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
          let first = true;
          (client as unknown as { query: unknown }).query = async (sql: unknown, params?: unknown) => {
            const result = await query(sql, params);
            if (first && typeof sql === "string" && sql.includes(match)) {
              first = false;
              reached();
              await barrier;
              // one stop only: the connection goes back to the pool and behaves normally afterwards
              delete (client as unknown as { query?: unknown }).query;
            }
            return result;
          };
          return client;
        }) as never);
        return { paused, resume, restore: () => spy.mockRestore() };
      }

      // Move the tab (and with it the session) to T2, commit, then have a payer lock the moved order.
      async function moveThenHoldForPayment(orderId: string) {
        await db.query(`UPDATE public.orders SET table_id = $2, updated_at = now() WHERE id = $1 AND payment_status = 'pending'`, [orderId, T2]);
        return holdOrderForPayment(orderId);
      }
      const idle = () => db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '3 hours'`);

      it("a move that commits between the expiry's first read and its first lock does not leave it holding the session while it waits for the new order", async () => {
        const { orderId } = await openTable();
        await idle();
        const sessionId = (await db.query(`SELECT id FROM public.table_sessions`)).rows[0].id;
        const parked = parkedClient("SELECT table_id, order_id FROM public.table_sessions");
        await parked.client.connect();
        let payer: pg.Client | undefined;
        try {
          await parked.client.query("BEGIN");
          const closing = sessions.closeExpiredSession(parked.db, sessionId);
          await parked.paused;
          payer = await moveThenHoldForPayment(orderId);
          parked.resume();
          await new Promise((r) => setTimeout(r, 400)); // the expiry now waits for T2's order
          expect(await sessionIsLockFree()).toBe(true); // and holds no session lock while it does
          await payer.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]); // trigger takes the session
          await payer.query("COMMIT");
          await expect(closing).resolves.toBe(false); // payment won; no deadlock abort
          await parked.client.query("COMMIT");
        } finally {
          await parked.client.end();
          await payer?.end();
        }
        expect(await sessionRow()).toEqual({ status: "closed", close_reason: "paid" });
      });

      it("a member's request that read its device before a committed move locks the order the session has now, not the old table's", async () => {
        const { captain, orderId } = await openTable();
        await idle();
        const parked = parkedClient("FROM public.table_session_devices WHERE token_hash");
        await parked.client.connect();
        let payer: pg.Client | undefined;
        try {
          await parked.client.query("BEGIN");
          const resolving = sessions.resolveMember(parked.db, captain.token);
          await parked.paused;
          payer = await moveThenHoldForPayment(orderId);
          parked.resume();
          await new Promise((r) => setTimeout(r, 400)); // waits for T2's order
          expect(await sessionIsLockFree()).toBe(true); // without holding the session
          await payer.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
          await payer.query("COMMIT");
          await expect(resolving).resolves.toBeNull(); // payment closed the session; no deadlock abort
          await parked.client.query("COMMIT");
        } finally {
          await parked.client.end();
          await payer?.end();
        }
        expect(await sessionRow()).toEqual({ status: "closed", close_reason: "paid" });
      });

      it("answering a join request that read its table before a committed move does not hold the session while it waits for the order", async () => {
        const { orderId } = await openTable();
        const joined = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Dorji" });
        if (!joined.ok) throw new Error(joined.reason);
        await idle();
        await db.query(`UPDATE public.table_access_requests SET expires_at = now() + interval '1 hour'`);
        const parked = await parkNextTransaction("FROM public.table_access_requests WHERE id = $1");
        let payer: pg.Client | undefined;
        try {
          const deciding = sessions.decideJoinRequest({ requestId: joined.requestId, decision: "allow", by: { kind: "owner", audit: ownerAudit(), ...owner } });
          await parked.paused;
          payer = await moveThenHoldForPayment(orderId);
          parked.resume();
          await new Promise((r) => setTimeout(r, 400));
          expect(await sessionIsLockFree()).toBe(true);
          await payer.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
          await payer.query("COMMIT");
          await expect(deciding).resolves.toEqual({ ok: false, reason: "session_closed" }); // no deadlock abort
        } finally {
          parked.restore();
          await payer?.end();
        }
        expect(await sessionRow()).toEqual({ status: "closed", close_reason: "paid" });
      });

      it("the sweep and the owner's write-off take the same order too", async () => {
        const { orderId } = await openTable();
        await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '3 hours'`);
        const payer = await holdOrderForPayment(orderId);
        try {
          const sweep = sessions.sweepExpiredSessions();
          await new Promise((r) => setTimeout(r, 400));
          expect(await sessionIsLockFree()).toBe(true);
          await payer.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
          await payer.query("COMMIT");
          await expect(sweep).resolves.toBeDefined(); // no deadlock abort
        } finally {
          await payer.end();
        }
        expect((await sessionRow()).close_reason).toBe("paid");
      });
    });
  });

  it("applies again without error (deploys re-run migrations)", async () => {
    const file = readFileSync(path.join(process.cwd(), "db", "local", "018_order_write_off.sql"), "utf8");
    await db.query(file);
    await db.query(file);
    await openTable();
  });
});
