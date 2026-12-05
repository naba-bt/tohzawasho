import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// A group's bill is found by the bill, never by the table (docs/plans/next-party-and-write-offs.md, 6.1 and 6.3; PR 3a)
// against a REAL Postgres. Migration 044 (PR 5) lets a table hold two unpaid bills; the second bill is built directly: each service must then touch only the
// bill it was meant for, and every answer of the owner must name its bill. Runs only with TEST_DATABASE_ADMIN_URL
// (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";

suite("a group's bill, not the table's (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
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
  const key = () => `bill-key-${++keys}-${Math.random().toString(36).slice(2, 8)}`;

  // A bill a waiter took (no phones): Suja × quantity, at the given rates.
  async function waiterBill(tableId = T1, quantity = 1, rates: { gst: number; service: number } = { gst: 5, service: 10 }) {
    const placed = await orders.placeStaffOrder({ newBill: true,
      businessId: BIZ_A, userId: USER_A, tableId, gstRate: rates.gst, serviceChargeRate: rates.service, specialNote: null,
      clientRequestId: key(),
      lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity }],
    });
    if (!placed.ok) throw new Error(`waiter bill: ${placed.code}`);
    return placed.order.id;
  }
  const bill = async (orderId: string) =>
    (await db.query(
      `SELECT o.payment_status, o.total::float8 AS total, o.write_off_reason,
              (SELECT count(*)::int FROM public.order_items i WHERE i.order_id = o.id AND i.status <> 'cancelled') AS lines
         FROM public.orders o WHERE o.id = $1`,
      [orderId],
    )).rows[0];
  const pendingBills = async (tableId = T1) =>
    (await db.query(`SELECT id FROM public.orders WHERE table_id = $1 AND payment_status = 'pending' ORDER BY id`, [tableId])).rows.map((r) => r.id as string);
  const sessionBill = async (sessionId: string) =>
    (await db.query(`SELECT order_id FROM public.table_sessions WHERE id = $1`, [sessionId])).rows[0]?.order_id ?? null;

  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity });
    if (!r.ok) throw new Error(r.reason);
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));
  // Earlier sends are moved back in time, past the spacing between two sends of one phone (MIN_SECONDS_BETWEEN_SENDS).
  const later = () => db.query(`UPDATE public.order_submissions SET created_at = created_at - interval '1 minute'`);
  const sendRound = async (token: string) => {
    await later();
    return rounds.sendRound({ cookieToken: token, rows: await rowsOf(token), clientRequestId: key() });
  };

  // A new group at T1 sends its first order (Pork Momo × 2), waiting for the owner.
  async function newGroupSends(nickname = "Pema") {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname });
    if (!started.ok) throw new Error(started.reason);
    await add(started.token, MOMO, MOMO_R, 2);
    const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
    if (!sent.ok) throw new Error(sent.reason);
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
    return { token: started.token, sessionId: started.sessionId, requestId: sent.requestId, card };
  }
  // The group's order is accepted onto a new bill (the table has none).
  async function openGroup() {
    const g = await newGroupSends();
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: g.requestId, ...owner, decision: "accept", expectedTotal: g.card.total });
    if (!accepted.ok) throw new Error(accepted.reason);
    return { ...g, orderId: accepted.orderId! };
  }

  describe("a later round, a large order and the rates go on the group's OWN bill", () => {
    it("with a waiter's bill at the same table, the group's round never lands on it", async () => {
      const group = await openGroup();
      const other = await waiterBill(T1, 3, { gst: 0, service: 0 });
      const before = await bill(other);

      await add(group.token, TEA, TEA_R, 1);
      // the basket is quoted at the group's own bill's rates (5% and 10%), not the waiter bill's 0%
      expect((await basket.readBasket(group.token))!.rates).toEqual({ gst: 5, service: 10 });
      const round = await sendRound(group.token);
      expect(round).toMatchObject({ ok: true, status: "placed", orderId: group.orderId });
      expect((await bill(group.orderId)).lines).toBe(2); // the first order's momo line and the round's suja
      expect(await bill(other)).toEqual(before);
    });

    it("a large order is shown once, at the group's bill's rates, and accepted onto that bill", async () => {
      const group = await openGroup();
      const other = await waiterBill(T1, 1, { gst: 0, service: 0 });
      await db.query(`UPDATE public.business_settings SET large_order_quantity = 1 WHERE business_id = $1`, [BIZ_A]);
      await add(group.token, TEA, TEA_R, 2);
      const held = await sendRound(group.token);
      expect(held).toMatchObject({ ok: true, status: "waiting" });

      const cards = await rounds.listLargeOrderCards(BIZ_A);
      expect(cards).toHaveLength(1); // never one card per unpaid bill at the table
      expect(cards[0].total).toBeCloseTo(80 * 1.15, 5); // the group's bill's rates, not the waiter bill's 0%
      const decided = await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: cards[0].request_id, ...owner, decision: "accept", expectedTotal: cards[0].total });
      expect(decided).toMatchObject({ ok: true, orderId: group.orderId });
      expect((await bill(other)).lines).toBe(1);
    });

    it("a group from before bills were linked sends nothing at a table whose bills cannot be told apart", async () => {
      const group = await openGroup();
      await db.query(`UPDATE public.table_sessions SET order_id = NULL WHERE id = $1`, [group.sessionId]);
      // with its one bill at the table, that bill is still its bill
      await add(group.token, TEA, TEA_R, 1);
      expect(await sendRound(group.token))
        .toMatchObject({ ok: true, orderId: group.orderId });
      expect(await sessionBill(group.sessionId)).toBe(group.orderId); // and the link is made for next time
      // with a second bill at the table and no link, which one is its bill is not known: nothing is placed
      await db.query(`UPDATE public.table_sessions SET order_id = NULL WHERE id = $1`, [group.sessionId]);
      const other = await waiterBill();
      await add(group.token, TEA, TEA_R, 1);
      expect(await sendRound(group.token))
        .toEqual({ ok: false, reason: "order_conflict" });
      expect((await bill(group.orderId)).lines).toBe(2);
      expect((await bill(other)).lines).toBe(1);
    });
  });

  describe("the first-order card lists every unpaid bill, and Accept names one (plan 6.3)", () => {
    it("the card lists both bills at the table, oldest first, each with what Accept would cost on it", async () => {
      const older = await waiterBill(T1, 1);
      const newer = await waiterBill(T1, 2, { gst: 0, service: 0 });
      const { card } = await newGroupSends();
      expect(card.unpaid_bills.map((b) => b.order_id)).toEqual([older, newer]);
      expect(card.unpaid_bills[0]).toMatchObject({ total: 46, total_if_continued: 230 }); // 200 at 5% and 10%
      expect(card.unpaid_bills[1]).toMatchObject({ total: 80, total_if_continued: 200 }); // 200 at that bill's 0%
      // the fields an owner screen of the previous build reads are the oldest bill's
      expect(card).toMatchObject({ unpaid_tab_total: 46, total_if_continued: 230 });
    });

    it("'continue' adds to the named bill only, and the group is linked to it", async () => {
      const older = await waiterBill(T1, 1);
      const newer = await waiterBill(T1, 2);
      const g = await newGroupSends();
      const chosen = g.card.unpaid_bills.find((b) => b.order_id === newer)!;
      const accepted = await first.decideFirstOrder({ audit: ownerAudit(),
        requestId: g.requestId, ...owner, decision: "accept", expectedTotal: chosen.total_if_continued,
        bill: { kind: "continue", orderId: newer },
      });
      expect(accepted).toMatchObject({ ok: true, orderId: newer });
      expect((await bill(newer)).lines).toBe(2);
      expect((await bill(older)).lines).toBe(1);
      expect(await sessionBill(g.sessionId)).toBe(newer);
    });

    it("'write_off_then_new' writes off ONLY the named bill, and the group starts a new one", async () => {
      const older = await waiterBill(T1, 1);
      const newer = await waiterBill(T1, 2);
      const g = await newGroupSends();
      const accepted = await first.decideFirstOrder({ audit: ownerAudit(),
        requestId: g.requestId, ...owner, decision: "accept", expectedTotal: g.card.total,
        bill: { kind: "write_off_then_new", orderId: older },
      });
      expect(accepted.ok).toBe(true);
      expect(await bill(older)).toMatchObject({ payment_status: "written_off", write_off_reason: "new_party" });
      expect(await bill(newer)).toMatchObject({ payment_status: "pending", lines: 1 });
      const own = await sessionBill(g.sessionId);
      expect(own).not.toBe(older);
      expect(own).not.toBe(newer);
      expect(await pendingBills()).toEqual([newer, own].sort());
    });

    it("refuses with nothing changed: an old-style answer with two bills, a kind it does not know, a bill not at this table", async () => {
      const older = await waiterBill(T1, 1);
      const newer = await waiterBill(T1, 2);
      const elsewhere = await waiterBill(T2, 1);
      const g = await newGroupSends();
      const snapshot = async () => [await bill(older), await bill(newer), await bill(elsewhere), (await first.listFirstOrderCards(BIZ_A)).length];
      const before = await snapshot();
      const accept = (extra: object) =>
        first.decideFirstOrder({ audit: ownerAudit(), requestId: g.requestId, ...owner, decision: "accept", expectedTotal: g.card.total, ...extra } as Parameters<typeof first.decideFirstOrder>[0]);

      expect(await accept({ unpaidTab: "continue" })).toEqual({ ok: false, reason: "table_changed" }); // which of the two?
      expect(await accept({ unpaidTab: "write_off" })).toEqual({ ok: false, reason: "table_changed" });
      expect(await accept({ bill: { kind: "merge", orderId: older } })).toEqual({ ok: false, reason: "table_changed" }); // a kind this build does not know
      expect(await accept({ bill: { kind: "continue", orderId: elsewhere } })).toEqual({ ok: false, reason: "table_changed" });
      expect(await accept({ bill: { kind: "write_off_then_new", orderId: elsewhere } })).toEqual({ ok: false, reason: "table_changed" });
      expect(await accept({})).toMatchObject({ ok: false, reason: "unpaid_tab" }); // no choice over a bill: the owner is asked
      expect(await snapshot()).toEqual(before);
      expect((await db.query(`SELECT status FROM public.table_access_requests WHERE id = $1`, [g.requestId])).rows[0].status).toBe("pending");
    });

    it("an old-style answer with exactly one bill is bound to that bill", async () => {
      const only = await waiterBill(T1, 1);
      const elsewhere = await waiterBill(T2, 1);
      const g = await newGroupSends();
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: g.requestId, ...owner, decision: "accept", expectedTotal: g.card.unpaid_bills[0].total_if_continued, unpaidTab: "continue" }))
        .toMatchObject({ ok: true, orderId: only });
      expect((await bill(elsewhere)).lines).toBe(1);
    });

    it("an old-style write-off with exactly one bill writes off that bill only, never another table's", async () => {
      const only = await waiterBill(T1, 1);
      const elsewhere = await waiterBill(T2, 1);
      const g = await newGroupSends();
      expect((await first.decideFirstOrder({ audit: ownerAudit(), requestId: g.requestId, ...owner, decision: "accept", expectedTotal: g.card.total, unpaidTab: "write_off" })).ok).toBe(true);
      expect((await bill(only)).payment_status).toBe("written_off");
      expect((await bill(elsewhere)).payment_status).toBe("pending");
    });

    it("a bill named by an answer that is paid in the meantime: nothing is placed", async () => {
      const only = await waiterBill(T1, 1);
      const g = await newGroupSends();
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [only]);
      expect(await first.decideFirstOrder({ audit: ownerAudit(),
        requestId: g.requestId, ...owner, decision: "accept", expectedTotal: g.card.unpaid_bills[0].total_if_continued,
        bill: { kind: "continue", orderId: only },
      })).toEqual({ ok: false, reason: "table_changed" });
      expect(await pendingBills()).toEqual([]);
    });
  });
});
