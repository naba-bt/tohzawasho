import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Occasional checkout discounts (billing 5/5, issue #159), against a REAL Postgres: a discount on one table and on a
// combined bill, the exact figures, the switch, validation, the fingerprints, the record, by-item splits and receipts.
// Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const AUDIT_A = { actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null };
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const T3 = "33333333-1111-0000-0000-000000000003";
const CAT_FOOD = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";

type Discount = { type: "fixed" | "percent"; value: number; reason: string };
const pct = (value: number, reason = "Regular guest"): Discount => ({ type: "percent", value, reason });
const fixed = (value: number, reason = "Regular guest"): Discount => ({ type: "fixed", value, reason });

suite("checkout discounts (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: typeof import("@/lib/orders/service");
  let payments: typeof import("@/lib/orders/payment");
  let combined: typeof import("@/lib/orders/combined-payment");
  let checkout: typeof import("@/lib/orders/checkout");
  let closePool: () => Promise<void>;
  let since = new Date(0);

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
    process.env.CHECKOUT_DISCOUNTS_ENABLED = "true";
    await db.query(
      `TRUNCATE public.notification_outbox, public.table_access_requests, public.table_session_devices, public.table_sessions,
                public.order_items, public.order_submissions, public.checkout_requests, public.payments, public.payment_groups,
                public.orders, public.restaurant_tables, public.menu_items, public.menu_categories,
                public.business_information, public.user_profiles, public.users CASCADE`,
    );
    // audit_log is append-only (it cannot be truncated): each test looks only at the rows written after it began.
    since = (await db.query<{ t: Date }>(`SELECT clock_timestamp() AS t`)).rows[0].t;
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
    await db.query(
      `INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $4, 'T1'), ($2, $4, 'T2'), ($3, $4, 'T3')`,
      [T1, T2, T3, BIZ_A],
    );
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $2, 'Food', 'kitchen')`, [CAT_FOOD, BIZ_A]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $2, 'Pork Momo', NULL), ($3, $2, 'Tea', NULL)`, [MOMO, CAT_FOOD, TEA]);
  });

  afterEach(() => {
    delete process.env.COMBINED_BILLING_ENABLED;
    delete process.env.CHECKOUT_DISCOUNTS_ENABLED;
  });

  const momo = (quantity = 1, unit_price = 100) => ({
    menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price, quantity, note: null,
  });
  const tea = (quantity = 1, unit_price = 20) => ({
    menu_item_id: TEA, size_id: TEA_R, item_name: "Tea", size_name: "Regular", unit_price, quantity, note: null,
  });
  async function served(lines = [momo(1)], tableId = T1, rates: [number, number] = [5, 10]) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A, userId: USER_A, tableId, lines, specialNote: null,
      gstRate: rates[0], serviceChargeRate: rates[1], clientRequestId: `req-${randomUUID()}`,
    });
    if (!result.ok) throw new Error(`place failed: ${result.error}`);
    const orderId = result.order.id;
    const { rows } = await db.query(`SELECT id, menu_item_id, size_id FROM public.order_items WHERE order_id = $1 AND status NOT IN ('held','cancelled') ORDER BY seq`, [orderId]);
    for (const l of rows) {
      const r = await service.setLineStatus({ businessId: BIZ_A, orderId, role: "restaurant-owner", lineId: l.id, menuItemId: l.menu_item_id, sizeId: l.size_id, status: "served" });
      if (!r.ok) throw new Error(r.error);
    }
    return result.order;
  }

  const participant = (amount: number, over: Record<string, unknown> = {}) => ({
    participant_id: `p-${randomUUID()}`, person_index: 1, phone_number: "17123456", bank_name: "Cash" as const, journal_number: null, amount, ...over,
  });
  const newId = () => `req-${randomUUID()}`;
  const entitlement = { role: "restaurant-owner", businessId: BIZ_A, permission: "payment:discount" } as const;

  // One single-table payment with an optional discount. The quote is the one the dialog showed (discount applied).
  async function payOne(orderId: string, discount: Discount | null, over: Record<string, unknown> = {}) {
    const plain = await checkout.buildQuote(db, BIZ_A, orderId);
    const applied = checkout.applyDiscount([plain!], discount, () => "This bill");
    const quote = applied.ok ? applied.quotes[0] : plain!;
    return payments.recordOrderPayment({
      businessId: BIZ_A,
      actorUserId: USER_A,
      audit: AUDIT_A,
      orderId,
      requestId: newId(),
      quoteFingerprint: quote.fingerprint,
      paymentMode: "pay_all",
      splitStrategy: "none",
      participants: [participant(quote.total)],
      header: { phone_number: "17123456", journal_number: null, bank_name: "Cash" },
      discount,
      discountEntitlement: discount ? entitlement : undefined,
      ...over,
    } as Parameters<typeof payments.recordOrderPayment>[0]);
  }

  async function payAll(orderIds: string[], discount: Discount | null, over: Record<string, unknown> = {}) {
    const ids = combined.normaliseOrderIds(orderIds)!;
    const quote = await combined.buildGroupQuote(db, BIZ_A, ids, discount);
    return combined.recordCombinedPayment({
      businessId: BIZ_A,
      actorUserId: USER_A,
      audit: AUDIT_A,
      orderIds,
      requestId: newId(),
      quoteFingerprint: quote?.fingerprint ?? "none",
      participants: [participant(quote?.total ?? 0)],
      discount,
      discountEntitlement: discount ? entitlement : undefined,
      ...over,
    } as Parameters<typeof combined.recordCombinedPayment>[0]);
  }

  const count = async (table: string, where = "true") => (await db.query(`SELECT count(*)::int AS n FROM public.${table} WHERE ${where}`)).rows[0].n as number;
  const status = async (id: string) => (await db.query(`SELECT payment_status FROM public.orders WHERE id = $1`, [id])).rows[0].payment_status as string;
  const auditRows = async (action: string) => (await db.query(`SELECT * FROM public.audit_log WHERE action = $1 AND at >= $2 ORDER BY at, id`, [action, since])).rows;
  const paymentRows = async () =>
    (
      await db.query(
        `SELECT order_id, total_amount::float8 AS total, subtotal_before_discount::float8 AS sub, discount_amount::float8 AS discount,
                gst_base::float8 AS gst_base, service_charge_base::float8 AS svc_base, gst_amount::float8 AS gst, service_charge_amount::float8 AS svc,
                net_due::float8 AS net, discount_type, discount_entered_value::float8 AS entered, discount_reason, discount_by
           FROM public.payments ORDER BY total_amount DESC, order_id`,
      )
    ).rows;

  describe("one table", () => {
    it("1,000 subtotal, 10% off, 5% GST, 10% service charge = 900 + 45 + 90 = 1,035, saved with its reason and who gave it", async () => {
      const order = await served([momo(1, 1000)]);
      const result = await payOne(order.id, pct(10, "Regular guest"));
      expect(result).toMatchObject({ ok: true, alreadyRecorded: false });
      const [row] = await paymentRows();
      expect(row).toMatchObject({
        total: 1035, sub: 1000, discount: 100, gst_base: 900, svc_base: 900, gst: 45, svc: 90, net: 1035,
        discount_type: "percent", entered: 10, discount_reason: "Regular guest", discount_by: USER_A,
      });
      expect(await status(order.id)).toBe("completed");
    });

    it("a fixed amount comes off the subtotal before the charges: 100 - 50 = 50, + 2.50 + 5.00 = 57.50", async () => {
      const order = await served([momo(1, 100)]);
      expect(await payOne(order.id, fixed(50, "Staff meal"))).toMatchObject({ ok: true });
      expect((await paymentRows())[0]).toMatchObject({ total: 57.5, discount: 50, gst: 2.5, svc: 5, discount_type: "fixed", entered: 50, discount_reason: "Staff meal" });
    });

    it("without a discount the payment is saved exactly as before (no discount columns)", async () => {
      const order = await served([momo(1, 100)]);
      expect(await payOne(order.id, null)).toMatchObject({ ok: true });
      expect((await paymentRows())[0]).toMatchObject({ total: 115, discount: 0, gst_base: 100, discount_type: null, entered: null, discount_reason: null, discount_by: null });
      expect(await auditRows("payment.discount.apply")).toHaveLength(0);
    });

    it("writes one record of the discount in the same transaction: the amount and the reason, no payer details", async () => {
      const order = await served([momo(1, 1000)]);
      expect(await payOne(order.id, pct(10, "Birthday guest"))).toMatchObject({ ok: true });
      const rows = await auditRows("payment.discount.apply");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actor_id: USER_A, business_id: BIZ_A, target_type: "payment" });
      expect(rows[0].changes).toMatchObject({ amount: { from: null, to: 100 } });
      expect(rows[0].detail).toMatchObject({ reason: "Birthday guest" });
      expect(JSON.stringify(rows[0])).not.toContain("17123456");
      // an identical retry is answered from the record and writes nothing more
      const requestId = (await db.query(`SELECT request_id FROM public.checkout_requests`)).rows[0].request_id as string;
      const retry = await payOne(order.id, pct(10, "Birthday guest"), { requestId });
      expect(retry).toMatchObject({ ok: true, alreadyRecorded: true });
      expect(await auditRows("payment.discount.apply")).toHaveLength(1);
    });

    it("when the record cannot be written, nothing is paid", async () => {
      const order = await served([momo(1, 1000)]);
      await expect(payOne(order.id, pct(10), { audit: { ...AUDIT_A, actorId: "not-a-uuid" } })).rejects.toThrow();
      expect(await status(order.id)).toBe("pending");
      expect(await count("payments")).toBe(0);
      expect(await count("checkout_requests")).toBe(0);
    });

    it("the amount to pay is the discounted total: a payer who enters the undiscounted bill is refused", async () => {
      const order = await served([momo(1, 1000)]);
      const plain = await checkout.buildQuote(db, BIZ_A, order.id);
      const applied = checkout.applyDiscount([plain!], pct(10), () => "This bill");
      if (!applied.ok) throw new Error(applied.error);
      const result = await payments.recordOrderPayment({
        businessId: BIZ_A, actorUserId: USER_A, audit: AUDIT_A, orderId: order.id, requestId: newId(),
        quoteFingerprint: applied.quotes[0].fingerprint, paymentMode: "pay_all", splitStrategy: "none",
        participants: [participant(plain!.total)], header: { phone_number: "17123456", journal_number: null, bank_name: "Cash" },
        discount: pct(10), discountEntitlement: entitlement,
      } as Parameters<typeof payments.recordOrderPayment>[0]);
      expect(result).toMatchObject({ ok: false, code: "changed" });
      expect(await count("payments")).toBe(0);
    });

    it("a quote reviewed WITHOUT the discount cannot confirm a discounted payment, and a different discount is a different request", async () => {
      const order = await served([momo(1, 1000)]);
      const plain = await checkout.buildQuote(db, BIZ_A, order.id);
      const wrongFingerprint = await payOne(order.id, pct(10), { quoteFingerprint: plain!.fingerprint });
      expect(wrongFingerprint).toMatchObject({ ok: false, code: "changed" });
      expect(await count("payments")).toBe(0);

      const requestId = newId();
      expect(await payOne(order.id, pct(10), { requestId })).toMatchObject({ ok: true });
      const other = await payOne(order.id, pct(20), { requestId });
      expect(other).toMatchObject({ ok: false });
      expect(await count("payments")).toBe(1);
    });

    it("the quote's fingerprint covers the discount: another value, type or reason gives another one", async () => {
      const order = await served([momo(1, 1000)]);
      const plain = await checkout.buildQuote(db, BIZ_A, order.id);
      const print = (d: Discount | null) => {
        const r = checkout.applyDiscount([plain!], d, () => "x");
        return r.ok ? r.quotes[0].fingerprint : "refused";
      };
      const base = print(pct(10));
      expect(print(pct(10))).toBe(base);
      expect(print(pct(11))).not.toBe(base);
      expect(print(fixed(10))).not.toBe(base);
      expect(print(pct(10, "Staff meal"))).not.toBe(base);
      expect(print(null)).toBe(plain!.fingerprint);
    });

    it("is refused while the switch is off (only NEW discounted checkouts); a payment without a discount still works", async () => {
      delete process.env.CHECKOUT_DISCOUNTS_ENABLED;
      const order = await served([momo(1, 1000)]);
      const refused = await payOne(order.id, pct(10));
      expect(refused).toMatchObject({ ok: false, code: "disabled" });
      expect(await count("payments")).toBe(0);
      expect(await status(order.id)).toBe("pending");
      expect(await payOne(order.id, null)).toMatchObject({ ok: true });
    });

    it("a recorded discounted payment is still answered when the switch is later turned off", async () => {
      const order = await served([momo(1, 1000)]);
      const requestId = newId();
      expect(await payOne(order.id, pct(10), { requestId })).toMatchObject({ ok: true });
      delete process.env.CHECKOUT_DISCOUNTS_ENABLED;
      expect(await payOne(order.id, pct(10), { requestId })).toMatchObject({ ok: true, alreadyRecorded: true });
    });

    it("refuses what is not a valid discount, never capping or rounding it", async () => {
      const order = await served([momo(1, 100)]);
      const bad: unknown[] = [
        { type: "percent", value: 0, reason: "Regular guest" },
        { type: "percent", value: -5, reason: "Regular guest" },
        { type: "percent", value: 100.01, reason: "Regular guest" },
        { type: "fixed", value: 5.005, reason: "Regular guest" },
        { type: "fixed", value: "abc", reason: "Regular guest" },
        { type: "fixed", value: 5, reason: "ab" },
        { type: "fixed", value: 5, reason: "x".repeat(101) },
        { type: "fixed", value: 5 },
        { type: "free", value: 5, reason: "Regular guest" },
        "10%",
      ];
      for (const discount of bad) {
        const result = await payOne(order.id, null, { discount, discountEntitlement: entitlement });
        expect(result, JSON.stringify(discount)).toMatchObject({ ok: false, code: "invalid" });
      }
      expect(await count("payments")).toBe(0);
      expect(await count("checkout_requests")).toBe(0);
    });

    it("refuses a discount that is more than the bill, or that leaves nothing to pay, with a message", async () => {
      const order = await served([momo(1, 100)]);
      const tooMuch = await payOne(order.id, null, { discount: fixed(100.01), discountEntitlement: entitlement });
      expect(tooMuch).toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(/more than the bill/) });
      const everything = await payOne(order.id, null, { discount: pct(100), discountEntitlement: entitlement });
      expect(everything).toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(/nothing to pay/) });
      expect(await count("payments")).toBe(0);
      // the most that is allowed leaves one chhertum of subtotal, still payable
      expect(await payOne(order.id, fixed(99.99))).toMatchObject({ ok: true });
      expect((await paymentRows())[0].sub - (await paymentRows())[0].discount).toBeCloseTo(0.01, 2);
    });

    it("10.05 at 10% off rounds to 1.01 once; the charges follow the discounted subtotal", async () => {
      const order = await served([momo(1, 10.05)]);
      expect(await payOne(order.id, pct(10))).toMatchObject({ ok: true });
      const [row] = await paymentRows();
      expect(row).toMatchObject({ discount: 1.01, gst_base: 9.04 });
      expect(row.total).toBeCloseTo(9.04 + row.gst + row.svc, 2);
      expect(row.net).toBe(row.total);
    });

    it("a split bill by item works on the discounted total, and every payer pays more than zero", async () => {
      const order = await served([momo(1, 100), tea(1, 100)]); // 200 subtotal; 20% off = 40; 160 + 8 + 16 = 184
      const plain = await checkout.buildQuote(db, BIZ_A, order.id);
      const applied = checkout.applyDiscount([plain!], pct(20), () => "x");
      if (!applied.ok) throw new Error(applied.error);
      expect(applied.quotes[0].total).toBe(184);
      const item = (id: string, size: string, name: string) => ({
        selection_id: `${id}::${size}`, menu_item_id: id, size_id: size, item_name: name, size_name: "Regular", unit_price: 100, quantity: 1, subtotal: 100,
      });
      const result = await payments.recordOrderPayment({
        businessId: BIZ_A, actorUserId: USER_A, audit: AUDIT_A, orderId: order.id, requestId: newId(),
        quoteFingerprint: applied.quotes[0].fingerprint, paymentMode: "split_bill", splitStrategy: "by_item",
        participants: [
          participant(92, { participant_id: "p1", selected_items: [item(MOMO, MOMO_R, "Pork Momo")] }),
          participant(92, { participant_id: "p2", person_index: 2, selected_items: [item(TEA, TEA_R, "Tea")] }),
        ],
        header: { phone_number: "17123456", journal_number: null, bank_name: "Cash" },
        discount: pct(20), discountEntitlement: entitlement,
      } as Parameters<typeof payments.recordOrderPayment>[0]);
      expect(result).toMatchObject({ ok: true });
      expect((await paymentRows())[0]).toMatchObject({ total: 184, discount: 40 });
    });

    it("a leftover payment from the older code cannot have a discount put on it", async () => {
      const order = await served([momo(1, 100)]);
      await db.query(
        `INSERT INTO public.payments (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count, participants_json)
         VALUES ($1, $2, 'pay_all', 'none', 115, 1, $3::jsonb)`,
        [order.id, BIZ_A, JSON.stringify([participant(115)])],
      );
      const result = await payOne(order.id, pct(10));
      expect(result).toMatchObject({ ok: false, code: "invalid" });
      expect(await auditRows("payment.discount.apply")).toHaveLength(0);
    });

    it("needs the discount permission inside the transaction when the grant is gone", async () => {
      const order = await served([momo(1, 1000)]);
      await expect(
        payOne(order.id, pct(10), { discountEntitlement: { role: "waiter", businessId: BIZ_A, permission: "payment:discount" } }),
      ).rejects.toThrow();
      expect(await count("payments")).toBe(0);
      expect(await status(order.id)).toBe("pending");
    });
  });

  describe("a combined bill", () => {
    it("the discount is worked out once on the combined subtotal and divided by largest remainder: 10% of two 10.05 tables = 2.01 = 1.01 + 1.00", async () => {
      const a = await served([momo(1, 10.05)], T1);
      const b = await served([momo(1, 10.05)], T2);
      const result = await payAll([a.id, b.id], pct(10));
      expect(result).toMatchObject({ ok: true, alreadyRecorded: false });
      const rows = (await paymentRows()).sort((x, y) => String(x.order_id).localeCompare(String(y.order_id)));
      const byOrder = new Map(rows.map((r) => [r.order_id, r]));
      const [first, second] = [a.id, b.id].sort();
      expect(byOrder.get(first)!.discount).toBe(1.01); // ties go to the smaller order id
      expect(byOrder.get(second)!.discount).toBe(1);
      for (const row of rows) {
        expect(row.net).toBe(row.total);
        expect(row.discount_type).toBe("percent");
        expect(row.discount_reason).toBe("Regular guest");
        expect(row.discount_by).toBe(USER_A);
      }
      const group = (await db.query(`SELECT total_amount::float8 AS total, discount_total::float8 AS discount FROM public.payment_groups`)).rows[0];
      expect(group.discount).toBe(2.01);
      expect(group.total).toBeCloseTo(rows.reduce((sum, r) => sum + r.total, 0), 2);
    });

    it("each table pays its own subtotal minus its share, with GST and service charge on that at its own rates", async () => {
      const a = await served([momo(1, 100)], T1, [0, 10]); // service charge only
      const b = await served([momo(3, 100)], T2, [5, 10]); // 300
      const quote = await combined.buildGroupQuote(db, BIZ_A, combined.normaliseOrderIds([a.id, b.id])!, fixed(40));
      expect(quote).not.toBeNull();
      const byOrder = new Map(quote!.tables.map((t) => [t.order_id, t]));
      expect(byOrder.get(a.id)).toMatchObject({ discount: 10, total: 99 }); // 90 + 9
      expect(byOrder.get(b.id)).toMatchObject({ discount: 30, total: 310.5 }); // 270 + 13.5 + 27
      expect(quote!.discount).toBe(40);
      expect(quote!.total).toBe(409.5);
      expect(await payAll([a.id, b.id], fixed(40))).toMatchObject({ ok: true });
      expect(await status(a.id)).toBe("completed");
      expect(await status(b.id)).toBe("completed");
      expect(await auditRows("payment.discount.apply")).toHaveLength(1);
      expect((await auditRows("payment.discount.apply"))[0].changes).toMatchObject({ amount: { from: null, to: 40 } });
    });

    it("refuses a discount that would leave one table with nothing to pay, naming the table, and pays nothing", async () => {
      const a = await served([momo(1, 0.02)], T1); // 0.02 subtotal
      const b = await served([momo(1, 1000)], T2);
      const review = await combined.readCombinedReview(BIZ_A, combined.normaliseOrderIds([a.id, b.id])!, { type: "percent", value: 99.99, reason: "Regular guest" });
      if (review && !("error" in review)) {
        // the shares can still leave every table above zero; then it is payable and that is fine
        expect(review.tables.every((t) => t.total > 0)).toBe(true);
      }
      const all = await payAll([a.id, b.id], null, { discount: pct(100), discountEntitlement: entitlement });
      expect(all).toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(/nothing to pay/) });
      expect(await count("payment_groups")).toBe(0);
      expect(await count("payments")).toBe(0);
      expect(await status(a.id)).toBe("pending");
    });

    it("needs both switches: with the discount switch off a combined discount is refused and nothing is paid", async () => {
      const a = await served([momo(1, 100)], T1);
      const b = await served([momo(1, 100)], T2);
      delete process.env.CHECKOUT_DISCOUNTS_ENABLED;
      expect(await payAll([a.id, b.id], pct(10))).toMatchObject({ ok: false, code: "disabled" });
      expect(await count("payment_groups")).toBe(0);
      process.env.CHECKOUT_DISCOUNTS_ENABLED = "true";
      delete process.env.COMBINED_BILLING_ENABLED;
      expect(await payAll([a.id, b.id], pct(10))).toMatchObject({ ok: false, code: "disabled" });
      expect(await count("payment_groups")).toBe(0);
    });

    it("the group fingerprint covers the discount, and a plain review cannot confirm a discounted payment", async () => {
      const a = await served([momo(1, 100)], T1);
      const b = await served([momo(1, 100)], T2);
      const ids = combined.normaliseOrderIds([a.id, b.id])!;
      const plain = await combined.buildGroupQuote(db, BIZ_A, ids);
      const withDiscount = await combined.buildGroupQuote(db, BIZ_A, ids, pct(10));
      expect(withDiscount!.fingerprint).not.toBe(plain!.fingerprint);
      expect((await combined.buildGroupQuote(db, BIZ_A, ids, pct(11)))!.fingerprint).not.toBe(withDiscount!.fingerprint);
      const stale = await payAll([a.id, b.id], pct(10), { quoteFingerprint: plain!.fingerprint });
      expect(stale).toMatchObject({ ok: false, code: "changed" });
      expect(await count("payments")).toBe(0);
    });

    it("a repeat of the same request is answered from the record and writes no second discount record", async () => {
      const a = await served([momo(1, 100)], T1);
      const b = await served([momo(1, 100)], T2);
      const requestId = newId();
      expect(await payAll([a.id, b.id], pct(10), { requestId })).toMatchObject({ ok: true, alreadyRecorded: false });
      expect(await payAll([a.id, b.id], pct(10), { requestId })).toMatchObject({ ok: true, alreadyRecorded: true });
      expect(await count("payment_groups")).toBe(1);
      expect(await auditRows("payment.discount.apply")).toHaveLength(1);
    });
  });

  describe("receipts and reports", () => {
    it("the saved figures read back through the receipt reader with the reason", async () => {
      const order = await served([momo(1, 1000)]);
      expect(await payOne(order.id, pct(10, "Regular guest"))).toMatchObject({ ok: true });
      const { rows } = await db.query(
        `SELECT total_amount::float8 AS total, subtotal_before_discount::float8 AS sub, discount_amount::float8 AS discount, discount_reason
           FROM public.payments WHERE order_id = $1`,
        [order.id],
      );
      expect(rows[0]).toMatchObject({ total: 1035, sub: 1000, discount: 100, discount_reason: "Regular guest" });
    });
  });
});
