import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// PR 3b of the next-party plan (docs/plans/next-party-and-write-offs.md, 6.1): the locks, Reset, the write-offs,
// "Nobody at this table?", the expiry sweep and the staff session list act on ONE group's bill, never on "the table's"
// bills, against a REAL Postgres. Migration 044 (PR 5) lets a table hold two unpaid bills and a group be "settling" (paying), so these tests can build both. The second
// bill is a waiter's, at the same table as a group ordering by phone. Runs only with TEST_DATABASE_ADMIN_URL
// (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const T1 = "33333333-1111-0000-0000-000000000001";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";

suite("one group's bill: locks, reset, write-offs and the sweep (real database)", () => {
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
  const key = () => `lock-key-${++keys}-${Math.random().toString(36).slice(2, 8)}`;

  // A bill a waiter took (no phones): Suja × quantity.
  async function waiterBill(quantity = 1) {
    const placed = await orders.placeStaffOrder({ newBill: true,
      businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate: 5, serviceChargeRate: 10, specialNote: null, clientRequestId: key(),
      lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity }],
    });
    if (!placed.ok) throw new Error(`waiter bill: ${placed.code}`);
    return placed.order.id;
  }
  const bill = async (orderId: string) =>
    (await db.query(
      `SELECT o.payment_status, o.write_off_reason,
              (SELECT count(*)::int FROM public.order_items i WHERE i.order_id = o.id AND i.status <> 'cancelled') AS lines
         FROM public.orders o WHERE o.id = $1`,
      [orderId],
    )).rows[0];
  const session = async (sessionId: string) =>
    (await db.query(`SELECT status, close_reason FROM public.table_sessions WHERE id = $1`, [sessionId])).rows[0];
  // every dish on the bill cancelled the real way (rows and the bill's JSON together), so the bill is empty
  const emptyBill = async (orderId: string) => {
    const lines = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1 AND status <> 'cancelled'`, [orderId])).rows;
    for (const line of lines) {
      const r = await orders.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId, userId: USER_A, role: "restaurant-owner", lineId: line.id, reason: "test" });
      if (!r.ok) throw new Error(r.error);
    }
  };

  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity });
    if (!r.ok) throw new Error(r.reason);
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));

  // A group at T1 orders by phone (Pork Momo × 2) and the owner accepts it onto its own new bill: Nu. 230.
  async function openGroup(nickname = "Pema") {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname });
    if (!started.ok) throw new Error(started.reason);
    await add(started.token, MOMO, MOMO_R, 2);
    const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
    if (!sent.ok) throw new Error(sent.reason);
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
    if (!accepted.ok) throw new Error(accepted.reason);
    return { token: started.token, sessionId: started.sessionId, orderId: accepted.orderId! };
  }
  // The usual set-up: the group's own bill (Nu. 230), then a waiter's bill at the same table (Suja × 10, Nu. 460).
  async function groupAndWaiterBill() {
    const group = await openGroup();
    const waiter = await waiterBill(10);
    return { group, waiter };
  }

  describe("the owner's Reset wipes the group's own bill only (6.3 rule 5)", () => {
    it("cancels and writes off the group's bill; the waiter's bill at the same table is untouched", async () => {
      const { group, waiter } = await groupAndWaiterBill();
      const result = await sessions.closeTableSession({ audit: ownerAudit(),
        ...owner, tableId: T1, reason: "owner_reset", note: "Guests left", expectedTotal: 230, expectedOrderId: group.orderId, expectedSessionId: group.sessionId,
      });
      expect(result).toEqual({ closed: true });
      expect(await bill(group.orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "owner", lines: 0 });
      expect(await bill(waiter)).toMatchObject({ payment_status: "pending", lines: 1 });
      expect(await session(group.sessionId)).toEqual({ status: "closed", close_reason: "owner_reset" });
    });

    it("is refused, with nothing changed, when the confirmation named another bill at the table", async () => {
      const { group, waiter } = await groupAndWaiterBill();
      const result = await sessions.closeTableSession({ audit: ownerAudit(),
        ...owner, tableId: T1, reason: "owner_reset", note: "Guests left", expectedTotal: 460, expectedOrderId: waiter, expectedSessionId: group.sessionId,
      });
      expect(result).toEqual({ closed: false, changed: { total: 230, replaced: true } });
      expect(await bill(group.orderId)).toMatchObject({ payment_status: "pending", lines: 1 });
      expect(await bill(waiter)).toMatchObject({ payment_status: "pending", lines: 1 });
      expect((await session(group.sessionId)).status).toBe("open");
    });

    it("a plain Close of the group clears only the group's own bill when it is empty", async () => {
      const { group, waiter } = await groupAndWaiterBill();
      await emptyBill(group.orderId);
      await emptyBill(waiter);
      await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
      expect(await bill(group.orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
      expect((await bill(waiter)).payment_status).toBe("pending"); // empty too, but not this group's
    });
  });

  describe("the owner's list of groups reads each group's own bill", () => {
    it("shows the group's bill, not the larger waiter's bill at the table", async () => {
      const { group } = await groupAndWaiterBill();
      const listed = await sessions.readStaffSessions(BIZ_A);
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ session_id: group.sessionId, tab: { orderId: group.orderId, total: 230, waiting: 2 } });
      expect(listed[0].since).not.toBeNull();
    });

    it("lists a settling (paying) group too, with its own bill", async () => {
      const { group } = await groupAndWaiterBill();
      await db.query(`UPDATE public.table_sessions SET status = 'settling' WHERE id = $1`, [group.sessionId]);
      const listed = await sessions.readStaffSessions(BIZ_A);
      expect(listed).toMatchObject([{ session_id: group.sessionId, status: "settling", tab: { orderId: group.orderId, total: 230 } }]);
    });
  });

  describe("the owner's write-off of a bill closes only that bill's group", () => {
    it("writing off the waiter's bill leaves the group ordering by phone open", async () => {
      const { group, waiter } = await groupAndWaiterBill();
      expect(await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId: waiter, note: "Left without paying", expectedTotal: 460 })).toMatchObject({ ok: true });
      expect((await bill(waiter)).payment_status).toBe("written_off");
      expect((await session(group.sessionId)).status).toBe("open");
      expect((await bill(group.orderId)).payment_status).toBe("pending");
    });

    it("writing off the group's bill closes the group (unpaid_walkout) and leaves the waiter's bill", async () => {
      const { group, waiter } = await groupAndWaiterBill();
      expect(await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId: group.orderId, note: "Left without paying", expectedTotal: 230 })).toMatchObject({ ok: true });
      expect(await session(group.sessionId)).toEqual({ status: "closed", close_reason: "unpaid_walkout" });
      expect((await bill(waiter)).payment_status).toBe("pending");
    });

    it("an empty bill is cleared at Nu. 0 by its own id, not the table's other empty bill", async () => {
      const { group, waiter } = await groupAndWaiterBill();
      await emptyBill(group.orderId);
      await emptyBill(waiter);
      expect(await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId: waiter, note: "Nothing on it", expectedTotal: 0 })).toMatchObject({ ok: true, empty: true });
      expect((await bill(waiter)).write_off_reason).toBe("empty");
      expect((await bill(group.orderId)).payment_status).toBe("pending");
    });
  });

  describe("Nobody at this table? clears the group's own bill only", () => {
    it("takes back the group's first order and leaves another empty bill at the table alone", async () => {
      const { group, waiter } = await groupAndWaiterBill();
      await emptyBill(waiter);
      expect(await tabs.nobodyAtTable({ audit: ownerAudit(), ...owner, tableId: T1 })).toEqual({ ok: true, cancelledLines: 1 });
      expect(await bill(group.orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
      expect((await bill(waiter)).payment_status).toBe("pending"); // empty, but not the group's
      expect(await session(group.sessionId)).toEqual({ status: "closed", close_reason: "nobody_there" });
    });
  });

  describe("the expiry sweep", () => {
    it("an expired group clears only its own empty bill", async () => {
      const { group, waiter } = await groupAndWaiterBill();
      await emptyBill(group.orderId);
      await emptyBill(waiter);
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '3 hours' WHERE id = $1`, [group.sessionId]);
      expect((await sessions.sweepExpiredSessions()).closed).toBe(1);
      expect(await bill(group.orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
      expect((await bill(waiter)).payment_status).toBe("pending");
    });

    it("closes a settling group whose phones never ask again: its names are cleared and its bill stays unpaid (review P2)", async () => {
      const { group } = await groupAndWaiterBill();
      await db.query(`UPDATE public.table_sessions SET status = 'settling', last_activity_at = now() - interval '3 hours' WHERE id = $1`, [group.sessionId]);
      expect((await sessions.sweepExpiredSessions()).closed).toBe(1);
      expect((await session(group.sessionId)).status).toBe("closed");
      const names = await db.query(`SELECT nickname FROM public.table_session_devices WHERE session_id = $1`, [group.sessionId]);
      expect(names.rows.every((r) => r.nickname === null)).toBe(true);
      expect((await bill(group.orderId)).payment_status).toBe("pending");
    });
  });

  describe("locks: a group holds its own bill, not the table's", () => {
    it("a group's later round does not wait for another bill at the table that someone holds", async () => {
      const { group, waiter } = await groupAndWaiterBill();
      const payer = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await payer.connect();
      try {
        await payer.query("BEGIN");
        await payer.query(`SELECT 1 FROM public.orders WHERE id = $1 FOR UPDATE`, [waiter]); // e.g. the waiter's bill being paid
        await add(group.token, TEA, TEA_R, 1);
        await db.query(`UPDATE public.order_submissions SET created_at = created_at - interval '1 minute'`);
        const round = rounds.sendRound({ cookieToken: group.token, rows: await rowsOf(group.token), clientRequestId: key() });
        const waited = await Promise.race([round.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 5000))]);
        expect(waited).toBe(false);
        expect(await round).toMatchObject({ ok: true, status: "placed", orderId: group.orderId });
      } finally {
        await payer.query("ROLLBACK").catch(() => {});
        await payer.end();
      }
    });
  });

  describe("a settling (paying) group changes nothing from its phones, and nothing at its table changes it", () => {
    async function settlingGroupWithAsk() {
      const group = await openGroup();
      const joined = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Dorji" });
      if (!joined.ok) throw new Error(joined.reason);
      const allowed = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Karma" });
      if (!allowed.ok) throw new Error(allowed.reason);
      expect((await sessions.decideJoinRequest({ requestId: allowed.requestId, decision: "allow", by: { kind: "owner", audit: ownerAudit(), ...owner } })).ok).toBe(true);
      await db.query(`UPDATE public.table_sessions SET status = 'settling' WHERE id = $1`, [group.sessionId]);
      return { group, waitingAsk: joined.requestId };
    }

    it("its phone may read the list but not add to it or send", async () => {
      const { group } = await settlingGroupWithAsk();
      expect(await basket.readBasket(group.token)).not.toBeNull();
      expect(await basket.addToBasket({ cookieToken: group.token, menuItemId: TEA, sizeId: TEA_R, quantity: 1 })).toEqual({ ok: false, reason: "not_a_member" });
      const row = { id: "77777777-0000-0000-0000-000000000001", version: 1 };
      expect(await rounds.sendRound({ cookieToken: group.token, rows: [row], clientRequestId: key() })).toMatchObject({ ok: false, reason: "not_a_member" });
    });

    it("nobody new is let in, and nobody is removed", async () => {
      const { group, waitingAsk } = await settlingGroupWithAsk();
      expect(await sessions.decideJoinRequest({ requestId: waitingAsk, decision: "allow", by: { kind: "owner", audit: ownerAudit(), ...owner } })).toEqual({ ok: false, reason: "session_closed" });
      expect(await sessions.removeMember({ sessionId: group.sessionId, guestNumber: 3, by: { kind: "owner", audit: ownerAudit(), ...owner } })).toEqual({ ok: false, reason: "not_allowed" });
    });
  });
});
