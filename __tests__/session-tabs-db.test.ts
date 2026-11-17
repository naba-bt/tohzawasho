import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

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
  async function guestJoins(captainToken: string, nickname = "Dorji") {
    const j = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname });
    if (!j.ok) throw new Error(j.reason);
    const d = await sessions.decideJoinRequest({ requestId: j.requestId, decision: "allow", by: { kind: "captain", cookieToken: captainToken } });
    if (!d.ok) throw new Error(d.reason);
    return j;
  }
  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1, note?: string) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity, note });
    if (!r.ok) throw new Error(r.reason);
    return r.rowId;
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));
  const send = (token: string | undefined, rows: Array<{ id: string; version: number }>, key = "req-key-0001") =>
    first.sendFirstOrder({ cookieToken: token, rows, clientRequestId: key });
  async function sentFirstOrder() {
    const captain = await captainStarts();
    await add(captain.token, MOMO, MOMO_R, 2);
    await add(captain.token, TEA, TEA_R, 1);
    const r = await send(captain.token, await rowsOf(captain.token));
    if (!r.ok) throw new Error(r.reason);
    return { captain, request: r };
  }
  // What the owner's Accept sends back: the total on the card in front of them.
  const accept = async (requestId: string, extra: { unpaidTab?: "continue" | "write_off" } = {}) => {
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === requestId);
    return first.decideFirstOrder({ requestId, ...owner, decision: "accept", expectedTotal: card?.total ?? 0, ...extra });
  };
  const count = async (table: string) => (await db.query(`SELECT 1 FROM public.${table}`)).rowCount;

  async function openTable(nickname = "Pema") {
    const captain = await captainStarts(nickname);
    await add(captain.token, MOMO, MOMO_R, 2);
    const sent = await send(captain.token, await rowsOf(captain.token));
    if (!sent.ok) throw new Error(sent.reason);
    const accepted = await accept(sent.requestId);
    if (!accepted.ok) throw new Error(`accept: ${accepted.reason}`);
    return { captain, orderId: accepted.orderId! };
  }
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
      expect(await tabs.writeOffTab({ businessId: BIZ_B, userId: USER_B, orderId })).toEqual({ ok: false, reason: "not_found" });
      const result = await tabs.writeOffTab({ ...owner, orderId });
      expect(result.ok).toBe(true);
      expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "owner" });
      expect((await db.query(`SELECT written_off_by FROM public.orders WHERE id = $1`, [orderId])).rows[0].written_off_by).toBe(USER_A);
      expect(await sessionRow()).toEqual({ status: "closed", close_reason: "unpaid_walkout" });
      expect(await namesLeft()).toBe(0);
      expect(await tabs.writeOffTab({ ...owner, orderId })).toEqual({ ok: false, reason: "not_open" });
      expect(await orders.readStationQueue(BIZ_A, "kitchen")).toEqual([]); // its lines leave the queue
      expect((await db.query(`SELECT 1 FROM public.orders WHERE payment_status = 'completed'`)).rowCount).toBe(0);
      // the table is free for the next party
      expect((await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Next" })).ok).toBe(true);
    });

    it("a tab with no live lines is written off as empty", async () => {
      const { orderId } = await openTable();
      await db.query(`UPDATE public.order_items SET status = 'cancelled', cancelled_at = now()`);
      expect((await tabs.writeOffTab({ ...owner, orderId })).ok).toBe(true);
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
    const cancelAll = (minutesAgo = 0) =>
      db.query(`UPDATE public.order_items SET status = 'cancelled', cancelled_at = now() - make_interval(mins => $1)`, [minutesAgo]);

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
      const result = await tabs.nobodyAtTable({ ...owner, tableId: T1 });
      expect(result).toEqual({ ok: true, cancelledLines: 1 });

      expect((await db.query(`SELECT status, cancel_reason FROM public.order_items`)).rows).toEqual([{ status: "cancelled", cancel_reason: "nobody_there" }]);
      expect(await sessionRow()).toEqual({ status: "closed", close_reason: "nobody_there" });
      expect(await order(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
      expect(await namesLeft()).toBe(0);
      expect(await orders.readStationQueue(BIZ_A, "kitchen")).toEqual([]);
      expect(await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Pema", cookieToken: captain.token })).toEqual({ ok: false, reason: "blocked" });
    });

    it("works for two minutes only, and only on an open session", async () => {
      expect(await tabs.nobodyAtTable({ ...owner, tableId: T1 })).toEqual({ ok: false, reason: "no_session" });
      await openTable();
      await db.query(`UPDATE public.table_sessions SET first_sent_at = now() - interval '3 minutes'`);
      expect(await tabs.nobodyAtTable({ ...owner, tableId: T1 })).toEqual({ ok: false, reason: "too_late" });
      expect(await tabs.nobodyAtTable({ businessId: BIZ_B, userId: USER_B, tableId: T1 })).toEqual({ ok: false, reason: "no_session" });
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

      expect(await tabs.nobodyAtTable({ ...owner, tableId: T1 })).toEqual({ ok: true, cancelledLines: 1 });
      expect(await order(staff.order.id)).toMatchObject({ payment_status: "pending" });
      expect((await db.query(`SELECT item_name, status FROM public.order_items ORDER BY seq`)).rows).toEqual([
        { item_name: "Suja", status: "pending" },
        { item_name: "Pork Momo", status: "cancelled" },
      ]);
    });
  });

  it("applies again without error (deploys re-run migrations)", async () => {
    const file = readFileSync(path.join(process.cwd(), "db", "local", "018_order_write_off.sql"), "utf8");
    await db.query(file);
    await db.query(file);
    await openTable();
  });
});
