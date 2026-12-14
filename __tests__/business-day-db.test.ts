import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";

// The business day (docs/plans/business-day-close.md, PR 1) against a REAL Postgres: the close and its frozen figures, the
// rules (nothing to close, only the latest day reopens), the guard on closed days, the history a reopen leaves, and the
// lock that keeps a payment in flight on the right side of a close. The whole file runs in a session time zone that is NOT
// UTC (plan 4.4), so a stamp that only works in UTC fails here. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const CAT_FOOD = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";

const owner = { businessId: BIZ_A, actorId: USER_A, actorLabel: "tashi" };

suite("the business day (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let day: typeof import("@/lib/day/service");
  let service: typeof import("@/lib/orders/service");
  let payments: typeof import("@/lib/orders/payment");
  let checkout: typeof import("@/lib/orders/checkout");
  let pool: pg.Pool;

  beforeAll(async () => {
    process.env.PGOPTIONS = "-c timezone=Pacific/Auckland";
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
    day = await import("@/lib/day/service");
    service = await import("@/lib/orders/service");
    payments = await import("@/lib/orders/payment");
    checkout = await import("@/lib/orders/checkout");
    pool = (await import("@/lib/db")).pool;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  }, 30_000);

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.table_sessions, public.order_items, public.order_submissions, public.payments, public.orders,
                public.restaurant_tables, public.menu_items, public.menu_categories,
                public.business_information, public.user_profiles, public.users CASCADE`,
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
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $4, 'B1')`, [T1, T2, BIZ_A, BIZ_B]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $2, 'Food', 'kitchen')`, [CAT_FOOD, BIZ_A]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $2, 'Pork Momo', NULL)`, [MOMO, CAT_FOOD]);
    // Day tracking begins well in the past, so the payments below (stamped explicitly) are inside the open day.
    await db.query(`UPDATE public.business_settings SET day_tracking_from = '2026-12-01T00:00:00Z'`);
  });

  /** A completed order with its one payment row, stamped at `at` (an ISO instant), or now by the database's own clock. Not through the checkout: figures only. */
  async function paid(amount: number, over: { at?: string; bank?: string | null; people?: Array<{ bank_name: string; amount: number }>; business?: string } = {}) {
    const business = over.business ?? BIZ_A;
    const orderId = randomUUID();
    await db.query(
      `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, total, payment_status, gst_rate, service_charge_rate)
       VALUES ($1, $2, $3, '[]'::jsonb, $4, $4, 'completed', 0, 0)`,
      [orderId, business, business === BIZ_A ? T1 : T2, amount],
    );
    const people = over.people ?? [{ bank_name: over.bank ?? "Cash", amount }];
    await db.query(
      `INSERT INTO public.payments (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count, participants_json, phone_number, bank_name, created_at)
       VALUES ($1, $2, 'pay_all', 'none', $3, $4, $5::jsonb, '17111111', $6, coalesce($7::timestamptz, clock_timestamp()))`,
      [orderId, business, amount, people.length, JSON.stringify(people), over.bank === undefined && over.people ? null : (over.bank ?? "Cash"), over.at ?? null],
    );
    return orderId;
  }

  const close = (over: Record<string, unknown> = {}) => day.closeDay({ ...owner, ...over });
  const ok = <T extends { ok: boolean }>(r: T) => {
    expect(r.ok).toBe(true);
    return r as Extract<T, { ok: true }>;
  };

  describe("the session", () => {
    it("runs in a time zone that is not UTC, so every test below is a real check of the stamps", async () => {
      const { rows } = await pool.query(`SHOW timezone`);
      expect(rows[0].TimeZone).toBe("Pacific/Auckland");
    });
  });

  describe("closing a day", () => {
    it("writes one row with the figures the card shows, and cash + bank = revenue", async () => {
      await paid(300, { at: "2026-12-06T10:00:00Z", bank: "Cash" });
      await paid(450, { at: "2026-12-06T11:00:00Z", bank: "mBOB" });
      const open = await day.readOpenDay(pool, BIZ_A);
      const closed = ok(await close());
      expect(closed.day).toMatchObject({ revenue: 750, cash: 300, bank: 450, orders: 2, closedBy: USER_A, closedByLabel: "tashi" });
      expect({ revenue: open!.revenue, cash: open!.cash, bank: open!.bank, orders: open!.orders }).toEqual({ revenue: 750, cash: 300, bank: 450, orders: 2 });
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM public.business_days WHERE business_id = $1`, [BIZ_A]);
      expect(rows[0].n).toBe(1);
    });

    it("keeps cash + bank = revenue on a mixed split bill with awkward cents (thirds across three people)", async () => {
      await paid(100, {
        at: "2026-12-06T10:00:00Z",
        bank: null,
        people: [
          { bank_name: "Cash", amount: 33.33 },
          { bank_name: "mBOB", amount: 33.33 },
          { bank_name: "tPay", amount: 33.34 },
        ],
      });
      await paid(0.1, { at: "2026-12-06T10:05:00Z", bank: "Cash" });
      await paid(0.2, { at: "2026-12-06T10:06:00Z", bank: "mBOB" });
      const closed = ok(await close());
      expect(closed.day.revenue).toBe(100.3);
      expect(Math.round((closed.day.cash + closed.day.bank) * 100)).toBe(Math.round(closed.day.revenue * 100));
      expect(closed.day.cash).toBe(33.43);
      expect(closed.day.bank).toBe(66.87);
    });

    it("labels the day with the Bhutan date of its first payment, not of the clock when it was closed", async () => {
      // 18:30 UTC on 6 Dec is 00:30 on 7 Dec in Thimphu (UTC+6).
      await paid(100, { at: "2026-12-06T18:30:00Z" });
      await paid(100, { at: "2026-12-06T21:00:00Z" });
      expect(ok(await close()).day.label).toBe("2026-12-07");
    });

    it("counts only this restaurant's payments", async () => {
      await db.query(`UPDATE public.business_settings SET day_tracking_from = '2026-12-01T00:00:00Z'`);
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      await paid(999, { at: "2026-12-06T10:00:00Z", business: BIZ_B });
      expect(ok(await close()).day.revenue).toBe(100);
    });

    it("closes a day with no sales, labelled with the date it closed on", async () => {
      const closed = ok(await close()).day;
      expect(closed).toMatchObject({ orders: 0, revenue: 0, cash: 0, bank: 0 });
      const { rows } = await db.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Thimphu')::date, 'YYYY-MM-DD') AS today`);
      expect(closed.label).toBe(rows[0].today);
    });

    it("refuses a second close straight after the first, with or without sales", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      ok(await close());
      expect(await close()).toMatchObject({ ok: false, code: "too_soon" });
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM public.business_days`);
      expect(rows[0].n).toBe(1);
    });

    it("refuses an empty day that opened a minute ago, but closes it with a sale", async () => {
      await db.query(`UPDATE public.business_settings SET day_tracking_from = now() - interval '1 minute'`);
      expect(await close()).toMatchObject({ ok: false, code: "too_soon" });
      await paid(100);
      expect(ok(await close()).day.orders).toBe(1);
    });

    it("lets only one of two simultaneous closes through", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      const results = await Promise.all([close(), close()]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toEqual([expect.objectContaining({ code: "too_soon" })]);
    });

    it("works out the difference when cash was counted, and refuses a negative count", async () => {
      await paid(300, { at: "2026-12-06T10:00:00Z", bank: "Cash" });
      expect(await close({ countedCash: -1 })).toMatchObject({ ok: false, code: "invalid" });
      const closed = ok(await close({ countedCash: 290, note: "short by a tip jar" }));
      expect(closed.difference).toBe(-10);
      expect(closed.day).toMatchObject({ countedCash: 290, note: "short by a tip jar" });
    });

    it("refuses a restaurant with no settings row", async () => {
      await db.query(`DELETE FROM public.business_settings WHERE business_id = $1`, [BIZ_A]);
      expect(await close()).toMatchObject({ ok: false, code: "no_settings" });
    });

    it("rolls the close back when the record of it cannot be written (a day that is not recorded is not closed)", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      await expect(close({ record: async () => { throw new Error("audit down"); } })).rejects.toThrow("audit down");
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM public.business_days`);
      expect(rows[0].n).toBe(0);
      ok(await close());
    });
  });

  describe("the open day", () => {
    it("starts where the last close ended: a payment after it is in the next day only", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      const first = ok(await close()).day;
      await paid(250, {});
      const open = await day.readOpenDay(pool, BIZ_A);
      expect(open).toMatchObject({ revenue: 250, orders: 1, openedAt: first.closedAt });
    });

    it("before any close, starts at day_tracking_from, and a payment before that is not in it", async () => {
      await db.query(`UPDATE public.business_settings SET day_tracking_from = '2026-12-06T00:00:00Z'`);
      await paid(500, { at: "2026-12-05T10:00:00Z" });
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      expect((await day.readOpenDay(pool, BIZ_A))!.revenue).toBe(100);
    });
  });

  describe("reopening", () => {
    it("takes back the latest day, merges it into the open day and leaves the history row", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      const first = ok(await close()).day;
      await paid(200, {});
      const second = ok(await close()).day;
      const reopened = ok(await day.reopenLatestDay({ businessId: BIZ_A, actorId: USER_B, actorLabel: "dorji", dayId: second.id }));
      expect(reopened.day.id).toBe(second.id);

      // The two days are one open day again; the earlier day's frozen row is untouched.
      const open = await day.readOpenDay(pool, BIZ_A);
      expect(open).toMatchObject({ revenue: 200, openedAt: first.closedAt });
      const days = await day.listDays(pool, BIZ_A);
      expect(days).toHaveLength(1);
      expect(days[0]).toEqual(first);

      const reopens = await day.listReopens(pool, BIZ_A);
      expect(reopens).toEqual([
        expect.objectContaining({ label: second.label, revenue: 200, closedBy: USER_A, closedByLabel: "tashi", reopenedBy: USER_B, reopenedByLabel: "dorji" }),
      ]);
    });

    it("refuses a day that is not the latest, and says there is nothing to reopen when no day is closed", async () => {
      expect(await day.reopenLatestDay({ ...owner })).toMatchObject({ ok: false, code: "none" });
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      const first = ok(await close()).day;
      await paid(200, {});
      ok(await close());
      expect(await day.reopenLatestDay({ ...owner, dayId: first.id })).toMatchObject({ ok: false, code: "not_latest" });
      expect(await day.listDays(pool, BIZ_A)).toHaveLength(2);
      expect(await day.listReopens(pool, BIZ_A)).toHaveLength(0);
    });

    it("keeps the earlier reopen when the day is closed again, and the name when the account is gone", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      ok(await close());
      ok(await day.reopenLatestDay({ ...owner, actorId: USER_B, actorLabel: "dorji" }));
      await db.query(`DELETE FROM public.users WHERE id = $1`, [USER_B]).catch(() => undefined);
      ok(await close({ actorLabel: "pema" }));
      const reopens = await day.listReopens(pool, BIZ_A);
      expect(reopens).toHaveLength(1);
      expect(reopens[0]).toMatchObject({ reopenedByLabel: "dorji", closedByLabel: "tashi" });
      expect((await day.listDays(pool, BIZ_A))[0].closedByLabel).toBe("pema");
    });

    it("rolls the reopen back when its record cannot be written", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      ok(await close());
      await expect(day.reopenLatestDay({ ...owner, record: async () => { throw new Error("audit down"); } })).rejects.toThrow("audit down");
      expect(await day.listDays(pool, BIZ_A)).toHaveLength(1);
      expect(await day.listReopens(pool, BIZ_A)).toHaveLength(0);
    });
  });

  describe("a closed day is guarded", () => {
    it("cannot be updated or deleted by hand, and its history cannot either", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      ok(await close());
      await expect(db.query(`UPDATE public.business_days SET revenue = 1, cash = 1, bank = 0`)).rejects.toThrow(/changed only by reopening/);
      await expect(db.query(`DELETE FROM public.business_days`)).rejects.toThrow(/changed only by reopening/);
      ok(await day.reopenLatestDay({ ...owner }));
      await expect(db.query(`UPDATE public.business_day_reopens SET revenue = 1`)).rejects.toThrow(/append-only/);
      await expect(db.query(`DELETE FROM public.business_day_reopens`)).rejects.toThrow(/append-only/);
    });

    it("does not let the reopen flag outlive the reopen", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      ok(await close());
      ok(await day.reopenLatestDay({ ...owner }));
      await paid(100, {});
      ok(await close());
      await expect(db.query(`DELETE FROM public.business_days`)).rejects.toThrow(/changed only by reopening/);
    });

    it("keeps its figures when a payment inside it is corrected later", async () => {
      const orderId = await paid(300, { at: "2026-12-06T10:00:00Z", bank: "Cash" });
      const closed = ok(await close()).day;
      await db.query(`UPDATE public.payments SET bank_name = 'mBOB', participants_json = '[{"bank_name":"mBOB","amount":300}]'::jsonb WHERE order_id = $1`, [orderId]);
      const [stored] = await day.listDays(pool, BIZ_A);
      expect(stored).toMatchObject({ cash: closed.cash, bank: closed.bank, revenue: closed.revenue });
      expect(stored.cash).toBe(300);
    });

    it("lists only this restaurant's days and reopens", async () => {
      await paid(100, { at: "2026-12-06T10:00:00Z" });
      ok(await close());
      expect(await day.listDays(pool, BIZ_B)).toEqual([]);
      expect(await day.listReopens(pool, BIZ_B)).toEqual([]);
    });
  });

  describe("the migration", () => {
    it("can run again without moving a start that is in use", async () => {
      await db.query(`UPDATE public.business_settings SET day_tracking_from = '2026-12-03T00:00:00Z'`);
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "064_business_days.sql"), "utf8"));
      const { rows } = await db.query(`SELECT day_tracking_from FROM public.business_settings WHERE business_id = $1`, [BIZ_A]);
      expect(new Date(rows[0].day_tracking_from).toISOString()).toBe("2026-12-03T00:00:00.000Z");
    });
  });

  describe("a payment in flight and a close at the same moment", () => {
    const audit: AuditContext = { actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null };
    const momo = () => ({ menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 1, note: null });
    const ready = async () => {
      const placed = await service.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, lines: [momo()], specialNote: null,
        gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
      });
      if (!placed.ok) throw new Error(placed.error);
      const { rows } = await db.query(`SELECT id, menu_item_id, size_id FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [placed.order.id]);
      for (const l of rows) {
        const r = await service.setLineStatus({ businessId: BIZ_A, orderId: placed.order.id, role: "restaurant-owner", lineId: l.id, menuItemId: l.menu_item_id, sizeId: l.size_id, status: "served" });
        if (!r.ok) throw new Error(r.error);
      }
      return placed.order;
    };
    const pay = async (order: { id: string; total: number }) => {
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      return payments.recordOrderPayment({
        businessId: BIZ_A, actorUserId: USER_A, orderId: order.id, requestId: `req-${randomUUID()}`,
        quoteFingerprint: quote?.fingerprint ?? "none", paymentMode: "pay_all", splitStrategy: "none",
        participants: [{ participant_id: `p-${randomUUID()}`, person_index: 1, phone_number: "17123456", bank_name: "Cash", journal_number: null, amount: Number(order.total) }],
        header: { phone_number: "17123456", journal_number: null, bank_name: "Cash" },
        audit,
      } as Parameters<typeof payments.recordOrderPayment>[0]);
    };
    const settled = (p: Promise<unknown>) => {
      let done = false;
      void p.finally(() => { done = true; });
      return () => done;
    };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    it("a payment that finishes before the close is in the closed day's figures", async () => {
      // A payment holding the shared lock (as recordOrderPayment does after its order lock), not yet committed.
      const inFlight = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await inFlight.connect();
      try {
        await inFlight.query("BEGIN");
        await day.lockOpenDayShared(inFlight, BIZ_A);
        const orderId = randomUUID();
        await inFlight.query(
          `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, total, payment_status, gst_rate, service_charge_rate)
           VALUES ($1, $2, $3, '[]'::jsonb, 400, 400, 'completed', 0, 0)`,
          [orderId, BIZ_A, T1],
        );
        await inFlight.query(
          `INSERT INTO public.payments (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count, participants_json, bank_name, created_at)
           VALUES ($1, $2, 'pay_all', 'none', 400, 1, '[{"bank_name":"Cash","amount":400}]'::jsonb, 'Cash', clock_timestamp())`,
          [orderId, BIZ_A],
        );
        const closing = close();
        const done = settled(closing);
        await wait(300);
        expect(done()).toBe(false); // the close waits for the payment
        await inFlight.query("COMMIT");
        const closed = ok(await closing).day;
        expect(closed.revenue).toBe(400);
        const { rows } = await db.query(`SELECT created_at FROM public.payments WHERE order_id = $1`, [orderId]);
        expect(new Date(rows[0].created_at).getTime()).toBeLessThan(new Date(closed.closedAt).getTime());
      } finally {
        await inFlight.end();
      }
    });

    it("a payment that started before the close but finishes after it is stamped after it and lands in the next day", async () => {
      const order = await ready();
      // A close in progress: it holds the settings row exclusively and has read the clock, not yet committed. (The real close
      // is one short call, so the test plays its steps by hand to hold it open; the payment below is the real payment path.)
      const closing = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await closing.connect();
      try {
        await closing.query("BEGIN");
        await closing.query(`SELECT 1 FROM public.business_settings WHERE business_id = $1 FOR UPDATE`, [BIZ_A]);
        const { rows: clock } = await closing.query(`SELECT clock_timestamp() AS t`);
        const closedAt = new Date(clock[0].t).toISOString();

        const paying = pay(order);
        const done = settled(paying);
        await wait(300);
        expect(done()).toBe(false); // the payment waits for the close
        await closing.query(
          `INSERT INTO public.business_days (business_id, opened_at, closed_at, closed_by, closed_by_label, label, revenue, cash, bank, gst, service, orders)
           VALUES ($1, '2026-12-01T00:00:00Z', $2, $3, 'tashi', '2026-12-06', 10, 10, 0, 0, 0, 1)`,
          [BIZ_A, closedAt, USER_A],
        );
        await closing.query("COMMIT");
        const result = await paying;
        expect(result.ok).toBe(true);

        const { rows } = await db.query(`SELECT created_at FROM public.payments WHERE order_id = $1`, [order.id]);
        expect(new Date(rows[0].created_at).getTime()).toBeGreaterThan(new Date(closedAt).getTime());
        const open = await day.readOpenDay(pool, BIZ_A);
        expect(open!.orders).toBe(1);
        expect(open!.revenue).toBeGreaterThan(0);
      } finally {
        await closing.end();
      }
    });

    it("a combined or single payment never waits on another restaurant's close", async () => {
      const order = await ready();
      const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await other.connect();
      try {
        await other.query("BEGIN");
        await other.query(`SELECT 1 FROM public.business_settings WHERE business_id = $1 FOR UPDATE`, [BIZ_B]);
        const result = await pay(order);
        expect(result.ok).toBe(true);
        await other.query("ROLLBACK");
      } finally {
        await other.end();
      }
    });
  });

  describe("the unpaid tables (the close's warning)", () => {
    it("lists tables with an unpaid bill, counts bills, and ignores paid bills and other restaurants", async () => {
      await db.query(
        `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, total, payment_status, gst_rate, service_charge_rate)
         VALUES ($1, $2, $3, '[]'::jsonb, 10, 10, 'pending', 0, 0), ($4, $2, $3, '[]'::jsonb, 20, 20, 'pending', 0, 0),
                ($5, $2, $3, '[]'::jsonb, 30, 30, 'completed', 0, 0), ($6, $7, $8, '[]'::jsonb, 40, 40, 'pending', 0, 0)`,
        [randomUUID(), BIZ_A, T1, randomUUID(), randomUUID(), randomUUID(), BIZ_B, T2],
      );
      expect(await day.listUnpaidTables(pool, BIZ_A)).toEqual([{ table: "T1", bills: 2 }]);
      expect(await day.listUnpaidTables(pool, BIZ_B)).toEqual([{ table: "B1", bills: 1 }]);
    });

    it("is empty when every bill is paid", async () => {
      await paid(100);
      expect(await day.listUnpaidTables(pool, BIZ_A)).toEqual([]);
    });
  });

  describe("the analytics window (by business day)", () => {
    it("is null with the switch off, and groups a night under the day it began with it on", async () => {
      const win = await import("@/lib/day/window");
      await paid(100, { at: "2026-12-05T11:00:00Z" }); // 5 PM Bhutan, 5 Dec
      await paid(50, { at: "2026-12-05T19:30:00Z" }); // 1:30 AM Bhutan, 6 Dec: still the night of the 5th
      const closed = await day.closeDay({ ...owner });
      expect(closed.ok).toBe(true);
      await paid(70);

      delete process.env.DAY_CLOSE_ENABLED;
      expect(await win.resolveDayWindow(BIZ_A, { period: "weekly" })).toBeNull();

      process.env.DAY_CLOSE_ENABLED = "true";
      try {
        const w = await win.resolveDayWindow(BIZ_A, { start_date: "2026-12-05", end_date: "2026-12-06" });
        expect(w).not.toBeNull();
        expect(w!.labelOf(new Date("2026-12-05T19:30:00Z"))).toBe("2026-12-05");
        expect(w!.includes(new Date("2026-12-05T19:30:00Z"))).toBe(true);
        const today = await win.resolveDayWindow(BIZ_A, { period: "daily" });
        expect(today!.openDayOnly).toBe(true);
        expect(today!.includes(new Date("2026-12-05T19:30:00Z"))).toBe(false);
      } finally {
        delete process.env.DAY_CLOSE_ENABLED;
      }
    });
  });
});
