import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";

// Takeaway 2/3 against a REAL Postgres: placing a takeaway (idempotent, packaging copied), paying it before or after it is
// made, handing it over, changing its details, cancelling it, and the list of open takeaways. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const CAT_FOOD = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const SUJA = "44444444-1111-0000-0000-000000000002";
const SUJA_R = "55555555-1111-0000-0000-000000000002";

const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

suite("takeaway orders (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: typeof import("@/lib/orders/service");
  let takeaways: typeof import("@/lib/orders/takeaway");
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
    takeaways = await import("@/lib/orders/takeaway");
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
      `TRUNCATE public.notification_outbox, public.table_sessions, public.order_items, public.order_submissions, public.payments, public.orders,
                public.packaging_options, public.restaurant_tables, public.menu_items, public.menu_categories,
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
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T1')`, [T1, BIZ_A]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $2, 'Food', 'kitchen')`, [CAT_FOOD, BIZ_A]);
    await db.query(
      `INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $3, 'Pork Momo', NULL), ($2, $3, 'Suja', NULL)`,
      [MOMO, SUJA, CAT_FOOD],
    );
  });

  const snap = (menu_item_id: string, size_id: string, item_name: string) => ({ menu_item_id, size_id, item_name, size_name: "Regular", unit_price: 100 });
  const momo = (quantity = 1) => ({ ...snap(MOMO, MOMO_R, "Pork Momo"), quantity, note: null });
  const suja = (quantity = 1) => ({ ...snap(SUJA, SUJA_R, "Suja"), quantity, note: null });

  const details = (over: Partial<import("@/lib/orders/service").TakeawayInput> = {}): import("@/lib/orders/service").TakeawayInput => ({
    name: "Karma", phone: "17123456", handover: "pickup", location: null, waived: false, packaging: [], ...over,
  });
  async function box(name = "Medium box", price = 15, business = BIZ_A) {
    const made = await takeaways.createPackagingOption({ businessId: business, name, price });
    if (!made.ok) throw new Error(made.error);
    return made.option;
  }
  async function place(lines = [momo(1)], takeaway = details(), requestId = `req-${randomUUID()}`) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A, userId: USER_A, tableId: null, lines, specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: requestId, takeaway,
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
  async function pay(orderId: string) {
    const quote = await checkout.buildQuote(db, BIZ_A, orderId);
    return payments.recordOrderPayment({
      businessId: BIZ_A,
      actorUserId: USER_A,
      orderId,
      requestId: `req-${randomUUID()}`,
      quoteFingerprint: quote?.fingerprint ?? "no-such-order",
      paymentMode: "pay_all",
      splitStrategy: "none",
      participants: [{ participant_id: `p-${randomUUID()}`, person_index: 1, phone_number: "17123456", bank_name: "Cash" as const, journal_number: null, amount: quote?.total ?? 0 }],
      header: { phone_number: "17123456", journal_number: null, bank_name: "Cash" },
      audit: ownerAudit(),
    } as Parameters<typeof payments.recordOrderPayment>[0]);
  }
  const row = async (id: string) => (await db.query(`SELECT * FROM public.orders WHERE id = $1`, [id])).rows[0];
  const status = async (id: string) => (await row(id)).payment_status as string;

  describe("placing one", () => {
    it("makes an order with no table, the customer, its dishes in the queue and the packaging on the bill", async () => {
      const m = await box("Medium box", 15);
      const order = await place([momo(1)], details({ name: "Dechen", handover: "delivery", location: "Near the clock tower", packaging: [{ optionId: m.id, quantity: 2 }] }));
      const saved = await row(order.id);
      expect(saved).toMatchObject({ kind: "takeaway", table_id: null, customer_name: "Dechen", handover: "delivery", delivery_location: "Near the clock tower", payment_status: "pending" });
      // dishes 100, service 10, GST 5, packaging 2 x 15 outside both
      expect(Number(saved.packaging_amount)).toBe(30);
      expect(Number(saved.total)).toBe(145);
      const lines = (await db.query(`SELECT status FROM public.order_items WHERE order_id = $1`, [order.id])).rows;
      expect(lines).toEqual([{ status: "pending" }]);
      const copies = (await db.query(`SELECT name, unit_price::float8 AS unit_price, quantity FROM public.order_packaging_lines WHERE order_id = $1`, [order.id])).rows;
      expect(copies).toEqual([{ name: "Medium box", unit_price: 15, quantity: 2 }]);
    });

    it("charges no packaging when the staff waive it, and keeps the lines", async () => {
      const m = await box();
      const order = await place([momo(1)], details({ waived: true, packaging: [{ optionId: m.id, quantity: 1 }] }));
      const saved = await row(order.id);
      expect(saved.packaging_waived).toBe(true);
      expect(Number(saved.packaging_amount)).toBe(0);
      expect(Number(saved.total)).toBe(115);
      expect((await db.query(`SELECT 1 FROM public.order_packaging_lines WHERE order_id = $1`, [order.id])).rowCount).toBe(1);
    });

    it("gives the first order back for a repeat of the same request, and refuses the same request for a different one", async () => {
      const m = await box();
      const key = `req-${randomUUID()}`;
      const first = await place([momo(1)], details({ packaging: [{ optionId: m.id, quantity: 1 }] }), key);
      const again = await service.lookupStaffReplay({
        businessId: BIZ_A, userId: USER_A, tableId: null, lines: [momo(1)], specialNote: null, clientRequestId: key,
        takeaway: details({ packaging: [{ optionId: m.id, quantity: 1 }] }),
      });
      expect(again).toMatchObject({ state: "same", order: { id: first.id } });
      const changed = await service.lookupStaffReplay({
        businessId: BIZ_A, userId: USER_A, tableId: null, lines: [momo(1)], specialNote: null, clientRequestId: key,
        takeaway: details({ name: "Someone else", packaging: [{ optionId: m.id, quantity: 1 }] }),
      });
      expect(changed.state).toBe("different");
      expect((await db.query(`SELECT 1 FROM public.orders WHERE kind = 'takeaway'`)).rowCount).toBe(1);
    });

    it("leaves nothing behind when the packaging is not on the list any more", async () => {
      const m = await box();
      await takeaways.archivePackagingOption({ businessId: BIZ_A, id: m.id });
      const result = await service.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: null, lines: [momo(1)], specialNote: null, gstRate: 5, serviceChargeRate: 10,
        clientRequestId: `req-${randomUUID()}`, takeaway: details({ packaging: [{ optionId: m.id, quantity: 1 }] }),
      });
      expect(result.ok).toBe(false);
      expect((await db.query(`SELECT 1 FROM public.orders`)).rowCount).toBe(0);
    });

    it("refuses another restaurant's packaging", async () => {
      const theirs = await box("Their box", 5, BIZ_B);
      const result = await service.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: null, lines: [momo(1)], specialNote: null, gstRate: 5, serviceChargeRate: 10,
        clientRequestId: `req-${randomUUID()}`, takeaway: details({ packaging: [{ optionId: theirs.id, quantity: 1 }] }),
      });
      expect(result.ok).toBe(false);
    });

    it("keeps the name and price packaging had when it was chosen, whatever the list says later", async () => {
      const m = await box("Cup", 5);
      const order = await place([momo(1)], details({ packaging: [{ optionId: m.id, quantity: 2 }] }));
      await takeaways.updatePackagingOption({ businessId: BIZ_A, id: m.id, name: "Big cup", price: 50 });
      await takeaways.archivePackagingOption({ businessId: BIZ_A, id: m.id });
      const open = (await takeaways.readTakeaways(BIZ_A)).find((t) => t.id === order.id);
      expect(open?.packaging).toEqual([{ id: m.id, name: "Cup", price: 5, count: 2 }]);
      expect(Number((await row(order.id)).packaging_amount)).toBe(10);
    });
  });

  describe("paying it before it is made", () => {
    it("records the payment with the packaging, but keeps the order in the queues until the last dish is served", async () => {
      const m = await box("Small box", 10);
      const order = await place([momo(1), suja(1)], details({ packaging: [{ optionId: m.id, quantity: 1 }] }));
      const paid = await pay(order.id);
      expect(paid).toMatchObject({ ok: true });
      expect(await status(order.id)).toBe("pending");
      const payment = (await db.query(`SELECT total_amount::float8 AS total, packaging_amount::float8 AS packaging FROM public.payments WHERE order_id = $1`, [order.id])).rows[0];
      expect(payment).toEqual({ total: Number(order.total), packaging: 10 });
      // still on the screens, marked paid
      expect((await takeaways.readTakeaways(BIZ_A))[0]).toMatchObject({ id: order.id, paid: true, payMethod: "Cash" });

      await setAll(order.id, "preparing");
      await setAll(order.id, "ready");
      expect(await status(order.id)).toBe("pending");
      await setAll(order.id, "served");
      expect(await status(order.id)).toBe("completed");
      expect(await takeaways.readTakeaways(BIZ_A)).toEqual([]);
    });

    it("finishes when the last waiting dish is cancelled after payment", async () => {
      const order = await place([momo(1), suja(1)]);
      await pay(order.id);
      const [first, second] = (await db.query(`SELECT id, menu_item_id, size_id FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [order.id])).rows;
      await service.setLineStatus({ businessId: BIZ_A, orderId: order.id, role: "restaurant-owner", lineId: first.id, menuItemId: first.menu_item_id, sizeId: first.size_id, status: "served" });
      expect(await status(order.id)).toBe("pending");
      await db.query(`UPDATE public.order_items SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'test' WHERE id = $1`, [second.id]);
      expect(await status(order.id)).toBe("completed");
    });

    it("cannot be paid twice, and a repeat of the same payment is answered with the first", async () => {
      const order = await place();
      const first = await pay(order.id);
      expect(first).toMatchObject({ ok: true });
      // the dialog is opened again on the paid, still-open takeaway: the same amount, a new request
      const again = await pay(order.id);
      expect(again).toMatchObject({ ok: true, alreadyRecorded: true });
      expect((await db.query(`SELECT 1 FROM public.payments WHERE order_id = $1`, [order.id])).rowCount).toBe(1);
      // a different amount is refused
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      const different = await payments.recordOrderPayment({
        businessId: BIZ_A, actorUserId: USER_A, orderId: order.id, requestId: `req-${randomUUID()}`, quoteFingerprint: quote!.fingerprint,
        paymentMode: "pay_all", splitStrategy: "none",
        participants: [{ participant_id: `p-${randomUUID()}`, person_index: 1, phone_number: "17123456", bank_name: "mBOB" as const, journal_number: "TXN9", amount: quote!.total }],
        header: { phone_number: "17123456", journal_number: "TXN9", bank_name: "mBOB" }, audit: ownerAudit(),
      } as Parameters<typeof payments.recordOrderPayment>[0]);
      expect(different).toMatchObject({ ok: false, code: "not_pending" });
      expect((await db.query(`SELECT 1 FROM public.payments WHERE order_id = $1`, [order.id])).rowCount).toBe(1);
    });
  });

  describe("paying it after it is handed over", () => {
    it("stays open, unpaid, until it is paid, and completes with the payment", async () => {
      const order = await place([momo(1)]);
      await setAll(order.id, "ready");
      expect(await takeaways.handOverTakeaway({ businessId: BIZ_A, orderId: order.id })).toEqual({ ok: true, finished: false });
      expect(await status(order.id)).toBe("pending");
      expect((await takeaways.readTakeaways(BIZ_A))[0]).toMatchObject({ id: order.id, paid: false });
      expect(await pay(order.id)).toMatchObject({ ok: true });
      expect(await status(order.id)).toBe("completed");
    });

    it("a takeaway paid first is finished by the hand over", async () => {
      const order = await place([momo(1)]);
      await pay(order.id);
      await setAll(order.id, "ready");
      expect(await takeaways.handOverTakeaway({ businessId: BIZ_A, orderId: order.id })).toEqual({ ok: true, finished: true });
      expect(await status(order.id)).toBe("completed");
    });

    it("is refused while a dish is still waiting or being made, and while there is nothing to hand over", async () => {
      const order = await place([momo(1), suja(1)]);
      expect(await takeaways.handOverTakeaway({ businessId: BIZ_A, orderId: order.id })).toMatchObject({ ok: false });
      await setAll(order.id, "preparing");
      expect(await takeaways.handOverTakeaway({ businessId: BIZ_A, orderId: order.id })).toMatchObject({ ok: false });
      expect((await db.query(`SELECT 1 FROM public.order_items WHERE order_id = $1 AND status = 'served'`, [order.id])).rowCount).toBe(0);
    });
  });

  describe("changing the details", () => {
    it("changes the customer and the packaging while it is unpaid, and the total follows", async () => {
      const small = await box("Small box", 10);
      const large = await box("Large box", 25);
      const order = await place([momo(1)], details({ packaging: [{ optionId: small.id, quantity: 1 }] }));
      const done = await takeaways.updateTakeawayDetails({
        businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit(),
        details: details({ name: "Pema", handover: "delivery", location: "Changzamtog", packaging: [{ optionId: large.id, quantity: 1 }] }),
      });
      expect(done).toEqual({ ok: true });
      const saved = await row(order.id);
      expect(saved).toMatchObject({ customer_name: "Pema", handover: "delivery", delivery_location: "Changzamtog" });
      expect(Number(saved.packaging_amount)).toBe(25);
      expect(Number(saved.total)).toBe(140);
      const log = (await db.query(`SELECT action, detail FROM public.audit_log WHERE action = 'order.update' AND target_id = $1`, [order.id])).rows;
      expect(log).toHaveLength(1);
    });

    it("keeps the price of packaging the order already holds when the list changed", async () => {
      const m = await box("Cup", 5);
      const order = await place([momo(1)], details({ packaging: [{ optionId: m.id, quantity: 1 }] }));
      await takeaways.updatePackagingOption({ businessId: BIZ_A, id: m.id, name: "Cup", price: 9 });
      await takeaways.updateTakeawayDetails({
        businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit(),
        details: details({ packaging: [{ optionId: m.id, quantity: 3 }] }),
      });
      expect(Number((await row(order.id)).packaging_amount)).toBe(15);
    });

    it("is refused once it is paid, for the details and for the dishes", async () => {
      const order = await place();
      await pay(order.id);
      expect(await takeaways.updateTakeawayDetails({ businessId: BIZ_A, userId: USER_A, orderId: order.id, details: details({ name: "Other" }), audit: ownerAudit() }))
        .toMatchObject({ ok: false, code: "not_pending" });
      const edited = await service.editStaffOrder({
        businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit(),
        requested: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 2 }],
        snapshots: new Map([[service.lineKey(MOMO, MOMO_R), snap(MOMO, MOMO_R, "Pork Momo")]]),
        verifiedDemandKeys: new Set([service.lineKey(MOMO, MOMO_R)]),
        rates: { gstRate: 5, serviceChargeRate: 10 },
      });
      expect(edited).toMatchObject({ ok: false, code: "not_pending" });
      expect((await row(order.id)).customer_name).toBe("Karma");
    });

    it("cannot lose a dish after it is paid, from any station", async () => {
      const order = await place([momo(1), suja(1)]);
      await pay(order.id);
      const [line] = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [order.id])).rows;
      for (const role of ["restaurant-owner", "kitchen"] as const) {
        const refused = await service.cancelPendingLine({
          businessId: BIZ_A, orderId: order.id, userId: USER_A, role, lineId: line.id, reason: "out of stock", audit: ownerAudit(),
        });
        expect(refused).toMatchObject({ ok: false, code: "not_pending" });
      }
      expect((await db.query(`SELECT 1 FROM public.order_items WHERE order_id = $1 AND status = 'cancelled'`, [order.id])).rowCount).toBe(0);
      const saved = await row(order.id);
      const paid = (await db.query(`SELECT net_due::float8 AS due FROM public.payments WHERE order_id = $1`, [order.id])).rows[0].due;
      expect(Number(saved.total)).toBe(paid);
    });

    it("still lets a dish of an unpaid takeaway be cancelled", async () => {
      const order = await place([momo(1), suja(1)]);
      const [line] = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [order.id])).rows;
      const done = await service.cancelPendingLine({
        businessId: BIZ_A, orderId: order.id, userId: USER_A, role: "restaurant-owner", lineId: line.id, reason: "out of stock", audit: ownerAudit(),
      });
      expect(done).toMatchObject({ ok: true });
    });

    it("keeps the stored packaging figure and the lines in step after every change, including waive and un-waive", async () => {
      const cup = await box("Cup", 5);
      const bag = await box("Bag", 20);
      const agree = async (orderId: string, expected: number) => {
        const stored = Number((await row(orderId)).packaging_amount);
        const lines = Number((await db.query(
          `SELECT coalesce(sum(unit_price * quantity), 0)::float8 AS s FROM public.order_packaging_lines WHERE order_id = $1`, [orderId],
        )).rows[0].s);
        const waived = (await row(orderId)).packaging_waived as boolean;
        expect(stored).toBe(expected);
        // The figure on the bill is the lines' sum, or nothing while the packaging is waived.
        expect(waived ? 0 : lines).toBe(expected);
      };
      const order = await place([momo(1)], details({ packaging: [{ optionId: cup.id, quantity: 2 }] }));
      await agree(order.id, 10);
      const change = (over: Partial<import("@/lib/orders/service").TakeawayInput>) =>
        takeaways.updateTakeawayDetails({ businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit(), details: details(over) });
      await change({ packaging: [{ optionId: cup.id, quantity: 2 }, { optionId: bag.id, quantity: 1 }] });
      await agree(order.id, 30);
      await change({ waived: true, packaging: [{ optionId: cup.id, quantity: 2 }, { optionId: bag.id, quantity: 1 }] });
      await agree(order.id, 0);
      await change({ waived: false, packaging: [{ optionId: bag.id, quantity: 1 }] });
      await agree(order.id, 20);
      // and the quote the customer pays reads the same figure as the order's total
      const quote = await checkout.buildQuote(db, BIZ_A, order.id);
      expect(Number((await row(order.id)).total)).toBe(quote?.total);
    });

    it("records who waived the packaging, when it is switched on or off", async () => {
      const cup = await box("Cup", 5);
      const order = await place([momo(1)], details({ packaging: [{ optionId: cup.id, quantity: 1 }] }));
      const update = (waived: boolean, name = "Karma") =>
        takeaways.updateTakeawayDetails({ businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit(), details: details({ name, waived, packaging: [{ optionId: cup.id, quantity: 1 }] }) });
      await update(true);
      await update(true, "Karma D"); // an edit that leaves it waived records no waiver change
      await update(false);
      const log = (await db.query(
        `SELECT actor_id, changes FROM public.audit_log WHERE action = 'order.update' AND target_id = $1 ORDER BY id`, [order.id],
      )).rows;
      expect(log).toHaveLength(3);
      expect(log[0].actor_id).toBe(USER_A);
      expect(log[0].changes.packaging_waived).toEqual({ from: false, to: true });
      expect(log[1].changes.packaging_waived).toBeUndefined();
      expect(log[2].changes.packaging_waived).toEqual({ from: true, to: false });
    });

    it("never touches a table's order", async () => {
      const tableOrder = await service.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, lines: [momo(1)], specialNote: null, gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
      });
      if (!tableOrder.ok) throw new Error(tableOrder.error);
      expect(await takeaways.updateTakeawayDetails({ businessId: BIZ_A, userId: USER_A, orderId: tableOrder.order.id, details: details(), audit: ownerAudit() }))
        .toMatchObject({ ok: false, code: "not_found" });
      expect(await takeaways.handOverTakeaway({ businessId: BIZ_A, orderId: tableOrder.order.id })).toMatchObject({ ok: false, code: "not_found" });
      expect(await takeaways.cancelTakeaway({ businessId: BIZ_A, userId: USER_A, orderId: tableOrder.order.id, audit: ownerAudit() })).toMatchObject({ ok: false, code: "not_found" });
    });
  });

  describe("cancelling", () => {
    it("cancels the dishes, clears the order at Nu. 0 and takes it off the list", async () => {
      const m = await box();
      const order = await place([momo(1), suja(1)], details({ packaging: [{ optionId: m.id, quantity: 1 }] }));
      await setAll(order.id, "preparing");
      const done = await takeaways.cancelTakeaway({ businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit() });
      expect(done).toMatchObject({ ok: true, cancelled: 2 });
      const saved = await row(order.id);
      expect(saved).toMatchObject({ payment_status: "written_off", write_off_reason: "empty" });
      expect(Number(saved.total)).toBe(0);
      expect(Number(saved.packaging_amount)).toBe(0);
      expect((await db.query(`SELECT 1 FROM public.order_items WHERE order_id = $1 AND status <> 'cancelled'`, [order.id])).rowCount).toBe(0);
      expect(await takeaways.readTakeaways(BIZ_A)).toEqual([]);
      const log = (await db.query(`SELECT 1 FROM public.audit_log WHERE action = 'order.cancel' AND target_id = $1`, [order.id])).rowCount;
      expect(log).toBe(1);
    });

    it("is refused once it is paid, and changes nothing", async () => {
      const order = await place();
      await pay(order.id);
      expect(await takeaways.cancelTakeaway({ businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit() })).toMatchObject({ ok: false, code: "not_pending" });
      expect(await status(order.id)).toBe("pending");
      expect((await db.query(`SELECT 1 FROM public.order_items WHERE order_id = $1 AND status = 'cancelled'`, [order.id])).rowCount).toBe(0);
    });

    it("cannot be done twice", async () => {
      const order = await place();
      await takeaways.cancelTakeaway({ businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit() });
      expect(await takeaways.cancelTakeaway({ businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit() })).toMatchObject({ ok: false, code: "not_pending" });
    });
  });

  describe("the list of open takeaways", () => {
    it("shows only this restaurant's open takeaways, oldest first, without table orders", async () => {
      const first = await place([momo(1)], details({ name: "First" }));
      const second = await place([suja(1)], details({ name: "Second", handover: "delivery", location: "Motithang" }));
      await service.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, lines: [momo(1)], specialNote: null, gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
      });
      const listed = await takeaways.readTakeaways(BIZ_A);
      expect(listed.map((t) => t.name)).toEqual(["First", "Second"]);
      expect(listed[1]).toMatchObject({ id: second.id, handover: "delivery", location: "Motithang", paid: false, packagingWaived: false, gstRate: 5, serviceRate: 10 });
      expect(listed[0].items).toHaveLength(1);
      expect(listed[0].items[0]).toMatchObject({ item_name: "Pork Momo", quantity: 1, status: "pending" });
      expect(first.id).toBe(listed[0].id);
      expect(await takeaways.readTakeaways(BIZ_B)).toEqual([]);
    });

    it("gives the rates a new takeaway will be priced with, per restaurant", async () => {
      expect(await takeaways.readTakeawayRates(BIZ_A)).toEqual({ gst: 5, service: 10 });
      expect(await takeaways.readTakeawayRates(BIZ_B)).toEqual({ gst: 0, service: 0 });
    });
  });

  describe("the kitchen's and the bar's screens", () => {
    it("lists a takeaway's dishes by its label, not as a table, and tells the cook when it is cancelled", async () => {
      await db.query(`UPDATE public.menu_categories SET station = 'kitchen' WHERE id = $1`, [CAT_FOOD]);
      const order = await place([momo(1)], details({ name: "Sonam", handover: "delivery", location: "Motithang" }));
      const queue = await service.readStationQueue(BIZ_A, "kitchen");
      expect(queue).toHaveLength(1);
      expect(queue[0]).toMatchObject({ order_id: order.id, table_id: null, kind: "takeaway", table_number: "Takeaway · Sonam" });
      await setAll(order.id, "preparing");
      await takeaways.cancelTakeaway({ businessId: BIZ_A, userId: USER_A, orderId: order.id, audit: ownerAudit() });
      expect(await service.readStationQueue(BIZ_A, "kitchen")).toEqual([]);
      const notices = await service.readStationCancellations(BIZ_A, "kitchen");
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ order_id: order.id, table_number: "Takeaway · Sonam" });
      expect(notices[0].lines[0]).toMatchObject({ item_name: "Pork Momo", started: true });
    });

    it("keeps a paid takeaway in the queue until its dishes are served", async () => {
      await db.query(`UPDATE public.menu_categories SET station = 'kitchen' WHERE id = $1`, [CAT_FOOD]);
      const order = await place([momo(1)]);
      await pay(order.id);
      expect((await service.readStationQueue(BIZ_A, "kitchen")).map((t) => t.order_id)).toEqual([order.id]);
    });
  });

  describe("the packaging list", () => {
    it("refuses a second live entry with the same name, and lets the name be used again once it is removed", async () => {
      const a = await box("Cup", 5);
      expect(await takeaways.createPackagingOption({ businessId: BIZ_A, name: " cup ", price: 6 })).toMatchObject({ ok: false });
      expect(await takeaways.archivePackagingOption({ businessId: BIZ_A, id: a.id })).toMatchObject({ ok: true });
      expect(await takeaways.createPackagingOption({ businessId: BIZ_A, name: "cup", price: 6 })).toMatchObject({ ok: true });
      expect((await takeaways.listPackagingOptions(BIZ_A)).map((o) => o.name)).toEqual(["cup"]);
    });

    it("never changes or removes another restaurant's entry", async () => {
      const theirs = await box("Theirs", 5, BIZ_B);
      expect(await takeaways.updatePackagingOption({ businessId: BIZ_A, id: theirs.id, name: "Mine", price: 1 })).toMatchObject({ ok: false });
      expect(await takeaways.archivePackagingOption({ businessId: BIZ_A, id: theirs.id })).toMatchObject({ ok: false });
      expect(await takeaways.listPackagingOptions(BIZ_B)).toHaveLength(1);
    });
  });

  describe("food to take away from a table (migration 061)", () => {
    async function seat(lines: import("@/lib/orders/service").NewLine[] = [momo(1)]) {
      const placed = await service.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, lines, specialNote: null, gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
      });
      if (!placed.ok) throw new Error(`place failed: ${placed.error}`);
      return placed.order;
    }
    const packTable = (orderId: string, packaging: Array<{ optionId: string; quantity: number }>, waived = false) =>
      takeaways.setTablePackaging({ businessId: BIZ_A, userId: USER_A, orderId, packaging, waived, audit: ownerAudit() });
    const figures = async (id: string) => {
      const r = await row(id);
      return { packaging: Number(r.packaging_amount), total: Number(r.total), waived: r.packaging_waived as boolean };
    };

    it("keeps a dish to go as a line of its own beside the same dish eaten here, and shows it in the order's copy", async () => {
      const order = await seat([momo(1), { ...momo(1), to_go: true }]);
      const lines = (await db.query(`SELECT to_go, quantity FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [order.id])).rows;
      expect(lines).toEqual([{ to_go: false, quantity: 1 }, { to_go: true, quantity: 1 }]);
      const copy = (await row(order.id)).items as Array<{ to_go?: boolean }>;
      expect(copy.filter((i) => i.to_go === true)).toHaveLength(1);
    });

    it("lists a dish to go on the station's queue with its mark", async () => {
      await seat([{ ...momo(1), to_go: true }]);
      const queue = await service.readStationQueue(BIZ_A, "kitchen");
      expect(queue.flatMap((t) => t.lines).map((l) => l.to_go)).toEqual([true]);
    });

    it("adds packaging to the table's bill, outside GST and the service charge", async () => {
      const m = await box("Medium box", 15);
      const order = await seat([momo(1)]);
      expect(await packTable(order.id, [{ optionId: m.id, quantity: 2 }])).toEqual({ ok: true });
      // 100 + 5 GST + 10 service charge + 2 x 15 packaging
      expect(await figures(order.id)).toEqual({ packaging: 30, total: 145, waived: false });
      expect((await checkout.buildQuote(db, BIZ_A, order.id))?.total).toBe(145);
      expect(await takeaways.readTablePackaging(BIZ_A, order.id)).toEqual({ lines: [{ id: m.id, name: "Medium box", price: 15, count: 2 }], waived: false });
    });

    it("gives the packaging free, keeps what was chosen, and puts it back", async () => {
      const m = await box("Cup", 5);
      const order = await seat([momo(1)]);
      await packTable(order.id, [{ optionId: m.id, quantity: 1 }]);
      await packTable(order.id, [{ optionId: m.id, quantity: 1 }], true);
      expect(await figures(order.id)).toEqual({ packaging: 0, total: 115, waived: true });
      expect((await takeaways.readTablePackaging(BIZ_A, order.id))?.lines).toHaveLength(1);
      await packTable(order.id, [{ optionId: m.id, quantity: 1 }], false);
      expect(await figures(order.id)).toEqual({ packaging: 5, total: 120, waived: false });
    });

    it("replaces the whole choice, and an empty choice takes the packaging off", async () => {
      const a = await box("Box", 10);
      const b = await box("Bag", 2);
      const order = await seat([momo(1)]);
      await packTable(order.id, [{ optionId: a.id, quantity: 1 }, { optionId: b.id, quantity: 3 }]);
      expect((await figures(order.id)).packaging).toBe(16);
      await packTable(order.id, [{ optionId: b.id, quantity: 1 }]);
      expect((await figures(order.id)).packaging).toBe(2);
      await packTable(order.id, []);
      expect(await figures(order.id)).toEqual({ packaging: 0, total: 115, waived: false });
      expect((await takeaways.readTablePackaging(BIZ_A, order.id))?.lines).toEqual([]);
    });

    it("keeps the packaging when a dish is added to the order afterwards", async () => {
      const m = await box("Box", 10);
      const order = await seat([momo(1)]);
      await packTable(order.id, [{ optionId: m.id, quantity: 1 }]);
      const edited = await service.editStaffOrder({
        businessId: BIZ_A,
        userId: USER_A,
        orderId: order.id,
        requested: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 2 }],
        snapshots: new Map([[service.lineKey(MOMO, MOMO_R), snap(MOMO, MOMO_R, "Pork Momo")]]),
        verifiedDemandKeys: new Set([service.lineKey(MOMO, MOMO_R)]),
        rates: { gstRate: 5, serviceChargeRate: 10 },
        audit: ownerAudit(),
      });
      expect(edited).toMatchObject({ ok: true });
      // 200 + 10 + 20 + 10 packaging
      expect(await figures(order.id)).toEqual({ packaging: 10, total: 240, waived: false });
    });

    it("is refused for a takeaway, for another restaurant's order and once the bill is paid", async () => {
      const m = await box("Box", 10);
      const takeawayOrder = await place([momo(1)]);
      expect(await packTable(takeawayOrder.id, [{ optionId: m.id, quantity: 1 }])).toMatchObject({ ok: false, code: "not_found" });
      const order = await seat([momo(1)]);
      expect(await takeaways.setTablePackaging({ businessId: BIZ_B, userId: USER_B, orderId: order.id, packaging: [], waived: false, audit: { ...ownerAudit(), businessId: BIZ_B } }))
        .toMatchObject({ ok: false, code: "not_found" });
      await setAll(order.id, "preparing");
      await setAll(order.id, "ready");
      await setAll(order.id, "served");
      expect(await pay(order.id)).toMatchObject({ ok: true });
      expect(await packTable(order.id, [{ optionId: m.id, quantity: 1 }])).toMatchObject({ ok: false, code: "not_pending" });
    });

    it("refuses another restaurant's packaging and changes nothing", async () => {
      const theirs = await box("Theirs", 10, BIZ_B);
      const order = await seat([momo(1)]);
      expect(await packTable(order.id, [{ optionId: theirs.id, quantity: 1 }])).toMatchObject({ ok: false });
      expect(await figures(order.id)).toEqual({ packaging: 0, total: 115, waived: false });
    });

    it("is paid with the packaging on the payment, and the receipt figures add up", async () => {
      const m = await box("Box", 10);
      const order = await seat([momo(1)]);
      await packTable(order.id, [{ optionId: m.id, quantity: 2 }]);
      await setAll(order.id, "preparing");
      await setAll(order.id, "ready");
      await setAll(order.id, "served");
      expect(await pay(order.id)).toMatchObject({ ok: true });
      const payment = (await db.query(`SELECT total_amount::float8 AS total, packaging_amount::float8 AS packaging, net_due::float8 AS net FROM public.payments WHERE order_id = $1`, [order.id])).rows[0];
      expect(payment).toEqual({ total: 135, packaging: 20, net: 135 });
    });

    it("records who changed the packaging, with the amounts", async () => {
      const m = await box("Box", 10);
      const order = await seat([momo(1)]);
      await packTable(order.id, [{ optionId: m.id, quantity: 1 }]);
      await packTable(order.id, [{ optionId: m.id, quantity: 1 }]); // the same choice again records nothing
      await packTable(order.id, [{ optionId: m.id, quantity: 1 }], true);
      const log = (await db.query(`SELECT actor_id, changes FROM public.audit_log WHERE action = 'order.update' AND target_id = $1 ORDER BY id`, [order.id])).rows;
      expect(log).toHaveLength(2);
      expect(log[0].actor_id).toBe(USER_A);
      expect(log[0].changes.packaging_amount).toEqual({ from: 0, to: 10 });
      expect(log[1].changes.packaging_waived).toEqual({ from: false, to: true });
      expect(log[1].changes.packaging_amount).toEqual({ from: 10, to: 0 });
    });

    it("keeps a table with packaging out of a combined payment: it is paid on its own", async () => {
      const combined = await import("@/lib/orders/combined-payment");
      const T2 = "33333333-1111-0000-0000-000000000002";
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T2')`, [T2, BIZ_A]);
      const m = await box("Box", 10);
      const first = await seat([momo(1)]);
      const secondPlaced = await service.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T2, lines: [momo(1)], specialNote: null, gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
      });
      if (!secondPlaced.ok) throw new Error(secondPlaced.error);
      for (const id of [first.id, secondPlaced.order.id]) {
        await setAll(id, "preparing");
        await setAll(id, "ready");
        await setAll(id, "served");
      }
      expect((await combined.listCombineOptions(BIZ_A, first.id))[0]).toMatchObject({ order_id: secondPlaced.order.id, ready: true });
      await packTable(secondPlaced.order.id, [{ optionId: m.id, quantity: 1 }]);
      expect((await combined.listCombineOptions(BIZ_A, first.id))[0]).toMatchObject({ order_id: secondPlaced.order.id, ready: false, reason: expect.stringMatching(/packaging/) });
    });
  });

  describe("cleaning what staff typed", () => {
    const raw = (over: Record<string, unknown> = {}) => ({ name: "  Karma  Dorji ", phone: "17 12 34 56", handover: "pickup", location: "ignored", waived: false, packaging: [], ...over });
    it("tidies a good entry and drops the place of a pickup", () => {
      expect(takeaways.cleanTakeawayInput(raw())).toEqual({ ok: true, value: { name: "Karma Dorji", phone: "17 12 34 56", handover: "pickup", location: null, waived: false, packaging: [] } });
    });
    it("needs a place for a delivery, a name, and a phone with enough digits", () => {
      expect(takeaways.cleanTakeawayInput(raw({ handover: "delivery", location: " " }))).toMatchObject({ ok: false });
      expect(takeaways.cleanTakeawayInput(raw({ name: "  " }))).toMatchObject({ ok: false });
      expect(takeaways.cleanTakeawayInput(raw({ phone: "12ab" }))).toMatchObject({ ok: false });
      expect(takeaways.cleanTakeawayInput(raw({ phone: "+975 1" }))).toMatchObject({ ok: false });
      expect(takeaways.cleanTakeawayInput(raw({ handover: "courier" }))).toMatchObject({ ok: false });
    });
  });
});
