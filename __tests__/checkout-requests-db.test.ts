import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Single-table checkout with a server quote and a saved request id (billing 3/5, issue #157), against a REAL Postgres:
// the rounding rule in the database and on the payment, the snapshot saved with every new payment, retries by request
// id, Abandon, the large-order block, the quote's fingerprint, and the cutover of stored totals. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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

suite("checkout requests (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: typeof import("@/lib/orders/service");
  let payments: typeof import("@/lib/orders/payment");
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
    await db.query(
      `TRUNCATE public.notification_outbox, public.table_access_requests, public.table_session_devices, public.table_sessions,
                public.order_items, public.order_submissions, public.checkout_requests, public.payments, public.orders,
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
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ_A]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $2, 'Food', 'kitchen')`, [CAT_FOOD, BIZ_A]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $2, 'Pork Momo', NULL)`, [MOMO, CAT_FOOD]);
  });

  const momo = (quantity = 1, unit_price = 100) => ({
    menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price, quantity, note: null,
  });
  async function place(lines = [momo(1)], tableId = T1) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A, userId: USER_A, tableId, lines, specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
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
  const served = async (lines = [momo(1)], tableId = T1) => {
    const order = await place(lines, tableId);
    await setAll(order.id, "served");
    return order;
  };

  const participant = (amount: number, over: Record<string, unknown> = {}) => ({
    participant_id: `p-${randomUUID()}`, person_index: 1, phone_number: "17123456", bank_name: "Cash" as const, journal_number: null, amount, ...over,
  });
  const newId = () => `req-${randomUUID()}`;
  // One attempt: the quote is read now (a dialog opened just before Confirm) unless a fingerprint is given.
  const pay = async (orderId: string, total: number, over: Record<string, unknown> = {}) => {
    const quote = await checkout.buildQuote(db, BIZ_A, orderId);
    return payments.recordOrderPayment({
      audit: { actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null },
      businessId: BIZ_A,
      actorUserId: USER_A,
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
  const orderRow = async (id: string) => (await db.query(`SELECT payment_status, total::float8 AS total FROM public.orders WHERE id = $1`, [id])).rows[0];

  describe("rounding: GST and service charge each rounded half-up to 2 decimals, then added", () => {
    it("Nu. 100.15 at 5% and 10% is stored, shown in the quote and charged as 115.18", async () => {
      const order = await served([momo(1, 100.15)]);
      expect(Number(order.total)).toBe(115.18);
      expect((await orderRow(order.id)).total).toBe(115.18);
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      expect(quote).toMatchObject({ subtotal: 100.15, gst: 5.01, service_charge: 10.02, total: 115.18 });
      const paid = await pay(order.id, 115.18);
      expect(paid).toMatchObject({ ok: true });
      expect((await db.query(`SELECT total_amount::float8 AS t FROM public.payments`)).rows[0].t).toBe(115.18);
    });

    it("saves the snapshot with every new payment, and the database accepts it as consistent", async () => {
      const order = await served([momo(1, 100.15)]);
      expect(await pay(order.id, 115.18)).toMatchObject({ ok: true });
      const row = (await db.query(
        `SELECT calc_policy_version, subtotal_before_discount::float8 AS sub, discount_amount::float8 AS disc, gst_base::float8 AS gb,
                service_charge_base::float8 AS sb, gst_amount::float8 AS gst, service_charge_amount::float8 AS svc, net_due::float8 AS net,
                total_amount::float8 AS total, discount_type, payment_group_id FROM public.payments`,
      )).rows[0];
      expect(row).toEqual({ calc_policy_version: 1, sub: 100.15, disc: 0, gb: 100.15, sb: 100.15, gst: 5.01, svc: 10.02, net: 115.18, total: 115.18, discount_type: null, payment_group_id: null });
    });
  });

  describe("cutover of stored totals", () => {
    const OLD_STYLE = 115.1725;
    it("migration 045 recalculates pending orders only, and never rewrites a paid or written-off order", async () => {
      const pending = await served([momo(1, 100.15)]);
      const paid = await served([momo(1, 100.15)], T2);
      expect(await pay(paid.id, 115.18)).toMatchObject({ ok: true });
      const writtenOff = await place([momo(1, 100.15)], T2);
      await db.query(`UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'owner' WHERE id = $1`, [writtenOff.id]);
      for (const id of [pending.id, paid.id, writtenOff.id]) await db.query(`UPDATE public.orders SET total = $2 WHERE id = $1`, [id, OLD_STYLE]);

      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "045_round_charges_pending_totals.sql"), "utf8"));

      expect((await orderRow(pending.id)).total).toBe(115.18);
      expect((await orderRow(paid.id)).total).toBe(OLD_STYLE);
      expect((await orderRow(writtenOff.id)).total).toBe(OLD_STYLE);
    });

    it("an order written the old way by the previous app version is brought to the rule under the lock, and can be paid", async () => {
      const order = await served([momo(1, 100.15)]);
      await db.query(`UPDATE public.orders SET total = $2 WHERE id = $1`, [order.id, OLD_STYLE]);
      expect(await pay(order.id, 115.18)).toMatchObject({ ok: true });
      expect((await db.query(`SELECT total_amount::float8 AS t FROM public.payments`)).rows[0].t).toBe(115.18);
    });

    it("preparing an order for change recalculates a pending one and leaves a paid one alone", async () => {
      const pending = await served([momo(1, 100.15)]);
      const paid = await served([momo(1, 100.15)], T2);
      expect(await pay(paid.id, 115.18)).toMatchObject({ ok: true });
      await db.query(`UPDATE public.orders SET total = $1 WHERE id = ANY($2)`, [OLD_STYLE, [pending.id, paid.id]]);
      await service.reconcileOrderForChange(db, BIZ_A, pending.id);
      await service.reconcileOrderForChange(db, BIZ_A, paid.id);
      expect((await orderRow(pending.id)).total).toBe(115.18);
      expect((await orderRow(paid.id)).total).toBe(OLD_STYLE);
    });
  });

  describe("the request id", () => {
    it("a request without an id, or with a malformed one, is refused with a request to reload, and records nothing", async () => {
      const order = await served();
      expect(await pay(order.id, 115, { requestId: undefined })).toMatchObject({ ok: false, code: "reload" });
      expect(await pay(order.id, 115, { requestId: "short" })).toMatchObject({ ok: false, code: "reload" });
      expect(await pay(order.id, 115, { quoteFingerprint: undefined })).toMatchObject({ ok: false, code: "reload" });
      expect(await count("payments")).toBe(0);
      expect(await count("checkout_requests")).toBe(0);
    });

    it("a completed request repeated (a double click, a lost answer) returns the recorded payment: one payment, one row", async () => {
      const order = await served();
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      const same = { requestId: newId(), quoteFingerprint: quote!.fingerprint };
      const first = await pay(order.id, 115, same);
      const again = await pay(order.id, 115, same);
      expect(first).toMatchObject({ ok: true, alreadyRecorded: false });
      expect(again).toMatchObject({ ok: true, alreadyRecorded: true });
      expect(again.ok && again.payment.id).toBe(first.ok && first.payment.id);
      expect(await count("payments")).toBe(1);
      const row = (await db.query(`SELECT state, checkout_type, payment_id, actor_user_id FROM public.checkout_requests`)).rows[0];
      expect(row).toMatchObject({ state: "completed", checkout_type: "single", actor_user_id: USER_A });
      expect(row.payment_id).toBe(first.ok && first.payment.id);
    });

    it("three clicks at the same moment with one request id record one payment and all end on it", async () => {
      const order = await served();
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      const same = { requestId: newId(), quoteFingerprint: quote!.fingerprint };
      const results = await Promise.all([pay(order.id, 115, same), pay(order.id, 115, same), pay(order.id, 115, same)]);
      expect(results.every((r) => r.ok)).toBe(true);
      expect(new Set(results.map((r) => r.ok && r.payment.id)).size).toBe(1);
      expect(await count("payments")).toBe(1);
      expect(await count("checkout_requests")).toBe(1);
    });

    it("the same id with different contents is refused: ID reused with different contents", async () => {
      const order = await served();
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      const same = { requestId: newId(), quoteFingerprint: quote!.fingerprint };
      expect(await pay(order.id, 115, same)).toMatchObject({ ok: true });
      const other = await pay(order.id, 115, { ...same, participants: [participant(115, { bank_name: "mBOB", journal_number: "TXN9" })] });
      expect(other).toMatchObject({ ok: false, code: "different" });
      expect(await count("payments")).toBe(1);
    });

    it("a refused attempt leaves no completed row, and the same id can still be used once the cause is gone", async () => {
      const order = await place();
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      const same = { requestId: newId(), quoteFingerprint: quote!.fingerprint };
      expect(await pay(order.id, 115, same)).toMatchObject({ ok: false, code: "unserved" });
      expect(await count("checkout_requests")).toBe(0);
      expect(await count("payments")).toBe(0);
      await setAll(order.id, "served");
      const after = await checkout.buildQuote(db, BIZ_A, order.id);
      // serving changes the dishes' statuses, so the quote is a new one: the old review is refused, with nothing recorded
      expect(after!.fingerprint).not.toBe(quote!.fingerprint);
      expect(await pay(order.id, 115, same)).toMatchObject({ ok: false, code: "changed" });
      expect(await count("checkout_requests")).toBe(0);
      expect(await pay(order.id, 115, { requestId: same.requestId, quoteFingerprint: after!.fingerprint })).toMatchObject({ ok: true });
      expect(await count("checkout_requests")).toBe(1);
    });

    it("a new id for an order that is already paid (another device) returns the existing payment: no second payment, no second row", async () => {
      const order = await served();
      const first = await pay(order.id, 115);
      const elsewhere = await pay(order.id, 115);
      expect(elsewhere).toMatchObject({ ok: true, alreadyRecorded: true });
      expect(elsewhere.ok && elsewhere.payment.id).toBe(first.ok && first.payment.id);
      const different = await pay(order.id, 115, { participants: [participant(115, { bank_name: "mBOB", journal_number: "TXN9" })] });
      expect(different).toMatchObject({ ok: false, code: "not_pending" });
      expect(await count("payments")).toBe(1);
      expect(await count("checkout_requests")).toBe(1);
    });

    it("another restaurant cannot pay, look up or abandon this restaurant's request", async () => {
      const order = await served();
      const id = newId();
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      expect(await pay(order.id, 115, { requestId: id, quoteFingerprint: quote!.fingerprint })).toMatchObject({ ok: true });
      expect(await pay(order.id, 115, { businessId: BIZ_B, actorUserId: USER_B, requestId: id, quoteFingerprint: quote!.fingerprint })).toMatchObject({ ok: false, code: "not_found" });
      expect(await checkout.lookupCheckoutRequest(BIZ_B, id)).toEqual({ state: "none" });
      expect(await checkout.abandonCheckoutRequest({ businessId: BIZ_B, requestId: id, actorUserId: USER_B })).toEqual({ ok: true, state: "cancelled" });
      // this restaurant's own row is untouched
      expect(await checkout.lookupCheckoutRequest(BIZ_A, id)).toMatchObject({ state: "completed" });
      expect(await count("payments")).toBe(1);
    });
  });

  describe("Abandon", () => {
    it("with no record on the server: records cancelled, and the late original request charges nothing", async () => {
      const order = await served();
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      const id = newId();
      expect(await checkout.lookupCheckoutRequest(BIZ_A, id)).toEqual({ state: "none" });
      expect(await checkout.abandonCheckoutRequest({ businessId: BIZ_A, requestId: id, actorUserId: USER_A })).toEqual({ ok: true, state: "cancelled" });
      expect(await checkout.lookupCheckoutRequest(BIZ_A, id)).toEqual({ state: "cancelled" });
      const late = await pay(order.id, 115, { requestId: id, quoteFingerprint: quote!.fingerprint });
      expect(late).toMatchObject({ ok: false, code: "cancelled" });
      expect(await count("payments")).toBe(0);
      expect((await orderRow(order.id)).payment_status).toBe("pending");
      // a new id is allowed once the server has confirmed the cancellation
      expect(await pay(order.id, 115)).toMatchObject({ ok: true });
    });

    it("abandoning a completed request returns its payment and changes nothing", async () => {
      const order = await served();
      const id = newId();
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      const paid = await pay(order.id, 115, { requestId: id, quoteFingerprint: quote!.fingerprint });
      const abandoned = await checkout.abandonCheckoutRequest({ businessId: BIZ_A, requestId: id, actorUserId: USER_A });
      expect(abandoned).toMatchObject({ ok: true, state: "completed", paymentId: paid.ok && paid.payment.id });
      expect(await count("payments")).toBe(1);
      expect(await count("checkout_requests", `state = 'cancelled'`)).toBe(0);
    });

    it("abandoning twice returns the same cancelled row", async () => {
      const id = newId();
      expect(await checkout.abandonCheckoutRequest({ businessId: BIZ_A, requestId: id, actorUserId: USER_A })).toEqual({ ok: true, state: "cancelled" });
      expect(await checkout.abandonCheckoutRequest({ businessId: BIZ_A, requestId: id, actorUserId: USER_A })).toEqual({ ok: true, state: "cancelled" });
      expect(await count("checkout_requests")).toBe(1);
    });

    it("refuses a malformed id", async () => {
      expect(await checkout.abandonCheckoutRequest({ businessId: BIZ_A, requestId: "x", actorUserId: USER_A })).toMatchObject({ ok: false });
      expect(await count("checkout_requests")).toBe(0);
    });

    it("racing Confirm gives exactly one outcome: either the payment or the cancellation, never both", async () => {
      for (let round = 0; round < 8; round++) {
        await db.query(`TRUNCATE public.checkout_requests, public.payments, public.order_items, public.order_submissions, public.orders CASCADE`);
        const order = await served();
        const quote = await checkout.buildQuote(db, BIZ_A, order.id);
        const id = newId();
        const [paid, abandoned] = await Promise.all([
          pay(order.id, 115, { requestId: id, quoteFingerprint: quote!.fingerprint }),
          checkout.abandonCheckoutRequest({ businessId: BIZ_A, requestId: id, actorUserId: USER_A }),
        ]);
        const rows = (await db.query(`SELECT state FROM public.checkout_requests`)).rows;
        expect(rows).toHaveLength(1);
        if (rows[0].state === "completed") {
          expect(paid).toMatchObject({ ok: true });
          expect(abandoned).toMatchObject({ ok: true, state: "completed" });
          expect(await count("payments")).toBe(1);
        } else {
          expect(paid).toMatchObject({ ok: false, code: "cancelled" });
          expect(abandoned).toEqual({ ok: true, state: "cancelled" });
          expect(await count("payments")).toBe(0);
          expect((await orderRow(order.id)).payment_status).toBe("pending");
        }
      }
    });
  });

  describe("the quote", () => {
    it("a table move with the same total forces a new review", async () => {
      const order = await served();
      const reviewed = await checkout.buildQuote(db, BIZ_A, order.id);
      await db.query(`UPDATE public.orders SET table_id = $2 WHERE id = $1`, [order.id, T2]);
      const moved = await checkout.buildQuote(db, BIZ_A, order.id);
      expect(moved!.total).toBe(reviewed!.total);
      expect(moved!.fingerprint).not.toBe(reviewed!.fingerprint);
      expect(await pay(order.id, 115, { quoteFingerprint: reviewed!.fingerprint })).toMatchObject({ ok: false, code: "changed" });
      expect(await count("payments")).toBe(0);
      expect(await count("checkout_requests")).toBe(0);
    });

    it("a changed price with the same dishes forces a new review, and the quote is built from the lines, not orders.total", async () => {
      const order = await served();
      const reviewed = await checkout.buildQuote(db, BIZ_A, order.id);
      // a stored total that lies does not change the quote
      await db.query(`UPDATE public.orders SET total = 1 WHERE id = $1`, [order.id]);
      expect((await checkout.buildQuote(db, BIZ_A, order.id))!.fingerprint).toBe(reviewed!.fingerprint);
      await db.query(`UPDATE public.order_items SET unit_price = 110 WHERE order_id = $1`, [order.id]);
      expect((await checkout.buildQuote(db, BIZ_A, order.id))!.fingerprint).not.toBe(reviewed!.fingerprint);
    });

    it("never trusts what the browser sends as a total", async () => {
      const order = await served();
      const lie = await pay(order.id, 1);
      expect(lie).toMatchObject({ ok: false, code: "changed" });
      expect(await count("payments")).toBe(0);
    });
  });

  describe("a large order waiting for the owner's answer", () => {
    async function pendingLargeOrder(orderId: string, over: { expiresSql?: string; sessionOrderId?: string | null } = {}) {
      const sessionOrder = over.sessionOrderId === undefined ? orderId : over.sessionOrderId;
      const session = (await db.query(
        `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, order_id) VALUES ($1, $2, 'open', 'staff_accept', $3) RETURNING id`,
        [BIZ_A, T1, sessionOrder],
      )).rows[0].id as string;
      const device = (await db.query(
        `INSERT INTO public.table_session_devices (business_id, table_id, session_id, token_hash, role) VALUES ($1, $2, $3, $4, 'captain') RETURNING id`,
        [BIZ_A, T1, session, randomUUID()],
      )).rows[0].id as string;
      await db.query(
        `INSERT INTO public.table_access_requests (business_id, table_id, session_id, device_id, kind, payload_hash, status, expires_at)
         VALUES ($1, $2, $3, $4, 'large_order', 'h', 'pending', ${over.expiresSql ?? "now() + interval '10 minutes'"})`,
        [BIZ_A, T1, session, device],
      );
      return session;
    }

    it("blocks checkout, links the owner to Requests in its message, and records nothing", async () => {
      const order = await served();
      await pendingLargeOrder(order.id);
      const result = await pay(order.id, 115);
      expect(result).toMatchObject({ ok: false, code: "large_order", error: expect.stringMatching(/large order at table T1.*Requests/) });
      expect(await count("payments")).toBe(0);
      expect(await count("checkout_requests")).toBe(0);
      expect((await orderRow(order.id)).payment_status).toBe("pending");
    });

    it("does not block on an expired request, which still says pending but is not shown to the owner", async () => {
      const order = await served();
      await pendingLargeOrder(order.id, { expiresSql: "now() - interval '1 minute'" });
      expect(await pay(order.id, 115)).toMatchObject({ ok: true });
    });

    it("does not block on a request whose session is not open", async () => {
      const order = await served();
      const session = await pendingLargeOrder(order.id);
      await db.query(`ALTER TABLE public.table_sessions DISABLE TRIGGER USER`);
      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'owner_closed', closed_at = now() WHERE id = $1`, [session]);
      await db.query(`ALTER TABLE public.table_sessions ENABLE TRIGGER USER`);
      expect(await pay(order.id, 115)).toMatchObject({ ok: true });
    });

    it("does not block this bill for a request that belongs to another bill at the same table", async () => {
      const order = await served();
      const other = (await db.query(
        `INSERT INTO public.orders (business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
         VALUES ($1, $2, '[]'::jsonb, 0, 5, 10, 0, 'pending') RETURNING id`,
        [BIZ_A, T1],
      )).rows[0].id as string;
      await pendingLargeOrder(order.id, { sessionOrderId: other });
      expect(await pay(order.id, 115)).toMatchObject({ ok: true });
    });
  });

  describe("a payment row left beside an unpaid order by the earlier code", () => {
    it("is finished by the same payment: it gets a completed request row and keeps no snapshot", async () => {
      const order = await served();
      const left = await db.query(
        `INSERT INTO public.payments (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count, participants_json, phone_number, bank_name)
         VALUES ($1, $2, 'pay_all', 'none', 115, 1, $3::jsonb, '17123456', 'Cash') RETURNING id`,
        [order.id, BIZ_A, JSON.stringify([participant(115)])],
      );
      const result = await pay(order.id, 115);
      expect(result).toMatchObject({ ok: true, alreadyRecorded: true });
      expect((await orderRow(order.id)).payment_status).toBe("completed");
      expect(await count("payments")).toBe(1);
      const request = (await db.query(`SELECT state, payment_id FROM public.checkout_requests`)).rows[0];
      expect(request).toMatchObject({ state: "completed", payment_id: left.rows[0].id });
      expect((await db.query(`SELECT calc_policy_version FROM public.payments`)).rows[0].calc_policy_version).toBeNull();
    });
  });

  describe("failure injection", () => {
    it("when the request row cannot be written, the payment and the order are undone", async () => {
      const order = await served();
      await db.query(
        `CREATE OR REPLACE FUNCTION public.zz_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected fault'; END $$;
         CREATE TRIGGER zz_boom_request BEFORE INSERT ON public.checkout_requests FOR EACH ROW EXECUTE FUNCTION public.zz_boom()`,
      );
      try {
        await expect(pay(order.id, 115)).rejects.toThrow(/injected fault/);
        expect(await count("payments")).toBe(0);
        expect((await orderRow(order.id)).payment_status).toBe("pending");
        // the record of the payment was written in the same transaction, so it is undone with it
        expect(await count("audit_log", `action = 'payment.record' AND detail->>'order_id' = '${order.id}'`)).toBe(0);
      } finally {
        await db.query(`DROP TRIGGER IF EXISTS zz_boom_request ON public.checkout_requests`);
      }
      expect(await pay(order.id, 115)).toMatchObject({ ok: true, alreadyRecorded: false });
      expect(await count("audit_log", `action = 'payment.record' AND detail->>'order_id' = '${order.id}'`)).toBe(1);
    });
  });
});
