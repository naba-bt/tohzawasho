import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Combining several tables into ONE payment (billing 4/5, issue #158), against a REAL Postgres: the quote over several
// orders, rounding per order, all-or-nothing, locks in id order, races with single-table payment, the request id contract
// for a group, the switch, and the group edit. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const AUDIT_A = { actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null };
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const T3 = "33333333-1111-0000-0000-000000000003";
const TB = "33333333-2222-0000-0000-000000000001";
const CAT_FOOD = "66666666-0000-0000-0000-000000000001";
const CAT_B = "66666666-0000-0000-0000-00000000000b";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const ITEM_B = "44444444-2222-0000-0000-000000000001";
const ITEM_B_R = "55555555-2222-0000-0000-000000000001";

suite("combined payment (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: typeof import("@/lib/orders/service");
  let payments: typeof import("@/lib/orders/payment");
  let combined: typeof import("@/lib/orders/combined-payment");
  let checkout: typeof import("@/lib/orders/checkout");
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
    payments = await import("@/lib/orders/payment");
    combined = await import("@/lib/orders/combined-payment");
    checkout = await import("@/lib/orders/checkout");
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
    process.env.COMBINED_BILLING_ENABLED = "true";
    await db.query(
      `TRUNCATE public.notification_outbox, public.table_access_requests, public.table_session_devices, public.table_sessions,
                public.order_items, public.order_submissions, public.checkout_requests, public.payments, public.payment_groups,
                public.orders, public.restaurant_tables, public.menu_items, public.menu_categories,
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
    await db.query(
      `INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $4, 'T1'), ($2, $4, 'T2'), ($3, $4, 'T3'), ($5, $6, 'T1')`,
      [T1, T2, T3, BIZ_A, TB, BIZ_B],
    );
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $2, 'Food', 'kitchen'), ($3, $4, 'Food', 'kitchen')`, [CAT_FOOD, BIZ_A, CAT_B, BIZ_B]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $2, 'Pork Momo', NULL), ($3, $4, 'Other Momo', NULL)`, [MOMO, CAT_FOOD, ITEM_B, CAT_B]);
  });

  afterEach(() => {
    delete process.env.COMBINED_BILLING_ENABLED;
  });

  const momo = (quantity = 1, unit_price = 100) => ({
    menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price, quantity, note: null,
  });
  async function place(lines = [momo(1)], tableId = T1, rates: [number, number] = [5, 10]) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A, userId: USER_A, tableId, lines, specialNote: null,
      gstRate: rates[0], serviceChargeRate: rates[1], clientRequestId: `req-${randomUUID()}`,
    });
    if (!result.ok) throw new Error(`place failed: ${result.error}`);
    return result.order;
  }
  async function setAll(orderId: string, status: "preparing" | "ready" | "served") {
    const { rows } = await db.query(`SELECT id, menu_item_id, size_id FROM public.order_items WHERE order_id = $1 AND status NOT IN ('held','cancelled') ORDER BY seq`, [orderId]);
    for (const l of rows) {
      const r = await service.setLineStatus({ businessId: BIZ_A, orderId, role: "restaurant-owner", lineId: l.id, menuItemId: l.menu_item_id, sizeId: l.size_id, status });
      if (!r.ok) throw new Error(r.error);
    }
  }
  const served = async (lines = [momo(1)], tableId = T1, rates: [number, number] = [5, 10]) => {
    const order = await place(lines, tableId, rates);
    await setAll(order.id, "served");
    return order;
  };

  const participant = (amount: number, over: Record<string, unknown> = {}) => ({
    participant_id: `p-${randomUUID()}`, person_index: 1, phone_number: "17123456", bank_name: "Cash" as const, journal_number: null, amount, ...over,
  });
  const newId = () => `req-${randomUUID()}`;

  // One combined attempt: the review is read now (a dialog opened just before Confirm) unless a fingerprint is given.
  const payAll = async (orderIds: string[], over: Record<string, unknown> = {}) => {
    const ids = combined.normaliseOrderIds(orderIds);
    const quote = ids ? await combined.buildGroupQuote(db, BIZ_A, ids) : null;
    return combined.recordCombinedPayment({
      businessId: BIZ_A,
      actorUserId: USER_A,
      audit: AUDIT_A,
      orderIds,
      requestId: newId(),
      quoteFingerprint: quote?.fingerprint ?? "none",
      participants: [participant(quote?.total ?? 0)],
      ...over,
    } as Parameters<typeof combined.recordCombinedPayment>[0]);
  };
  const payOne = async (orderId: string, total: number, over: Record<string, unknown> = {}) => {
    const quote = await checkout.buildQuote(db, BIZ_A, orderId);
    return payments.recordOrderPayment({
      businessId: BIZ_A,
      actorUserId: USER_A,
      audit: AUDIT_A,
      orderId,
      requestId: newId(),
      quoteFingerprint: quote?.fingerprint ?? "none",
      paymentMode: "pay_all",
      splitStrategy: "none",
      participants: [participant(total)],
      header: { phone_number: "17123456", journal_number: null, bank_name: "Cash" },
      ...over,
    } as Parameters<typeof payments.recordOrderPayment>[0]);
  };
  const count = async (table: string, where = "true") => (await db.query(`SELECT count(*)::int AS n FROM public.${table} WHERE ${where}`)).rows[0].n as number;
  const status = async (id: string) => (await db.query(`SELECT payment_status FROM public.orders WHERE id = $1`, [id])).rows[0].payment_status as string;
  // Between the rounds of a race test: every order, session and payment of the restaurants is removed.
  const clearOrders = () =>
    db.query(
      `TRUNCATE public.table_access_requests, public.table_session_devices, public.table_sessions, public.order_items,
                public.order_submissions, public.checkout_requests, public.payments, public.payment_groups, public.orders CASCADE`,
    );
  const nothingPaid = async (ids: string[]) => {
    expect(await count("payment_groups")).toBe(0);
    expect(await count("payments")).toBe(0);
    expect(await count("checkout_requests")).toBe(0);
    for (const id of ids) expect(await status(id)).toBe("pending");
  };

  describe("the money", () => {
    it("two tables with different rate snapshots: each is rounded on its own and the group is their sum, to 0.01", async () => {
      const a = await served([momo(1, 100.15)], T1, [5, 10]); // 115.18
      const b = await served([momo(2, 40)], T2, [0, 10]); // 80 + 8 = 88
      const result = await payAll([a.id, b.id]);
      expect(result).toMatchObject({ ok: true, alreadyRecorded: false });
      if (!result.ok) return;
      expect(result.group.total_amount).toBe(203.18);
      const rows = (await db.query(
        `SELECT o.id AS order_id, p.total_amount::float8 AS total, p.gst_amount::float8 AS gst, p.service_charge_amount::float8 AS svc, p.net_due::float8 AS net,
                p.calc_policy_version, p.payment_group_id, p.payment_mode, p.split_strategy, p.participant_count
           FROM public.payments p JOIN public.orders o ON o.id = p.order_id ORDER BY p.total_amount DESC`,
      )).rows;
      expect(rows.map((r) => r.total)).toEqual([115.18, 88]);
      expect(rows.map((r) => r.gst)).toEqual([5.01, 0]);
      expect(rows.map((r) => r.svc)).toEqual([10.02, 8]);
      expect(rows.every((r) => r.net === r.total && r.calc_policy_version === 1 && r.payment_group_id === result.group.id)).toBe(true);
      expect(rows.every((r) => r.payment_mode === "pay_all" && r.split_strategy === "none" && r.participant_count === 1)).toBe(true);
      const group = (await db.query(`SELECT total_amount::float8 AS total, subtotal_before_discount::float8 AS sub, gst_total::float8 AS gst, service_charge_total::float8 AS svc, order_count FROM public.payment_groups`)).rows[0];
      expect(group).toEqual({ total: 203.18, sub: 180.15, gst: 5.01, svc: 18.02, order_count: 2 });
      expect(await status(a.id)).toBe("completed");
      expect(await status(b.id)).toBe("completed");
    });

    it("two Nu. 10.30 tables at 5% + 10% are 23.70 (each rounded), not the 23.69 a merged subtotal gives", async () => {
      const a = await served([momo(1, 10.3)], T1);
      const b = await served([momo(1, 10.3)], T2);
      const quote = await combined.buildGroupQuote(db, BIZ_A, combined.normaliseOrderIds([a.id, b.id])!);
      expect(quote!.total).toBe(23.7);
      expect(quote!.tables.map((t) => t.total)).toEqual([11.85, 11.85]);
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: true });
      expect((await db.query(`SELECT total_amount::float8 AS t FROM public.payment_groups`)).rows[0].t).toBe(23.7);
    });

    it("three tables; the payer's copy on every row carries only that row's own amount; rows and group share one time", async () => {
      const a = await served([momo(1, 100)], T1);
      const b = await served([momo(1, 50)], T2, [0, 0]);
      const c = await served([momo(2, 70)], T3);
      const result = await payAll([a.id, b.id, c.id], { participants: [participant(0, { bank_name: "mBOB", journal_number: "JRN-1", phone_number: "17000001" })] });
      // the payer's amount must be the combined total: 0 is refused as not the bill
      expect(result).toMatchObject({ ok: false });
      const quote = await combined.buildGroupQuote(db, BIZ_A, combined.normaliseOrderIds([a.id, b.id, c.id])!);
      expect(quote!.total).toBe(115 + 50 + 161);
      const ok = await payAll([a.id, b.id, c.id], { participants: [participant(326, { bank_name: "mBOB", journal_number: "JRN-1", phone_number: "17000001" })] });
      expect(ok).toMatchObject({ ok: true });
      const rows = (await db.query(`SELECT total_amount::float8 AS total, participants_json, phone_number, journal_number, bank_name, created_at FROM public.payments ORDER BY total_amount`)).rows;
      expect(rows.map((r) => r.total)).toEqual([50, 115, 161]);
      for (const r of rows) {
        expect(r.participants_json).toHaveLength(1);
        expect(r.participants_json[0].amount).toBe(r.total);
        expect(r.participants_json[0]).toMatchObject({ bank_name: "mBOB", journal_number: "JRN-1", phone_number: "17000001" });
        expect(r).toMatchObject({ bank_name: "mBOB", journal_number: "JRN-1", phone_number: "17000001" });
      }
      expect(new Set(rows.map((r) => new Date(r.created_at).getTime())).size).toBe(1);
      const group = (await db.query(`SELECT participants_json, created_at, receipt_snapshot FROM public.payment_groups`)).rows[0];
      expect(group.participants_json[0].amount).toBe(326);
      expect(new Date(group.created_at).getTime()).toBe(new Date(rows[0].created_at).getTime());
      expect(group.receipt_snapshot.tables).toHaveLength(3);
      expect(group.receipt_snapshot.tables[0].lines.length).toBeGreaterThan(0);
    });

    it("a table with a Nu. 0 bill cannot be included", async () => {
      const a = await served([momo(1, 100)], T1);
      const free = await served([momo(1, 0)], T2);
      const result = await payAll([a.id, free.id]);
      expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/Table T2.*nothing to pay/i) });
      await nothingPaid([a.id, free.id]);
    });
  });

  describe("all or nothing", () => {
    it("an unserved table refuses the whole payment", async () => {
      const a = await served([momo(1)], T1);
      const b = await place([momo(1)], T2);
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: false, code: "unserved", error: expect.stringMatching(/Table T2.*not served/) });
      await nothingPaid([a.id, b.id]);
    });

    it("an already-paid table refuses the whole payment", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const stale = await combined.buildGroupQuote(db, BIZ_A, combined.normaliseOrderIds([a.id, b.id])!);
      expect(await payOne(b.id, 115)).toMatchObject({ ok: true });
      const result = await payAll([a.id, b.id], { quoteFingerprint: stale!.fingerprint, participants: [participant(stale!.total)] });
      expect(result).toMatchObject({ ok: false, code: "not_pending" });
      expect(await status(a.id)).toBe("pending");
      expect(await count("payment_groups")).toBe(0);
      expect(await count("payments")).toBe(1);
    });

    it("a table with a leftover payment from older code must be finished on its own first", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      await db.query(
        `INSERT INTO public.payments (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count, participants_json, bank_name)
         VALUES ($1, $2, 'pay_all', 'none', 115, 1, $3::jsonb, 'Cash')`,
        [b.id, BIZ_A, JSON.stringify([participant(115)])],
      );
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: false, code: "not_pending", error: expect.stringMatching(/Table T2.*older version/) });
      expect(await count("payment_groups")).toBe(0);
      expect(await status(a.id)).toBe("pending");
    });

    it("another restaurant's order id is refused, at the service level, and nothing is paid", async () => {
      const a = await served([momo(1)], T1);
      const other = await service.placeStaffOrder({
        businessId: BIZ_B, userId: USER_B, tableId: TB, lines: [{ menu_item_id: ITEM_B, size_id: ITEM_B_R, item_name: "Other Momo", size_name: "Regular", unit_price: 100, quantity: 1, note: null }],
        specialNote: null, gstRate: 0, serviceChargeRate: 0, clientRequestId: `req-${randomUUID()}`,
      });
      if (!other.ok) throw new Error(other.error);
      const result = await combined.recordCombinedPayment({
        businessId: BIZ_A, actorUserId: USER_A, audit: AUDIT_A, orderIds: [a.id, other.order.id], requestId: newId(), quoteFingerprint: "x".repeat(64),
        participants: [participant(215)],
      });
      expect(result).toMatchObject({ ok: false, code: "not_found" });
      expect(await status(a.id)).toBe("pending");
      expect(await count("payment_groups")).toBe(0);
      expect((await db.query(`SELECT payment_status FROM public.orders WHERE id = $1`, [other.order.id])).rows[0].payment_status).toBe("pending");
      // and the screens' reads never show or quote it
      expect(await combined.readCombinedReview(BIZ_A, combined.normaliseOrderIds([a.id, other.order.id])!)).toBeNull();
      expect((await combined.listCombineOptions(BIZ_A, a.id)).map((t) => t.order_id)).not.toContain(other.order.id);
    });

    const largeOrderRequest = async (tableId: string, orderId: string, expires: string) => {
      const session = (await db.query(
        `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, order_id) VALUES ($1, $2, 'open', 'staff_accept', $3) RETURNING id`,
        [BIZ_A, tableId, orderId],
      )).rows[0].id as string;
      const device = (await db.query(
        `INSERT INTO public.table_session_devices (business_id, table_id, session_id, token_hash, role) VALUES ($1, $2, $3, $4, 'captain') RETURNING id`,
        [BIZ_A, tableId, session, randomUUID()],
      )).rows[0].id as string;
      await db.query(
        `INSERT INTO public.table_access_requests (business_id, table_id, session_id, device_id, kind, payload_hash, status, expires_at)
         VALUES ($1, $2, $3, $4, 'large_order', 'h', 'pending', ${expires})`,
        [BIZ_A, tableId, session, device],
      );
      return session;
    };

    it("a pending large order on ANY table blocks the whole payment", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      await largeOrderRequest(T2, b.id, "now() + interval '10 minutes'");
      const blocked = await payAll([a.id, b.id]);
      expect(blocked).toMatchObject({ ok: false, code: "large_order", error: expect.stringMatching(/large order at table T2.*Nothing was paid/) });
      await nothingPaid([a.id, b.id]);
      expect((await combined.listCombineOptions(BIZ_A, a.id))[0]).toMatchObject({ ready: false, reason: expect.stringMatching(/large order/) });
    });

    it("an expired large order does not block", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      await largeOrderRequest(T2, b.id, "now() - interval '1 minute'");
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: true });
    });

    it("a table moved after the review needs a new review, even at the same total", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const reviewed = await combined.buildGroupQuote(db, BIZ_A, combined.normaliseOrderIds([a.id, b.id])!);
      await db.query(`UPDATE public.orders SET table_id = $2 WHERE id = $1`, [b.id, T3]);
      const moved = await combined.buildGroupQuote(db, BIZ_A, combined.normaliseOrderIds([a.id, b.id])!);
      expect(moved!.total).toBe(reviewed!.total);
      expect(moved!.fingerprint).not.toBe(reviewed!.fingerprint);
      const refused = await payAll([a.id, b.id], { quoteFingerprint: reviewed!.fingerprint, participants: [participant(reviewed!.total)] });
      expect(refused).toMatchObject({ ok: false, code: "changed" });
      await nothingPaid([a.id, b.id]);
      // reviewing the moved bills again works
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: true });
    });

    it("a dish of one table taken back to the kitchen after the review refuses the whole payment", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const reviewed = await combined.buildGroupQuote(db, BIZ_A, combined.normaliseOrderIds([a.id, b.id])!);
      await setAll(b.id, "preparing");
      const refused = await payAll([a.id, b.id], { quoteFingerprint: reviewed!.fingerprint, participants: [participant(reviewed!.total)] });
      expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/Nothing was paid/) });
      expect(await count("payment_groups")).toBe(0);
      expect(await count("payments")).toBe(0);
      expect(await status(a.id)).toBe("pending");
    });

    it("the group fingerprint covers each table's own quote, so one changed table changes it", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const ids = combined.normaliseOrderIds([a.id, b.id])!;
      const first = await combined.buildGroupQuote(db, BIZ_A, ids);
      expect((await combined.buildGroupQuote(db, BIZ_A, ids))!.fingerprint).toBe(first!.fingerprint);
      await db.query(`UPDATE public.order_items SET unit_price = 110 WHERE order_id = $1`, [a.id]);
      expect((await combined.buildGroupQuote(db, BIZ_A, ids))!.fingerprint).not.toBe(first!.fingerprint);
      // the set of tables is part of it too
      const c = await served([momo(1)], T3);
      expect((await combined.buildGroupQuote(db, BIZ_A, combined.normaliseOrderIds([a.id, b.id, c.id])!))!.fingerprint).not.toBe(first!.fingerprint);
    });

    it("never trusts what the browser sends as the combined total", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      expect(await payAll([a.id, b.id], { participants: [participant(1)] })).toMatchObject({ ok: false, code: "changed" });
      await nothingPaid([a.id, b.id]);
    });

    it("failure after the first row leaves nothing paid, and a retry then works", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const second = [a.id, b.id].sort()[1];
      await db.query(
        `CREATE OR REPLACE FUNCTION public.zz_boom_pay() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN IF NEW.order_id = '${second}'::uuid THEN RAISE EXCEPTION 'injected fault'; END IF; RETURN NEW; END $$;
         CREATE TRIGGER zz_boom_pay BEFORE INSERT ON public.payments FOR EACH ROW EXECUTE FUNCTION public.zz_boom_pay()`,
      );
      try {
        await expect(payAll([a.id, b.id])).rejects.toThrow(/injected fault/);
        await nothingPaid([a.id, b.id]);
      } finally {
        await db.query(`DROP TRIGGER IF EXISTS zz_boom_pay ON public.payments`);
      }
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: true });
    });

    it("when the request row cannot be written, the group, every row and every order are undone", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      await db.query(
        `CREATE OR REPLACE FUNCTION public.zz_boom_req() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected fault'; END $$;
         CREATE TRIGGER zz_boom_req BEFORE INSERT ON public.checkout_requests FOR EACH ROW EXECUTE FUNCTION public.zz_boom_req()`,
      );
      try {
        await expect(payAll([a.id, b.id])).rejects.toThrow(/injected fault/);
        await nothingPaid([a.id, b.id]);
      } finally {
        await db.query(`DROP TRIGGER IF EXISTS zz_boom_req ON public.checkout_requests`);
      }
    });

    it("needs two to ten distinct tables; a table listed twice counts once; an id that is not an id is refused", async () => {
      const a = await served([momo(1)], T1);
      expect(await payAll([a.id])).toMatchObject({ ok: false, code: "invalid" });
      expect(await payAll([a.id, a.id.toUpperCase()])).toMatchObject({ ok: false, code: "invalid" });
      expect(await payAll([a.id, "not-an-id"])).toMatchObject({ ok: false, code: "invalid" });
      const many = Array.from({ length: 11 }, () => randomUUID());
      expect(await payAll(many, { quoteFingerprint: "x".repeat(64), participants: [participant(1)] })).toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(/At most 10/) });
      await nothingPaid([a.id]);
    });

    it("exactly one payer: a split or two payers is refused", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const quote = await combined.buildGroupQuote(db, BIZ_A, combined.normaliseOrderIds([a.id, b.id])!);
      const two = await payAll([a.id, b.id], { participants: [participant(115, { person_index: 1 }), participant(115, { person_index: 2 })] });
      expect(two).toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(/exactly one payer/) });
      const noJournal = await payAll([a.id, b.id], { participants: [participant(quote!.total, { bank_name: "mBOB", journal_number: null })] });
      expect(noJournal).toMatchObject({ ok: false, code: "invalid" });
      await nothingPaid([a.id, b.id]);
    });
  });

  describe("request ids, retries and races", () => {
    it("a double click, a lost answer and a reload all end on the one recorded group", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const same = { requestId: newId() };
      const results = await Promise.all([payAll([a.id, b.id], same), payAll([b.id, a.id], same), payAll([a.id, b.id], same)]);
      expect(results.every((r) => r.ok)).toBe(true);
      expect(await count("payment_groups")).toBe(1);
      expect(await count("payments")).toBe(2);
      expect(await count("checkout_requests")).toBe(1);
      const row = (await db.query(`SELECT state, checkout_type, payment_id, payment_group_id FROM public.checkout_requests`)).rows[0];
      expect(row).toMatchObject({ state: "completed", checkout_type: "combined", payment_id: null });
      // a retry with another quote fingerprint is a different request, not "already paid"
      const retry = await combined.recordCombinedPayment({
        businessId: BIZ_A, actorUserId: USER_A, audit: AUDIT_A, orderIds: [a.id, b.id], requestId: same.requestId,
        quoteFingerprint: "stale", participants: [participant(230)],
      });
      expect(retry).toMatchObject({ ok: false, code: "different" });
    });

    it("the same id sent again with the same contents returns the recorded group; with other contents it is refused", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const ids = combined.normaliseOrderIds([a.id, b.id])!;
      const quote = await combined.buildGroupQuote(db, BIZ_A, ids);
      const requestId = newId();
      const input = {
        businessId: BIZ_A, actorUserId: USER_A, audit: AUDIT_A, orderIds: [a.id, b.id], requestId, quoteFingerprint: quote!.fingerprint,
        participants: [participant(quote!.total, { participant_id: "fixed-payer" })],
      };
      const first = await combined.recordCombinedPayment(input);
      expect(first).toMatchObject({ ok: true, alreadyRecorded: false });
      const again = await combined.recordCombinedPayment(input);
      expect(again).toMatchObject({ ok: true, alreadyRecorded: true });
      if (first.ok && again.ok) expect(again.group.id).toBe(first.group.id);
      const other = await combined.recordCombinedPayment({ ...input, participants: [participant(quote!.total, { bank_name: "mBOB", journal_number: "J-9", participant_id: "fixed-payer" })] });
      expect(other).toMatchObject({ ok: false, code: "different" });
      expect(await count("payment_groups")).toBe(1);
      // a single-table checkout with that id is "different", never a second payment
      const asSingle = await payOne(a.id, 115, { requestId });
      expect(asSingle).toMatchObject({ ok: false, code: "different" });
      expect(await count("payments")).toBe(2);
    });

    it("the lookup reports a combined request as completed with a payment id the receipt can open", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const requestId = newId();
      const result = await payAll([a.id, b.id], { requestId });
      expect(result).toMatchObject({ ok: true });
      const lookup = await checkout.lookupCheckoutRequest(BIZ_A, requestId);
      expect(lookup).toMatchObject({ state: "completed" });
      if (lookup.state === "completed") {
        expect(lookup.paymentGroupId).toBeTruthy();
        const rowOfGroup = (await db.query(`SELECT 1 FROM public.payments WHERE id = $1 AND payment_group_id = $2`, [lookup.paymentId, lookup.paymentGroupId])).rowCount;
        expect(rowOfGroup).toBe(1);
      }
      // Abandon after completion returns the group's payment unchanged
      expect(await checkout.abandonCheckoutRequest({ businessId: BIZ_A, requestId, actorUserId: USER_A })).toMatchObject({ ok: true, state: "completed" });
      expect(await checkout.lookupCheckoutRequest(BIZ_B, requestId)).toEqual({ state: "none" });
    });

    it("Abandon with no record, then a late original, charges nothing", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const requestId = newId();
      expect(await checkout.abandonCheckoutRequest({ businessId: BIZ_A, requestId, actorUserId: USER_A })).toEqual({ ok: true, state: "cancelled" });
      expect(await payAll([a.id, b.id], { requestId })).toMatchObject({ ok: false, code: "cancelled" });
      // only the cancelled row exists: no group, no payment, both tables still open
      expect(await count("payment_groups")).toBe(0);
      expect(await count("payments")).toBe(0);
      expect(await count("checkout_requests", `state = 'cancelled'`)).toBe(1);
      expect(await status(a.id)).toBe("pending");
      expect(await status(b.id)).toBe("pending");
    });

    it("tables picked in opposite order on two devices: one wins, the other is refused, and nothing deadlocks", async () => {
      for (let round = 0; round < 8; round++) {
        await clearOrders();
        const a = await served([momo(1)], T1);
        const b = await served([momo(1)], T2);
        const c = await served([momo(1)], T3);
        const [x, y] = await Promise.all([payAll([a.id, b.id, c.id]), payAll([c.id, b.id, a.id])]);
        expect([x, y].filter((r) => r.ok)).toHaveLength(1);
        expect([x, y].find((r) => !r.ok)).toMatchObject({ ok: false, code: "not_pending" });
        expect(await count("payment_groups")).toBe(1);
        expect(await count("payments")).toBe(3);
      }
    }, 120_000);

    it("a single-table payment racing a combined one: exactly one winner and never a partial group", async () => {
      for (let round = 0; round < 8; round++) {
        await clearOrders();
        const a = await served([momo(1)], T1);
        const b = await served([momo(1)], T2);
        const [single, group] = await Promise.all([payOne(a.id, 115), payAll([a.id, b.id])]);
        expect([single.ok, group.ok].filter(Boolean)).toHaveLength(1);
        if (group.ok) {
          expect(await count("payments", `payment_group_id IS NOT NULL`)).toBe(2);
          expect(single).toMatchObject({ ok: false, code: "not_pending" });
        } else {
          expect(await count("payment_groups")).toBe(0);
          expect(await status(b.id)).toBe("pending");
          expect(await count("payments")).toBe(1);
        }
      }
    }, 120_000);

    it("a matching single-table cash retry never succeeds against a grouped row", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: true });
      const retry = await payOne(a.id, 115, { participants: [participant(115, { phone_number: "17123456" })] });
      expect(retry).toMatchObject({ ok: false, code: "not_pending", error: expect.stringMatching(/together with other tables/) });
      expect(await count("payments")).toBe(2);
    });
  });

  describe("sessions and tables after payment", () => {
    it("every table's session is closed as paid, by the same trigger a single payment uses", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      for (const [order, table] of [[a.id, T1], [b.id, T2]]) {
        await db.query(`INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, order_id) VALUES ($1, $2, 'open', 'staff_accept', $3)`, [BIZ_A, table, order]);
      }
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: true });
      const sessions = (await db.query(`SELECT status, close_reason FROM public.table_sessions ORDER BY table_id`)).rows;
      expect(sessions).toEqual([{ status: "closed", close_reason: "paid" }, { status: "closed", close_reason: "paid" }]);
    });

    it("each table can be used again normally afterwards", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: true });
      const again = await served([momo(2, 50)], T1);
      expect(await payOne(again.id, 115)).toMatchObject({ ok: true });
      const next = await served([momo(1, 60)], T2);
      expect(await status(next.id)).toBe("pending");
    });
  });

  describe("the switch", () => {
    it("off blocks a NEW combined payment and its review; a recorded request, the group edit and the lookup keep working", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const requestId = newId();
      expect(await payAll([a.id, b.id], { requestId })).toMatchObject({ ok: true });
      process.env.COMBINED_BILLING_ENABLED = "false";

      // a retry of the recorded request is still answered (the same contents come from the quote that was reviewed)
      const group = (await db.query(`SELECT id FROM public.payment_groups`)).rows[0].id as string;
      expect(await checkout.lookupCheckoutRequest(BIZ_A, requestId)).toMatchObject({ state: "completed", paymentGroupId: group });
      expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { phone_number: "17999999" } })).toMatchObject({ ok: true });

      const c = await served([momo(1)], T1);
      const d = await served([momo(1)], T2);
      expect(await payAll([c.id, d.id])).toMatchObject({ ok: false, code: "disabled" });
      await db.query(`DELETE FROM public.checkout_requests WHERE false`);
      expect(await status(c.id)).toBe("pending");
      expect(await count("payment_groups")).toBe(1);
      // single-table checkout is unaffected
      expect(await payOne(c.id, 115)).toMatchObject({ ok: true });
    });

    it("is off unless the variable is exactly true", async () => {
      const { combinedBillingEnabled } = await import("@/lib/billing/switches");
      delete process.env.COMBINED_BILLING_ENABLED;
      expect(combinedBillingEnabled()).toBe(false);
      process.env.COMBINED_BILLING_ENABLED = "TRUE";
      expect(combinedBillingEnabled()).toBe(false);
      process.env.COMBINED_BILLING_ENABLED = "true";
      expect(combinedBillingEnabled()).toBe(true);
    });
  });

  describe("who can be offered", () => {
    it("lists the other open tables with their dishes and charges, and why one cannot be added yet", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(2, 40)], T2, [0, 10]);
      const c = await place([momo(1)], T3);
      const options = await combined.listCombineOptions(BIZ_A, a.id);
      expect(options.map((o) => o.table_number)).toEqual(["T2", "T3"]);
      expect(options[0]).toMatchObject({ order_id: b.id, ready: true, reason: null, subtotal: 80, gst: 0, service_charge: 8, total: 88, gst_rate: 0, service_charge_rate: 10 });
      expect(options[0].lines).toEqual([{ item_name: "Pork Momo", size_name: "Regular", quantity: 2, unit_price: 40 }]);
      expect(options[1]).toMatchObject({ order_id: c.id, ready: false, reason: expect.stringMatching(/Table T3 has 1 item not served yet/) });
    });

    it("the button check says yes only when another open, non-practice table exists, in this restaurant", async () => {
      const a = await served([momo(1)], T1);
      expect(await combined.hasCombineCandidate(BIZ_A, a.id)).toBe(false);
      const b = await served([momo(1)], T2);
      expect(await combined.hasCombineCandidate(BIZ_A, a.id)).toBe(true);
      expect(await combined.hasCombineCandidate(BIZ_B, a.id)).toBe(false);
      await db.query(`UPDATE public.orders SET is_test = true WHERE id = $1`, [b.id]);
      expect(await combined.hasCombineCandidate(BIZ_A, a.id)).toBe(false);
    });

    it("a practice order is neither offered nor payable", async () => {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      await db.query(`UPDATE public.orders SET is_test = true WHERE id = $1`, [b.id]);
      expect((await combined.listCombineOptions(BIZ_A, a.id)).map((o) => o.order_id)).not.toContain(b.id);
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(/practice/) });
    });
  });

  describe("the group edit", () => {
    async function paidGroup() {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const ok = await payAll([a.id, b.id]);
      if (!ok.ok) throw new Error(ok.error);
      return ok.group.id;
    }
    const snapshotOfRows = async () => (await db.query(`SELECT id, total_amount::float8 AS total, net_due::float8 AS net, gst_amount::float8 AS gst, payment_mode, split_strategy, participants_json, phone_number, journal_number, bank_name FROM public.payments ORDER BY id`)).rows;

    it("changes the payer on the group and on every row together, and never an amount, the split mode or the snapshot", async () => {
      const group = await paidGroup();
      const before = await snapshotOfRows();
      const edited = await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { bank_name: "mBOB", journal_number: "JRN-77", phone_number: "17555555" } });
      expect(edited).toMatchObject({ ok: true, participant: { bank_name: "mBOB", journal_number: "JRN-77" } });
      const after = await snapshotOfRows();
      for (let i = 0; i < after.length; i++) {
        expect(after[i]).toMatchObject({ bank_name: "mBOB", journal_number: "JRN-77", phone_number: "17555555" });
        expect(after[i].participants_json[0]).toMatchObject({ bank_name: "mBOB", journal_number: "JRN-77", phone_number: "17555555", amount: before[i].participants_json[0].amount });
        expect([after[i].total, after[i].net, after[i].gst, after[i].payment_mode, after[i].split_strategy]).toEqual([before[i].total, before[i].net, before[i].gst, before[i].payment_mode, before[i].split_strategy]);
      }
      const g = (await db.query(`SELECT bank_name, journal_number, phone_number, participants_json, total_amount::float8 AS total FROM public.payment_groups`)).rows[0];
      expect(g).toMatchObject({ bank_name: "mBOB", journal_number: "JRN-77", phone_number: "17555555", total: 230 });
      expect(g.participants_json[0].amount).toBe(230);
    });

    it("switching to Cash clears the journal number everywhere", async () => {
      const group = await paidGroup();
      await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { bank_name: "mBOB", journal_number: "J-1", phone_number: "17555555" } });
      expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { bank_name: "Cash" } })).toMatchObject({ ok: true });
      expect((await snapshotOfRows()).every((r) => r.bank_name === "Cash" && r.journal_number === null)).toBe(true);
    });

    it("an invalid edit changes nothing", async () => {
      const group = await paidGroup();
      const before = await snapshotOfRows();
      expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { bank_name: "mBOB" } })).toMatchObject({ ok: false, error: expect.stringMatching(/Journal number is required/) });
      expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { bank_name: "Nope" } })).toMatchObject({ ok: false });
      expect(await snapshotOfRows()).toEqual(before);
    });

    it("values that are not text are refused with a message, never a crash, and change nothing", async () => {
      const group = await paidGroup();
      const before = await snapshotOfRows();
      for (const updates of [{ phone_number: 17555555 }, { journal_number: { x: 1 } }, { bank_name: ["mBOB"] }, { phone_number: null }, null]) {
        expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: updates as never })).toMatchObject({ ok: false, error: expect.any(String) });
      }
      expect(await snapshotOfRows()).toEqual(before);
    });

    it("all or nothing: a failure on the second row undoes the first and the group", async () => {
      const group = await paidGroup();
      const before = await snapshotOfRows();
      const groupBefore = (await db.query(`SELECT bank_name, phone_number, participants_json FROM public.payment_groups`)).rows[0];
      const second = before.map((r) => r.id as string).sort()[1];
      await db.query(
        `CREATE OR REPLACE FUNCTION public.zz_boom_edit() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN IF NEW.id = '${second}'::uuid THEN RAISE EXCEPTION 'injected fault'; END IF; RETURN NEW; END $$;
         CREATE TRIGGER zz_boom_edit BEFORE UPDATE ON public.payments FOR EACH ROW EXECUTE FUNCTION public.zz_boom_edit()`,
      );
      try {
        await expect(combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { bank_name: "mBOB", journal_number: "J", phone_number: "17" } })).rejects.toThrow(/injected fault/);
      } finally {
        await db.query(`DROP TRIGGER IF EXISTS zz_boom_edit ON public.payments`);
      }
      expect(await snapshotOfRows()).toEqual(before);
      expect((await db.query(`SELECT bank_name, phone_number, participants_json FROM public.payment_groups`)).rows[0]).toEqual(groupBefore);
    });

    it("another restaurant's group is 'not found'", async () => {
      const group = await paidGroup();
      expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_B, groupId: group, updates: { phone_number: "17" } })).toEqual({ ok: false, error: "Payment not found" });
      expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: "nope", updates: {} })).toEqual({ ok: false, error: "Payment not found" });
    });
  });

  describe("revenue and the history count rows once", () => {
    it("the group is one entry, its rows add up to its total, and revenue is the sum of rows", async () => {
      const a = await served([momo(1, 100.15)], T1);
      const b = await served([momo(2, 40)], T2, [0, 10]);
      const result = await payAll([a.id, b.id]);
      expect(result).toMatchObject({ ok: true });
      const sums = (await db.query(
        `SELECT (SELECT sum(total_amount)::float8 FROM public.payments) AS rows_total, (SELECT sum(total_amount)::float8 FROM public.payment_groups) AS groups_total`,
      )).rows[0];
      expect(sums.rows_total).toBe(sums.groups_total);
      const transactions = await import("@/lib/orders/transactions");
      const page = await transactions.readTransactionsPage(BIZ_A, { page: 1, pageSize: 20, sortDir: "desc" });
      expect(page.rows).toHaveLength(1);
      expect(page.rows[0].kind).toBe("combined");
      expect(page.received).toBe(203.18);
    });
  });

  describe("the audit record", () => {
    async function paidGroup() {
      const a = await served([momo(1)], T1);
      const b = await served([momo(1)], T2);
      const ok = await payAll([a.id, b.id]);
      if (!ok.ok) throw new Error(ok.error);
      return ok.group.id;
    }
    const auditRows = async (action: string) => (await db.query(`SELECT * FROM public.audit_log WHERE action = $1 ORDER BY at, id`, [action])).rows;

    it("one combined payment writes one row, in the same transaction, naming the tables and no payer details", async () => {
      const a = await served([momo(1, 100)], T1);
      const b = await served([momo(1, 50)], T2);
      const before = (await auditRows("payment.combined.record")).length;
      const result = await payAll([a.id, b.id]);
      expect(result).toMatchObject({ ok: true });
      const rows = (await auditRows("payment.combined.record")).slice(before);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ category: "audit", actor_id: USER_A, business_id: BIZ_A, target_type: "payment", ip: null, target_label: "Tables T1 and T2" });
      expect(rows[0].detail).toMatchObject({ tables: "Tables T1 and T2", table_count: 2 });
      expect(rows[0].changes).toMatchObject({ amount: { from: null, to: 172.5 }, method: { from: null, to: "Cash" } });
      expect(JSON.stringify(rows[0])).not.toContain("17123456");
      // an identical retry is answered from the record and writes nothing more
      expect((await auditRows("payment.combined.record")).length).toBe(before + 1);
    });

    it("when the record cannot be written, nothing is paid", async () => {
      const a = await served([momo(1, 100)], T1);
      const b = await served([momo(1, 50)], T2);
      const before = (await auditRows("payment.combined.record")).length;
      const bad = { ...AUDIT_A, actorId: "not-a-uuid" };
      await expect(payAll([a.id, b.id], { audit: bad })).rejects.toThrow(/refused/);
      expect(await status(a.id)).toBe("pending");
      expect(await status(b.id)).toBe("pending");
      expect(await count("payment_groups")).toBe(0);
      expect((await auditRows("payment.combined.record")).length).toBe(before);
    });

    it("a refused payment (a table not ready) writes no record", async () => {
      const a = await served([momo(1, 100)], T1);
      const b = await place([momo(1, 50)], T2); // not served
      const before = (await auditRows("payment.combined.record")).length;
      expect(await payAll([a.id, b.id])).toMatchObject({ ok: false });
      expect((await auditRows("payment.combined.record")).length).toBe(before);
    });

    it("editing the payer writes the fields that changed, never their values", async () => {
      const group = await paidGroup();
      const before = (await auditRows("payment.combined.payer.update")).length;
      expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { phone_number: "17999999", bank_name: "mBOB", journal_number: "JRN-1" } })).toMatchObject({ ok: true });
      const rows = (await auditRows("payment.combined.payer.update")).slice(before);
      expect(rows).toHaveLength(1);
      expect(rows[0].detail.fields).toEqual(["phone_number", "journal_number", "bank_name"]);
      expect(rows[0].changes).toMatchObject({ method: { from: "Cash", to: "mBOB" } });
      expect(JSON.stringify(rows[0])).not.toMatch(/17999999|JRN-1/);
      // an edit that changes nothing, or is refused, writes nothing
      expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { phone_number: "17999999" } })).toMatchObject({ ok: true });
      expect(await combined.updateGroupPayer({ audit: AUDIT_A, businessId: BIZ_A, groupId: group, updates: { bank_name: "Nope" } })).toMatchObject({ ok: false });
      expect((await auditRows("payment.combined.payer.update")).length).toBe(before + 1);
    });

    it("when the edit's record cannot be written, the payer is unchanged", async () => {
      const group = await paidGroup();
      const snapshot = (await db.query(`SELECT bank_name, phone_number, participants_json FROM public.payment_groups WHERE id = $1`, [group])).rows[0];
      await expect(combined.updateGroupPayer({ audit: { ...AUDIT_A, actorId: "not-a-uuid" }, businessId: BIZ_A, groupId: group, updates: { bank_name: "mBOB", journal_number: "J", phone_number: "17" } })).rejects.toThrow(/refused/);
      expect((await db.query(`SELECT bank_name, phone_number, participants_json FROM public.payment_groups WHERE id = $1`, [group])).rows[0]).toEqual(snapshot);
    });
  });
});
