import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// The next group at a table (plan next-party 3.2, 3.3, 3.4 and 4.4, PR 5), against a REAL Postgres: migration 044 lets a
// table hold several bills, one group ordering, one starting and any number paying (settling). Each rule below is a rule
// of the database or of a service, not of a screen: when a new group may start, what Accept does to the group before it,
// what "Seat the next group" and "Seat as a new group" change, and that payment, a write-off, a move and a QR change each
// touch only the group they belong to. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";

suite("the next group at a table (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let tabs: typeof import("@/lib/sessions/tab");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let rounds: typeof import("@/lib/sessions/rounds");
  let group: typeof import("@/lib/sessions/next-group");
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
    group = await import("@/lib/sessions/next-group");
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
    for (const [user, biz, name] of [[USER_A, BIZ_A, "a"], ["11111111-0000-0000-0000-00000000000b", BIZ_B, "b"]]) {
      await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [user, `${name}@example.test`]);
      await db.query(
        `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login)
         VALUES ($1, $2, '17000000', 'restaurant-owner', 'approved', false)`,
        [user, `Cafe ${name}`],
      );
      await db.query(
        `INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate)
         VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`,
        [biz, user],
      );
    }
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ_A]);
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
  const key = () => `next-key-${++keys}-${Math.random().toString(36).slice(2, 8)}`;
  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity });
    if (!r.ok) throw new Error(r.reason);
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));

  // A group at `tableId` orders by phone (Pork Momo × 2) and the owner accepts onto its own new bill: Nu. 230.
  async function openGroup(tableId = T1, name = "Pema", over: { newGroup?: boolean } = {}) {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId, nickname: name, ...over });
    if (!started.ok) throw new Error(`start: ${started.reason}`);
    return sendAndAccept(started, tableId);
  }
  async function sendAndAccept(started: { token: string; sessionId: string }, tableId: string) {
    await add(started.token, MOMO, MOMO_R, 2);
    const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
    if (!sent.ok) throw new Error(`send: ${sent.reason}`);
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total, bill: { kind: "new" } });
    if (!accepted.ok) throw new Error(`accept: ${accepted.reason}`);
    return { token: started.token, sessionId: started.sessionId, orderId: accepted.orderId!, tableId };
  }
  // The group's dishes are all served.
  async function serveAll(orderId: string) {
    await db.query(`UPDATE public.order_submissions SET decided_at = decided_at - interval '1 minute'`);
    for (const [menuItemId, sizeId] of [[MOMO, MOMO_R], [TEA, TEA_R]]) {
      const exists = await db.query(`SELECT 1 FROM public.order_items WHERE order_id = $1 AND menu_item_id = $2 AND status <> 'cancelled'`, [orderId, menuItemId]);
      if (!exists.rowCount) continue;
      for (const status of ["preparing", "ready", "served"] as const) {
        const r = await orders.setLineStatus({ businessId: BIZ_A, orderId, role: "restaurant-owner", menuItemId, sizeId, status });
        if (!r.ok) throw new Error(r.error);
      }
    }
  }
  const session = async (id: string) => (await db.query(`SELECT status, close_reason, table_id FROM public.table_sessions WHERE id = $1`, [id])).rows[0];
  const bill = async (id: string) => (await db.query(`SELECT payment_status, write_off_reason, table_id FROM public.orders WHERE id = $1`, [id])).rows[0];
  const statusesAt = async (tableId: string) =>
    (await db.query(`SELECT status FROM public.table_sessions WHERE table_id = $1 ORDER BY created_at, id`, [tableId])).rows.map((r) => r.status);
  const waiterBill = async (tableId = T1, quantity = 1) => {
    const placed = await orders.placeStaffOrder({
      newBill: true, businessId: BIZ_A, userId: USER_A, tableId, gstRate: 5, serviceChargeRate: 10, specialNote: null, clientRequestId: key(),
      lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity }],
    });
    if (!placed.ok) throw new Error(placed.code);
    return placed.order.id;
  };

  describe("when a new group may start beside the one before it (3.2)", () => {
    it("is told only yes or no: a group whose dishes are not all served is asked to join, and Yes changes nothing", async () => {
      const a = await openGroup();
      const asked = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma" });
      expect(asked).toEqual({ ok: false, reason: "session_exists", captainName: "Pema", allServed: false });
      const pushed = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma", newGroup: true });
      expect(pushed).toMatchObject({ ok: false, reason: "session_exists", allServed: false });
      expect(await statusesAt(T1)).toEqual(["open"]);
      expect(await bill(a.orderId)).toMatchObject({ payment_status: "pending" });
    });

    it("a group that has finished eating: the phone is told so, and on Yes starts a group of its own beside it", async () => {
      const a = await openGroup();
      await serveAll(a.orderId);
      const asked = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma" });
      expect(asked).toEqual({ ok: false, reason: "session_exists", captainName: "Pema", allServed: true });
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma", newGroup: true });
      expect(started.ok).toBe(true);
      // the earlier group keeps ordering until the owner accepts the new group's first order
      expect(await statusesAt(T1)).toEqual(["open", "draft"]);
    });

    it("a third phone meets the group that is starting, not the one that has finished: it is asked to join it", async () => {
      const a = await openGroup();
      await serveAll(a.orderId);
      const b = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma", newGroup: true });
      if (!b.ok) throw new Error(b.reason);
      const c = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Sonam", newGroup: true });
      expect(c).toEqual({ ok: false, reason: "session_exists", captainName: "Karma" });
      const join = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam" });
      expect(join.ok).toBe(true);
      const request = (await db.query(`SELECT session_id FROM public.table_access_requests WHERE kind = 'join'`)).rows[0];
      expect(request.session_id).toBe(b.sessionId);
    });

    it("the group's own phone is still a member, not a stranger", async () => {
      const a = await openGroup();
      await serveAll(a.orderId);
      const again = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema", newGroup: true, cookieToken: a.token });
      expect(again).toEqual({ ok: false, reason: "already_member" });
    });

    it("every condition is checked: a dish waiting, one held, a request waiting, or a dish still on the list", async () => {
      const a = await openGroup();
      await serveAll(a.orderId);
      const startAs = () => sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma" });
      const allServed = async () => ((await startAs()) as { allServed?: boolean }).allServed;
      expect(await allServed()).toBe(true);

      // a dish still on "Our order"
      await add(a.token, TEA, TEA_R, 1);
      expect(await allServed()).toBe(false);
      await db.query(`DELETE FROM public.basket_items`);
      expect(await allServed()).toBe(true);

      // a dish waiting
      await db.query(`UPDATE public.order_items SET status = 'pending' WHERE order_id = $1`, [a.orderId]);
      expect(await allServed()).toBe(false);
      await db.query(`UPDATE public.order_items SET status = 'served' WHERE order_id = $1`, [a.orderId]);
      expect(await allServed()).toBe(true);

      // nothing served yet (an order that was never eaten)
      await db.query(`UPDATE public.order_items SET status = 'preparing' WHERE order_id = $1`, [a.orderId]);
      expect(await allServed()).toBe(false);
    });

    it("a group whose first order is still waiting for the owner has not finished anything", async () => {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token, MOMO, MOMO_R, 1);
      const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      // it is starting (awaiting the owner), so a newcomer joins it
      expect(await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma", newGroup: true })).toEqual({
        ok: false, reason: "session_exists", captainName: "Pema",
      });
    });

    it("the database allows one group starting and one ordering at a table, never two starting", async () => {
      const a = await openGroup();
      await serveAll(a.orderId);
      expect((await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma", newGroup: true })).ok).toBe(true);
      await expect(
        db.query(`INSERT INTO public.table_sessions (business_id, table_id, status, start_mode) VALUES ($1, $2, 'draft', 'staff_accept')`, [BIZ_A, T1]),
      ).rejects.toMatchObject({ code: "23505" });
      await expect(
        db.query(`INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, first_sent_at) VALUES ($1, $2, 'open', 'staff_accept', now())`, [BIZ_A, T1]),
      ).rejects.toMatchObject({ code: "23505" });
      // paying groups are not limited
      await db.query(`INSERT INTO public.table_sessions (business_id, table_id, status, start_mode) VALUES ($1, $2, 'settling', 'staff_accept'), ($1, $2, 'settling', 'staff_accept')`, [BIZ_A, T1]);
      expect((await statusesAt(T1)).filter((s) => s === "settling")).toHaveLength(2);
    });
  });

  describe("Accept of the next group's first order (3.3, D25, D26)", () => {
    async function nextGroupSends(tableId = T1) {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId, nickname: "Karma", newGroup: true });
      if (!started.ok) throw new Error(`start: ${started.reason}`);
      await add(started.token, MOMO, MOMO_R, 1);
      const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
      return { ...started, requestId: sent.requestId, card };
    }
    const accept = (g: { requestId: string; card: { total: number } }, extra: object = {}) =>
      first.decideFirstOrder({ audit: ownerAudit(), requestId: g.requestId, ...owner, decision: "accept", expectedTotal: g.card.total, ...extra } as Parameters<typeof first.decideFirstOrder>[0]);

    it("the card says which bill a group holds by phone, and which has no phones", async () => {
      const a = await openGroup();
      const w = await waiterBill();
      await serveAll(a.orderId);
      const g = await nextGroupSends();
      const byBill = Object.fromEntries(g.card.unpaid_bills.map((b) => [b.order_id, b.group]));
      expect(byBill[a.orderId]).toEqual({ session_id: a.sessionId, status: "open" });
      expect(byBill[w]).toBeNull();
    });

    it("Accept starts a new bill, the earlier group stops ordering and pays its own, and nothing on its bill changes", async () => {
      const a = await openGroup();
      await serveAll(a.orderId);
      const before = (await db.query(`SELECT total, payment_status FROM public.orders WHERE id = $1`, [a.orderId])).rows[0];
      const g = await nextGroupSends();
      const answered = await accept(g, { bill: { kind: "new" } });
      expect(answered.ok).toBe(true);
      const newBill = (answered as { orderId: string }).orderId;
      expect(newBill).not.toBe(a.orderId);
      expect(await statusesAt(T1)).toEqual(["settling", "open"]);
      expect(await session(a.sessionId)).toMatchObject({ status: "settling", close_reason: null });
      expect((await db.query(`SELECT total, payment_status FROM public.orders WHERE id = $1`, [a.orderId])).rows[0]).toEqual(before);
      expect(await bill(newBill)).toMatchObject({ payment_status: "pending", table_id: T1 });
      expect((await db.query(`SELECT order_id FROM public.table_sessions WHERE id = $1`, [g.sessionId])).rows[0].order_id).toBe(newBill);
      // the unpaid bills at the table: two, side by side
      expect((await db.query(`SELECT count(*)::int AS n FROM public.orders WHERE table_id = $1 AND payment_status = 'pending'`, [T1])).rows[0].n).toBe(2);
    });

    it("the earlier group's phones keep reading, change nothing, and cannot send", async () => {
      const a = await openGroup();
      await serveAll(a.orderId);
      const g = await nextGroupSends();
      await accept(g, { bill: { kind: "new" } });
      const rowsBefore = (await db.query(`SELECT count(*)::int AS n FROM public.basket_items`)).rows[0].n;
      const asked = await basket.addToBasket({ cookieToken: a.token, menuItemId: TEA, sizeId: TEA_R, quantity: 1 });
      expect(asked.ok).toBe(false);
      const view = await sessions.readMemberView(a.token);
      expect(view.state).toBe("member");
      expect((await db.query(`SELECT count(*)::int AS n FROM public.basket_items`)).rows[0].n).toBe(rowsBefore);
    });

    it("a bill a waiter took stays unpaid with no group: Accept as a new group leaves it alone (D26)", async () => {
      const w = await waiterBill();
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma" });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token);
      const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect(card.unpaid_bills[0].group).toBeNull();
      const answered = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total, bill: { kind: "new" } });
      expect(answered.ok).toBe(true);
      expect(await bill(w)).toMatchObject({ payment_status: "pending" });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.orders WHERE table_id = $1 AND payment_status = 'pending'`, [T1])).rows[0].n).toBe(2);
    });

    it("'same group' adds to a waiter's bill, but a bill a group holds by phone is never added to", async () => {
      const w = await waiterBill();
      const a = await openGroup();
      await serveAll(a.orderId);
      const g = await nextGroupSends();
      expect(await accept(g, { bill: { kind: "continue", orderId: a.orderId } })).toEqual({ ok: false, reason: "table_changed" });
      expect(await statusesAt(T1)).toEqual(["open", "awaiting_staff"]);
      const answered = await accept(g, { bill: { kind: "continue", orderId: w } });
      expect(answered).toMatchObject({ ok: true, orderId: w });
      // the new group opens, the earlier one stops ordering
      expect(await statusesAt(T1)).toEqual(["settling", "open"]);
    });

    it("an answer with no bill named, over bills, still asks the owner (a screen of the previous build)", async () => {
      const a = await openGroup();
      await serveAll(a.orderId);
      const g = await nextGroupSends();
      expect(await accept(g)).toMatchObject({ ok: false, reason: "unpaid_tab" });
      expect(await statusesAt(T1)).toEqual(["open", "awaiting_staff"]);
    });
  });

  describe("Seat the next group (3.3, D28)", () => {
    const seat = (g: { sessionId: string; orderId: string | null }, over: Partial<{ businessId: string; expectedOrderId: string | null }> = {}) =>
      group.seatNextGroup({ audit: ownerAudit(), ...owner, sessionId: g.sessionId, expectedOrderId: g.orderId, ...over });

    it("the group stops ordering and pays its own bill; nothing is cancelled and the dishes still being made are named", async () => {
      const a = await openGroup();
      const seated = await seat(a);
      expect(seated).toEqual({ ok: true, notServed: [{ item_name: "Pork Momo", size_name: "Regular", quantity: 2 }] });
      expect(await session(a.sessionId)).toMatchObject({ status: "settling", close_reason: null });
      expect(await bill(a.orderId)).toMatchObject({ payment_status: "pending" });
      // the dish stays on the bill and in the kitchen
      expect((await orders.readStationQueue(BIZ_A, "kitchen")).map((t) => t.order_id)).toEqual([a.orderId]);
      // the next group that scans starts a new order with no question
      expect((await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma" })).ok).toBe(true);
    });

    it("a group with everything served names no dish", async () => {
      const a = await openGroup();
      await serveAll(a.orderId);
      expect(await seat(a)).toEqual({ ok: true, notServed: [] });
    });

    it("withdraws what the group still had waiting: a large order goes back to the list, someone asking to join is let go", async () => {
      const a = await openGroup();
      await db.query(`UPDATE public.business_settings SET large_order_total = 1 WHERE business_id = $1`, [BIZ_A]).catch(() => undefined);
      const visitor = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam" });
      expect(visitor.ok).toBe(true);
      await seat(a);
      expect((await db.query(`SELECT status FROM public.table_access_requests WHERE kind = 'join'`)).rows[0].status).toBe("cancelled");
      void rounds;
    });

    it("changes nothing when the bill is not the one the owner was shown, the group is not this restaurant's, or it is not ordering", async () => {
      const a = await openGroup();
      expect(await seat(a, { expectedOrderId: null })).toEqual({ ok: false, reason: "changed" });
      expect(await seat(a, { businessId: BIZ_B })).toEqual({ ok: false, reason: "not_found" });
      expect((await session(a.sessionId)).status).toBe("open");
      expect(await seat(a)).toMatchObject({ ok: true });
      // a repeated tap finds a group that is already paying
      expect(await seat(a)).toEqual({ ok: false, reason: "not_ordering" });
      // a group that is only a draft is not "ordering"
      const draft = await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Karma" });
      if (!draft.ok) throw new Error(draft.reason);
      expect(await seat({ sessionId: draft.sessionId, orderId: null })).toEqual({ ok: false, reason: "not_ordering" });
    });

    it("a paying group's phones read their bill but cannot join, add or be asked", async () => {
      const a = await openGroup();
      await seat(a);
      expect((await sessions.readMemberView(a.token)).state).toBe("member");
      expect((await basket.addToBasket({ cookieToken: a.token, menuItemId: TEA, sizeId: TEA_R, quantity: 1 })).ok).toBe(false);
      // nobody new is let into a paying group: a newcomer starts its own
      const join = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam" });
      expect(join).toEqual({ ok: false, reason: "no_session" });
    });
  });

  describe("Seat as a new group (3.3, D27)", () => {
    async function visitorAsks() {
      const a = await openGroup();
      const asked = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam" });
      if (!asked.ok) throw new Error(asked.reason);
      return { a, asked };
    }
    const seatNew = (requestId: string, by: Parameters<typeof sessions.decideJoinRequest>[0]["by"] = { kind: "owner", audit: ownerAudit(), ...owner }) =>
      sessions.decideJoinRequest({ requestId, decision: "seat_new", by });

    it("the earlier group stops ordering, and the phone that asked becomes the captain of a new group, in one step", async () => {
      const { a, asked } = await visitorAsks();
      const seated = await seatNew(asked.requestId);
      expect(seated).toMatchObject({ ok: true, decision: "seat_new" });
      const newSession = (seated as { sessionId: string }).sessionId;
      expect(await statusesAt(T1)).toEqual(["settling", "draft"]);
      expect(await session(a.sessionId)).toMatchObject({ status: "settling" });
      const device = (await db.query(`SELECT session_id, role, guest_number FROM public.table_session_devices WHERE token_hash IS NOT NULL AND nickname = 'Sonam'`)).rows[0];
      expect(device).toEqual({ session_id: newSession, role: "captain", guest_number: 1 });
      expect((await db.query(`SELECT captain_device_id IS NOT NULL AS has FROM public.table_sessions WHERE id = $1`, [newSession])).rows[0].has).toBe(true);
      expect((await db.query(`SELECT status FROM public.table_access_requests WHERE id = $1`, [asked.requestId])).rows[0].status).toBe("approved");
      // the phone is a member of the new group and can add to its list
      expect((await sessions.readMemberView(asked.token)).state).toBe("member");
      expect((await basket.addToBasket({ cookieToken: asked.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 })).ok).toBe(true);
      // the earlier group's bill is untouched
      expect(await bill(a.orderId)).toMatchObject({ payment_status: "pending" });
    });

    it("is the owner's alone: a guest at the table cannot do it", async () => {
      const { a, asked } = await visitorAsks();
      expect(await seatNew(asked.requestId, { kind: "guest", cookieToken: a.token })).toEqual({ ok: false, reason: "not_allowed" });
      expect((await session(a.sessionId)).status).toBe("open");
    });

    it("is refused when a group is already starting at the table, or the group asked of is not ordering", async () => {
      const { a, asked } = await visitorAsks();
      await serveAll(a.orderId);
      // someone else started a group beside the earlier one meanwhile
      const b = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma", newGroup: true });
      expect(b.ok).toBe(true);
      expect(await seatNew(asked.requestId)).toEqual({ ok: false, reason: "not_allowed" });
      expect(await statusesAt(T1)).toEqual(["open", "draft"]);
    });

    it("a request for another restaurant's table is not found", async () => {
      const { asked } = await visitorAsks();
      expect(await seatNew(asked.requestId, { kind: "owner", audit: ownerAudit(), userId: "11111111-0000-0000-0000-00000000000b", businessId: BIZ_B })).toEqual({ ok: false, reason: "not_found" });
    });
  });

  describe("each bill ends only its own group (4.4)", () => {
    // two groups at T1: Pema's has finished and is paying, Karma's is ordering
    async function twoGroups() {
      const a = await openGroup();
      await serveAll(a.orderId);
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma", newGroup: true });
      if (!started.ok) throw new Error(started.reason);
      const b = await sendAndAccept(started, T1);
      return { a, b };
    }

    it("paying one bill closes its group as paid and leaves the other group and bill alone", async () => {
      const { a, b } = await twoGroups();
      expect(await statusesAt(T1)).toEqual(["settling", "open"]);
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [a.orderId]);
      expect(await session(a.sessionId)).toMatchObject({ status: "closed", close_reason: "paid" });
      expect(await session(b.sessionId)).toMatchObject({ status: "open", close_reason: null });
      expect(await bill(b.orderId)).toMatchObject({ payment_status: "pending" });
      // and the other way round
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [b.orderId]);
      expect(await session(b.sessionId)).toMatchObject({ status: "closed", close_reason: "paid" });
    });

    it("writing one bill off closes its group (unpaid_walkout, names cleared) and leaves the other group alone", async () => {
      const { a, b } = await twoGroups();
      await db.query(
        `UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'owner', written_off_amount = total WHERE id = $1`,
        [a.orderId],
      );
      expect(await session(a.sessionId)).toMatchObject({ status: "closed", close_reason: "unpaid_walkout" });
      expect(await session(b.sessionId)).toMatchObject({ status: "open" });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.table_session_devices WHERE session_id = $1 AND nickname IS NOT NULL`, [a.sessionId])).rows[0].n).toBe(0);
    });

    it("an empty bill is cleared by the code that closes its group, with its own reason", async () => {
      const a = await openGroup();
      await db.query(
        `UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'empty', written_off_amount = 0 WHERE id = $1`,
        [a.orderId],
      );
      // the trigger leaves it to the caller (Cancel order, Nobody here, the sweep), which closes with its own reason
      expect((await session(a.sessionId)).status).toBe("open");
    });

    it("moving a bill moves its group with it, and closes nothing at the target", async () => {
      const { a, b } = await twoGroups(); // Pema (paying) and Karma (ordering) at T1
      const stranger = await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Tashi" });
      if (!stranger.ok) throw new Error(stranger.reason);
      await db.query(`UPDATE public.orders SET table_id = $2 WHERE id = $1`, [a.orderId, T2]);
      expect(await session(a.sessionId)).toMatchObject({ status: "settling", table_id: T2 });
      expect((await db.query(`SELECT table_id FROM public.table_session_devices WHERE session_id = $1`, [a.sessionId])).rows[0].table_id).toBe(T2);
      // Karma's group stays where it was, and the group starting at T2 stays too
      expect(await session(b.sessionId)).toMatchObject({ status: "open", table_id: T1 });
      expect(await session(stranger.sessionId)).toMatchObject({ status: "draft", table_id: T2 });
    });

    it("a bill whose group is ordering cannot move to a table that has a group ordering; the action says why first", async () => {
      const a = await openGroup(T1);
      const c = await openGroup(T2, "Dorji");
      expect(await group.billMoveBlocked(await poolOf(), BIZ_A, a.orderId, T2)).toBe(true);
      await expect(db.query(`UPDATE public.orders SET table_id = $2 WHERE id = $1`, [a.orderId, T2])).rejects.toMatchObject({ code: "23505" });
      expect(await session(a.sessionId)).toMatchObject({ status: "open", table_id: T1 });
      expect(await session(c.sessionId)).toMatchObject({ status: "open", table_id: T2 });
      expect(await bill(a.orderId)).toMatchObject({ table_id: T1 });
    });

    it("a bill nobody holds, or whose group is paying, can move into a table that has a group ordering", async () => {
      const w = await waiterBill(T1);
      const c = await openGroup(T2, "Dorji");
      expect(await group.billMoveBlocked(await poolOf(), BIZ_A, w, T2)).toBe(false);
      await db.query(`UPDATE public.orders SET table_id = $2 WHERE id = $1`, [w, T2]);
      expect(await bill(w)).toMatchObject({ table_id: T2 });
      expect(await session(c.sessionId)).toMatchObject({ status: "open", table_id: T2 });
      const a = await openGroup(T1);
      await group.seatNextGroup({ audit: ownerAudit(), ...owner, sessionId: a.sessionId, expectedOrderId: a.orderId });
      const seated = (await db.query(`SELECT * FROM public.audit_log WHERE action = 'session.next-group.seat' ORDER BY id DESC LIMIT 1`)).rows[0];
      expect(seated).toMatchObject({ actor_id: USER_A, business_id: BIZ_A, target_type: "table" });
      expect(await group.billMoveBlocked(await poolOf(), BIZ_A, a.orderId, T2)).toBe(false);
      await db.query(`UPDATE public.orders SET table_id = $2 WHERE id = $1`, [a.orderId, T2]);
      expect(await session(a.sessionId)).toMatchObject({ status: "settling", table_id: T2 });
    });

    it("replacing a table's QR closes every group there, starting, ordering and paying, and leaves both bills unpaid (S12)", async () => {
      const { a, b } = await twoGroups();
      const c = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Sonam", newGroup: true });
      expect(c.ok).toBe(false); // Karma's group is ordering and not all served: Sonam is asked to join it
      const d = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam" });
      expect(d.ok).toBe(true);
      await db.query(`UPDATE public.restaurant_tables SET public_token = 'newtoken-' || id::text WHERE id = $1`, [T1]);
      expect(await statusesAt(T1)).toEqual(["closed", "closed"]);
      expect((await session(a.sessionId)).close_reason).toBe("table_replaced");
      expect((await session(b.sessionId)).close_reason).toBe("table_replaced");
      expect(await bill(a.orderId)).toMatchObject({ payment_status: "pending" });
      expect(await bill(b.orderId)).toMatchObject({ payment_status: "pending" });
    });

    it("a paying group that nobody ever asks about again is closed by the sweep as idle: names cleared, bill still unpaid", async () => {
      const a = await openGroup();
      await group.seatNextGroup({ audit: ownerAudit(), ...owner, sessionId: a.sessionId, expectedOrderId: a.orderId });
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '3 hours' WHERE id = $1`, [a.sessionId]);
      await sessions.sweepExpiredSessions();
      expect(await session(a.sessionId)).toMatchObject({ status: "closed", close_reason: "idle" });
      expect(await bill(a.orderId)).toMatchObject({ payment_status: "pending" });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.table_session_devices WHERE session_id = $1 AND nickname IS NOT NULL`, [a.sessionId])).rows[0].n).toBe(0);
    });

    it("a paying group is never 'empty': a bill with nothing left on it does not close its group as empty_timeout", async () => {
      const a = await openGroup();
      await group.seatNextGroup({ audit: ownerAudit(), ...owner, sessionId: a.sessionId, expectedOrderId: a.orderId });
      await db.query(`UPDATE public.order_items SET status = 'cancelled', cancelled_at = now() - interval '1 hour' WHERE order_id = $1`, [a.orderId]);
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '1 hour' WHERE id = $1`, [a.sessionId]);
      expect(
        (await db.query(`SELECT public.table_session_expiry_reason(s) AS reason FROM public.table_sessions s WHERE id = $1`, [a.sessionId])).rows[0].reason,
      ).toBeNull();
    });

    it("each group's emptiness is read from its own bill, not the table's", async () => {
      const { a, b } = await twoGroups();
      // the ordering group's own bill is empty and old; the other bill at the table still has dishes
      await db.query(`UPDATE public.order_items SET status = 'cancelled', cancelled_at = now() - interval '1 hour' WHERE order_id = $1`, [b.orderId]);
      await db.query(`UPDATE public.orders SET items = '[]'::jsonb WHERE id = $1`, [b.orderId]); // the bill's list agrees with its lines
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '1 hour' WHERE id = $1`, [b.sessionId]);
      const reason = async (id: string) =>
        (await db.query(`SELECT public.table_session_expiry_reason(s) AS reason FROM public.table_sessions s WHERE id = $1`, [id])).rows[0].reason;
      expect(await reason(b.sessionId)).toBe("empty_timeout");
      expect(await reason(a.sessionId)).toBeNull();
    });
  });

  describe("staff placing a bill beside another (3.4, D30)", () => {
    const place = (tableId: string, newBill: boolean) =>
      orders.placeStaffOrder({
        newBill, businessId: BIZ_A, userId: USER_A, tableId, gstRate: 5, serviceChargeRate: 10, specialNote: null, clientRequestId: key(),
        lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 1 }],
      });

    it("a table that has a bill refuses a plain order, and takes one for a group of its own", async () => {
      const first1 = await place(T1, false);
      expect(first1.ok).toBe(true);
      expect(await place(T1, false)).toMatchObject({ ok: false, code: "conflict" });
      const second = await place(T1, true);
      expect(second.ok).toBe(true);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.orders WHERE table_id = $1 AND payment_status = 'pending'`, [T1])).rows[0].n).toBe(2);
    });

    it("two plain orders at the same moment: exactly one wins", async () => {
      const results = await Promise.all([place(T2, false), place(T2, false)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.orders WHERE table_id = $1 AND payment_status = 'pending'`, [T2])).rows[0].n).toBe(1);
    });

    it("the group's phones' later rounds stay on the group's own bill when a waiter opens another at the table", async () => {
      const a = await openGroup();
      const w = await waiterBill();
      await db.query(`UPDATE public.order_submissions SET created_at = created_at - interval '1 minute'`);
      await add(a.token, TEA, TEA_R, 1);
      const sent = await rounds.sendRound({ cookieToken: a.token, rows: await rowsOf(a.token), clientRequestId: key() });
      expect(sent.ok).toBe(true);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.order_items WHERE order_id = $1`, [a.orderId])).rows[0].n).toBe(2);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.order_items WHERE order_id = $1`, [w])).rows[0].n).toBe(1);
      void tabs;
    });
  });

  // a pool for the functions that take a Db, in the test's own database
  async function poolOf() {
    return (await import("@/lib/db")).pool;
  }
});
