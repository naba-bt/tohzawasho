import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// Write-off records and the Transactions page against a REAL Postgres (docs/plans/next-party-and-write-offs.md, 3.6 and
// 4.1; PR 2): migration 039's columns and backfill, every write-off path recording what it threw away, and the one SQL
// statement that lists payments and write-offs together. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const WAITER = "11111111-0000-0000-0000-0000000000a1";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const TB = "33333333-1111-0000-0000-0000000000b1";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";
const MIGRATION = path.join(process.cwd(), "db", "local", "039_write_off_record.sql");

suite("write-off records and Transactions (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let orders: typeof import("@/lib/orders/service");
  let tabs: typeof import("@/lib/sessions/tab");
  let tx: typeof import("@/lib/orders/transactions");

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
    tx = await import("@/lib/orders/transactions");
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
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'waiter@tzs.internal', 'x')`, [WAITER]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, username, employer_business_id)
       VALUES ($1, 'Cafe a', '17000001', 'waiter', 'approved', false, 'waiter1', $2)`,
      [WAITER, BIZ_A],
    );
    await db.query(
      `INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $4, 'T1'), ($2, $4, 'T2'), ($3, $5, 'B1')`,
      [T1, T2, TB, BIZ_A, BIZ_B],
    );
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $2, 'Food')`, [CAT, BIZ_A]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $3, 'Pork Momo'), ($2, $3, 'Suja')`, [MOMO, TEA, CAT]);
    await db.query(
      `INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $3, 'Regular', 100), ($2, $4, 'Cup', 40)`,
      [MOMO_R, TEA_R, MOMO, TEA],
    );
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const owner = { businessId: BIZ_A, userId: USER_A };
  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity });
    if (!r.ok) throw new Error(r.reason);
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));
  const accept = async (requestId: string, extra: { unpaidTab?: "continue" | "write_off" } = {}) => {
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === requestId);
    return first.decideFirstOrder({ audit: ownerAudit(), requestId, ...owner, decision: "accept", expectedTotal: card?.total ?? 0, ...extra });
  };
  // A table ordering from phones with 2 momos (Nu. 200 + 5% + 10% = Nu. 230).
  async function openTable() {
    const captain = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
    if (!captain.ok) throw new Error(captain.reason);
    await add(captain.token, MOMO, MOMO_R, 2);
    const sent = await first.sendFirstOrder({ cookieToken: captain.token, rows: await rowsOf(captain.token), clientRequestId: "req-key-0001" });
    if (!sent.ok) throw new Error(sent.reason);
    const accepted = await accept(sent.requestId);
    if (!accepted.ok) throw new Error(`accept: ${accepted.reason}`);
    return { captain, orderId: accepted.orderId! };
  }
  const serveAll = async (orderId: string) => {
    await db.query(`UPDATE public.order_submissions SET decided_at = decided_at - interval '1 minute'`);
    const r = await orders.setLineStatus({ businessId: BIZ_A, orderId, role: "restaurant-owner", menuItemId: MOMO, sizeId: MOMO_R, status: "served" });
    if (!r.ok) throw new Error(r.error);
  };
  const bill = async (id: string) => {
    const r = (
      await db.query(
        `SELECT payment_status, write_off_reason, written_off_amount, write_off_note, write_off_dishes, written_off_by, total
           FROM public.orders WHERE id = $1`,
        [id],
      )
    ).rows[0];
    return { ...r, written_off_amount: r.written_off_amount === null ? null : Number(r.written_off_amount), total: Number(r.total) };
  };
  // A bill inserted as it is (a closed one: the one-unpaid-bill-per-table index only covers pending bills).
  async function insertBill(o: {
    business?: string; table?: string; total: number; status: "completed" | "written_off";
    reason?: string; amount?: number | null; note?: string | null; by?: string | null; at?: string;
  }): Promise<string> {
    const r = await db.query<{ id: string }>(
      `INSERT INTO public.orders (business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status,
                                  written_off_at, written_off_by, write_off_reason, written_off_amount, write_off_note)
       VALUES ($1, $2, '[]'::jsonb, $3, 0, 0, $3, $4,
               CASE WHEN $4 = 'written_off' THEN coalesce($9::timestamptz, now()) END, $8, $5, $6, $7)
       RETURNING id`,
      [o.business ?? BIZ_A, o.table ?? T1, o.total, o.status, o.reason ?? null, o.amount ?? null, o.note ?? null, o.by ?? null, o.at ?? null],
    );
    return r.rows[0].id;
  }
  async function insertPayment(o: { orderId: string; business?: string; amount: number; bank?: string; phone?: string; journal?: string; at?: string }) {
    const participant = { bank_name: o.bank ?? "Cash", phone_number: o.phone ?? "", journal_number: o.journal ?? "", amount: o.amount, person_index: 1 };
    const r = await db.query<{ id: string }>(
      `INSERT INTO public.payments (order_id, business_id, bank_name, total_amount, participants_json, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, coalesce($6::timestamptz, now())) RETURNING id`,
      [o.orderId, o.business ?? BIZ_A, o.bank ?? "Cash", o.amount, JSON.stringify([participant]), o.at ?? null],
    );
    return r.rows[0].id;
  }

  describe("migration 039", () => {
    it("keeps a reason between 3 and 200 characters and an amount that is not negative", async () => {
      const id = await insertBill({ total: 100, status: "written_off", reason: "owner", amount: 100 });
      await expect(db.query(`UPDATE public.orders SET write_off_note = 'ab' WHERE id = $1`, [id])).rejects.toThrow();
      await expect(db.query(`UPDATE public.orders SET write_off_note = repeat('x', 201) WHERE id = $1`, [id])).rejects.toThrow();
      await expect(db.query(`UPDATE public.orders SET written_off_amount = -1 WHERE id = $1`, [id])).rejects.toThrow();
      await db.query(`UPDATE public.orders SET write_off_note = 'walked out' WHERE id = $1`, [id]);
    });

    it("backfills the amount of every older write-off, from the reset's event when there is one, and changes nothing on a second run", async () => {
      const owned = await insertBill({ total: 230, status: "written_off", reason: "owner" });
      const newParty = await insertBill({ table: T2, total: 115, status: "written_off", reason: "new_party" });
      const reset = await insertBill({ total: 0, status: "written_off", reason: "empty", by: USER_A });
      const resetBadNote = await insertBill({ table: T2, total: 0, status: "written_off", reason: "empty", by: USER_A });
      const systemEmpty = await insertBill({ total: 0, status: "written_off", reason: "empty" });
      const alreadySet = await insertBill({ total: 500, status: "written_off", reason: "owner", amount: 99 });
      const event = (orderId: string, detail: object, at = "now()") =>
        db.query(
          `INSERT INTO public.table_session_events (business_id, session_id, actor_user_id, kind, detail, created_at)
           VALUES ($1, NULL, $2, 'table_reset', $3::jsonb, ${at})`,
          [BIZ_A, USER_A, JSON.stringify({ tableId: T1, orderId, ...detail })],
        );
      await event(reset, { note: "old note", amount: 10, dishes: { waiting: 0, preparing: 0, ready: 0, served: 1 } }, "now() - interval '1 hour'");
      await event(reset, { note: "  guests left  ", amount: 345.5, dishes: { waiting: 1, preparing: 0, ready: 0, served: 2 } });
      await event(resetBadNote, { note: "x", amount: 60 });

      await db.query(readFileSync(MIGRATION, "utf8"));
      expect(await bill(owned)).toMatchObject({ write_off_reason: "owner", written_off_amount: 230 });
      expect(await bill(newParty)).toMatchObject({ write_off_reason: "new_party", written_off_amount: 115 });
      expect(await bill(reset)).toMatchObject({
        write_off_reason: "empty",
        written_off_amount: 345.5,
        write_off_note: "guests left",
        write_off_dishes: { waiting: 1, preparing: 0, ready: 0, served: 2 },
      });
      expect(await bill(resetBadNote)).toMatchObject({ written_off_amount: 60, write_off_note: null, write_off_dishes: null });
      expect(await bill(systemEmpty)).toMatchObject({ written_off_amount: 0 });
      expect(await bill(alreadySet)).toMatchObject({ written_off_amount: 99 });

      const before = (await db.query(`SELECT id, written_off_amount, write_off_note FROM public.orders ORDER BY id`)).rows;
      await db.query(readFileSync(MIGRATION, "utf8"));
      expect((await db.query(`SELECT id, written_off_amount, write_off_note FROM public.orders ORDER BY id`)).rows).toEqual(before);
    });
  });

  describe("every write-off a person does records what it threw away", () => {
    it("Cancel and write off (reset): the amount, the reason and the dishes from before the dishes were cancelled", async () => {
      const { orderId } = await openTable();
      const logMark = (await db.query(`SELECT coalesce(max(id), 0)::int AS id FROM public.audit_log`)).rows[0].id as number;
      await serveAll(orderId);
      const result = await sessions.closeTableSession({ audit: ownerAudit(),
        ...owner, tableId: T1, reason: "owner_reset", note: "guests left without paying", expectedTotal: 230, expectedOrderId: orderId,
      });
      expect(result).toEqual({ closed: true });
      expect(await bill(orderId)).toMatchObject({
        payment_status: "written_off",
        write_off_reason: "owner",
        written_off_amount: 230,
        write_off_note: "guests left without paying",
        write_off_dishes: { waiting: 0, preparing: 0, ready: 0, served: 2 },
        written_off_by: USER_A,
        total: 0, // its dishes were cancelled, so the bill itself is at Nu. 0
      });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.order_items WHERE order_id = $1 AND status <> 'cancelled'`, [orderId])).rows[0].n).toBe(0);
      // the reset is "cancel and write off": the activity log says how much, why and where, never what the guests ordered
      const logged = (await db.query(`SELECT * FROM public.audit_log WHERE action = 'session.write-off' AND id > $1`, [logMark])).rows;
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ actor_id: USER_A, business_id: BIZ_A, changes: { amount: { to: 230 } }, detail: { note: "guests left without paying" } });
    });

    it("a reset of a table with nothing on its bill is not a loss: cleared at Nu. 0 as empty", async () => {
      const { orderId } = await openTable();
      const lines = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1`, [orderId])).rows;
      for (const line of lines) {
        const r = await orders.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId, userId: USER_A, role: "restaurant-owner", lineId: line.id, reason: "test" });
        if (!r.ok) throw new Error(r.error);
      }
      await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset", note: "nothing here", expectedTotal: 0, expectedOrderId: orderId });
      expect(await bill(orderId)).toMatchObject({ payment_status: "written_off", write_off_reason: "empty", written_off_amount: 0 });
    });

    it("Write off on Orders -> Tables: bound to the amount shown, keeps its dishes, records the reason", async () => {
      const { orderId } = await openTable();
      const logMark = (await db.query(`SELECT coalesce(max(id), 0)::int AS id FROM public.audit_log`)).rows[0].id as number;
      expect(await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId, note: "walked out", expectedTotal: 100 })).toEqual({ ok: false, reason: "bill_changed", tabTotal: 230 });
      expect((await bill(orderId)).payment_status).toBe("pending");
      expect((await db.query(`SELECT 1 FROM public.audit_log WHERE action = 'session.write-off' AND id > $1`, [logMark])).rowCount).toBe(0); // refused: nothing recorded

      expect(await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId, note: "walked out", expectedTotal: 230 })).toEqual({ ok: true, tabTotal: 230, empty: false });
      expect(await bill(orderId)).toMatchObject({
        payment_status: "written_off",
        write_off_reason: "owner",
        written_off_amount: 230,
        write_off_note: "walked out",
        write_off_dishes: { waiting: 2, preparing: 0, ready: 0, served: 0 },
        total: 230,
      });
      expect(await orders.readStationQueue(BIZ_A, "kitchen")).toEqual([]); // it leaves the kitchen's screen
      const logged = (await db.query(`SELECT * FROM public.audit_log WHERE action = 'session.write-off' AND id > $1`, [logMark])).rows;
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ actor_id: USER_A, business_id: BIZ_A, changes: { amount: { to: 230 } }, detail: { note: "walked out" } });
    });

    it("Write off on a bill with nothing left: cleared at Nu. 0, says so, keeps the reason, and is not a transaction", async () => {
      const { orderId } = await openTable();
      const lines = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1`, [orderId])).rows;
      for (const line of lines) {
        const r = await orders.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId, userId: USER_A, role: "restaurant-owner", lineId: line.id, reason: "test" });
        if (!r.ok) throw new Error(r.error);
      }
      expect(await tabs.writeOffTab({ audit: ownerAudit(), ...owner, orderId, note: "everything was cancelled", expectedTotal: 0 })).toEqual({ ok: true, tabTotal: 0, empty: true });
      expect(await bill(orderId)).toMatchObject({
        payment_status: "written_off", write_off_reason: "empty", written_off_amount: 0, write_off_note: "everything was cancelled", written_off_by: USER_A,
      });
      expect((await tx.readTransactionsPage(BIZ_A, { page: 1, pageSize: 10, sortDir: "desc" })).total).toBe(0);
      // each cancelled dish was recorded as it was cancelled
      expect((await db.query(`SELECT 1 FROM public.audit_log WHERE action = 'order.line.cancel' AND target_id = $1`, [orderId])).rowCount).toBe(lines.length);
    });

    // Hemanth on #167: say "closed" only when the bill was. writeOffEmptyBill reports how many bills it cleared.
    it("the empty-bill clean-up reports what it cleared, so a write-off never claims a bill it left open", async () => {
      const pool = (await import("@/lib/db")).pool;
      expect(await sessions.writeOffEmptyBill(pool, BIZ_A, null)).toBe(0); // no bill
      const { orderId } = await openTable();
      expect(await sessions.writeOffEmptyBill(pool, BIZ_A, orderId)).toBe(0); // a bill with dishes is not empty
      const lines = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1`, [orderId])).rows;
      for (const line of lines) {
        const r = await orders.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId, userId: USER_A, role: "restaurant-owner", lineId: line.id, reason: "test" });
        if (!r.ok) throw new Error(r.error);
      }
      expect(await sessions.writeOffEmptyBill(pool, BIZ_A, orderId)).toBe(1);
      expect((await bill(orderId)).payment_status).toBe("written_off");
    });

    it("Accept with 'write it off' records the old bill's amount and dishes", async () => {
      const staff = await orders.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate: 5, serviceChargeRate: 10, specialNote: null,
        clientRequestId: "staff-key-0001",
        lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 3 }],
      });
      if (!staff.ok) throw new Error("staff");
      const captain = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Karma" });
      if (!captain.ok) throw new Error(captain.reason);
      await add(captain.token);
      const sent = await first.sendFirstOrder({ cookieToken: captain.token, rows: await rowsOf(captain.token), clientRequestId: "req-key-0002" });
      if (!sent.ok) throw new Error(sent.reason);
      expect((await accept(sent.requestId, { unpaidTab: "write_off" })).ok).toBe(true);
      expect(await bill(staff.order.id)).toMatchObject({
        payment_status: "written_off",
        write_off_reason: "new_party",
        written_off_amount: 138,
        write_off_note: null,
        write_off_dishes: { waiting: 3, preparing: 0, ready: 0, served: 0 },
      });
    });
  });

  describe("the Transactions listing", () => {
    const page = (filter: Parameters<typeof tx.readTransactionsPage>[1] extends infer O ? Partial<O> : never = {}) =>
      tx.readTransactionsPage(BIZ_A, { page: 1, pageSize: 10, sortDir: "desc", ...filter });
    async function evening() {
      const paidCash = await insertBill({ total: 230, status: "completed" });
      const paidMbob = await insertBill({ table: T2, total: 115, status: "completed" });
      const cash = await insertPayment({ orderId: paidCash, amount: 230, at: "2026-12-01T09:00:00Z" });
      const mbob = await insertPayment({ orderId: paidMbob, amount: 115, bank: "mBOB", phone: "17111111", journal: "JRN-1", at: "2026-12-01T10:00:00Z" });
      const walkout = await insertBill({ table: T2, total: 230, status: "written_off", reason: "owner", amount: 230, note: "walked out 100%", by: WAITER, at: "2026-12-01T11:00:00Z" });
      // written by the previous app version after migration 039: no amount, so the bill's total
      const legacy = await insertBill({ total: 50, status: "written_off", reason: "new_party", by: USER_A, at: "2026-12-01T08:00:00Z" });
      // the system's Nu. 0 clean-up is not a transaction (D8)
      await insertBill({ total: 0, status: "written_off", reason: "empty", amount: 0, at: "2026-12-01T12:00:00Z" });
      // another restaurant's
      const theirs = await insertBill({ business: BIZ_B, table: TB, total: 999, status: "written_off", reason: "owner", amount: 999, note: "theirs" });
      await insertPayment({ orderId: await insertBill({ business: BIZ_B, table: TB, total: 777, status: "completed" }), business: BIZ_B, amount: 777 });
      return { cash, mbob, walkout, legacy, theirs };
    }

    it("lists payments and write-offs together, newest first; write-offs are counted apart and never as received", async () => {
      const e = await evening();
      const all = await page();
      expect(all.rows).toEqual([
        { kind: "written_off", id: e.walkout },
        { kind: "payment", id: e.mbob },
        { kind: "payment", id: e.cash },
        { kind: "written_off", id: e.legacy },
      ]);
      expect(all).toMatchObject({ total: 4, allTotal: 4, received: 345, writtenOff: 280 });
      expect((await page({ sortDir: "asc" })).rows[0]).toEqual({ kind: "written_off", id: e.legacy });
    });

    it("filters by type, and a bank shows payments only", async () => {
      const e = await evening();
      expect(await page({ type: "payments" })).toMatchObject({ total: 2, allTotal: 4, received: 345, writtenOff: 0 });
      expect(await page({ type: "written_off" })).toMatchObject({ total: 2, received: 0, writtenOff: 280 });
      const mbob = await page({ bank: "mBOB" });
      expect(mbob.rows).toEqual([{ kind: "payment", id: e.mbob }]);
      expect(await page({ bank: "mBOB", type: "written_off" })).toMatchObject({ total: 0 });
    });

    it("searches journal and phone numbers, a write-off's reason and the table number; % and _ are literal", async () => {
      const e = await evening();
      expect((await page({ search: "jrn-1" })).rows).toEqual([{ kind: "payment", id: e.mbob }]);
      expect((await page({ search: "17111" })).rows).toEqual([{ kind: "payment", id: e.mbob }]);
      expect((await page({ search: "walked" })).rows).toEqual([{ kind: "written_off", id: e.walkout }]);
      expect((await page({ search: "T2" })).rows).toEqual([{ kind: "written_off", id: e.walkout }, { kind: "payment", id: e.mbob }]);
      expect((await page({ search: "100%" })).rows).toEqual([{ kind: "written_off", id: e.walkout }]);
      expect((await page({ search: "%" })).rows).toEqual([{ kind: "written_off", id: e.walkout }]);
      expect((await page({ search: "_" })).total).toBe(0);
      expect((await page({ search: "theirs" })).total).toBe(0);
    });

    it("filters by the Bhutan day and pages", async () => {
      const e = await evening();
      await db.query(`UPDATE public.orders SET written_off_at = '2026-11-28T10:00:00Z' WHERE id = $1`, [e.legacy]);
      expect((await page({ date: "2026-12-01" })).total).toBe(3);
      expect((await page({ date: "2026-11-28" })).rows).toEqual([{ kind: "written_off", id: e.legacy }]);
      const second = await tx.readTransactionsPage(BIZ_A, { page: 2, pageSize: 3, sortDir: "desc" });
      expect(second.rows).toEqual([{ kind: "written_off", id: e.legacy }]);
      expect(second.total).toBe(4);
    });

    it("reads a write-off's details by id, for this restaurant only, with who did it and no guest name", async () => {
      const e = await evening();
      const rows = await tx.readWriteOffsByIds(BIZ_A, [e.walkout, e.legacy, e.theirs]);
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.has(e.theirs)).toBe(false);
      expect(byId.get(e.walkout)).toMatchObject({ table_number: "T2", amount: 230, reason: "owner", note: "walked out 100%", written_off_by: "waiter1" });
      expect(byId.get(e.legacy)).toMatchObject({ table_number: "T1", amount: 50, reason: "new_party", note: null, written_off_by: "Owner" });
      expect(Object.keys(byId.get(e.walkout)!).sort()).toEqual(
        ["amount", "bill_started_at", "dishes", "id", "note", "reason", "table_number", "written_off_at", "written_off_by"].sort(),
      );
      expect(await tx.readPaymentsByIds(BIZ_B, [e.cash])).toEqual([]);
      expect((await tx.readPaymentsByIds(BIZ_A, [e.cash]))[0]).toMatchObject({ id: e.cash, order: { total: 230 } });
    });

    it("another restaurant's rows are never counted", async () => {
      await evening();
      const theirs = await tx.readTransactionsPage(BIZ_B, { page: 1, pageSize: 10, sortDir: "desc" });
      expect(theirs).toMatchObject({ total: 2, received: 777, writtenOff: 999 });
    });
  });
});
