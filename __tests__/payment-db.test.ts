import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// Taking payment (audit F07, issue #102), against a REAL Postgres: one transaction under the order's lock that
// refuses an order with dishes that are not served, a bill that is not the amount the dialog was worked out
// for, and an order that is not open; that returns the payment already recorded for a repeat of it; and that
// leaves nothing behind when any step fails. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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

suite("recording a payment (real database)", () => {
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
    await db.query(`DROP TRIGGER IF EXISTS zz_boom_before ON public.orders`);
    await db.query(`DROP TRIGGER IF EXISTS zz_boom_after ON public.orders`);
    await db.query(`DROP TRIGGER IF EXISTS zz_boom_payment ON public.payments`);
    await db.query(`DROP TRIGGER IF EXISTS zz_boom_session ON public.table_sessions`);
    await db.query(
      `TRUNCATE public.notification_outbox, public.table_sessions, public.order_items, public.order_submissions, public.payments, public.orders,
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
  async function place(lines = [momo(1)]) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A, userId: USER_A, tableId: T1, lines, specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
    });
    if (!result.ok) throw new Error(`place failed: ${result.error}`);
    return result.order;
  }
  // The owner's own screens set a dish's state, the same call each of them uses.
  async function setAll(orderId: string, status: "preparing" | "ready" | "served") {
    const { rows } = await db.query(`SELECT id, menu_item_id, size_id FROM public.order_items WHERE order_id = $1 AND status NOT IN ('held','cancelled') ORDER BY seq`, [orderId]);
    for (const l of rows) {
      const r = await service.setLineStatus({ businessId: BIZ_A, orderId, role: "restaurant-owner", lineId: l.id, menuItemId: l.menu_item_id, sizeId: l.size_id, status });
      if (!r.ok) throw new Error(r.error);
    }
  }
  const served = async (lines = [momo(1)]) => {
    const order = await place(lines);
    await setAll(order.id, "served");
    return order;
  };

  const participant = (amount: number, over: Record<string, unknown> = {}) => ({
    participant_id: `p-${randomUUID()}`, person_index: 1, phone_number: "17123456", bank_name: "Cash" as const, journal_number: null, amount, ...over,
  });
  // Each call is a new attempt (a new request id) that reviewed the bill as it is at this moment, like a dialog opened
  // just before Confirm. Tests of the request id itself live in checkout-requests-db.test.ts.
  const pay = async (order: { id: string; total: number }, over: Record<string, unknown> = {}) => {
    const quote = await checkout.buildQuote(db, BIZ_A, order.id);
    return payments.recordOrderPayment({
      businessId: BIZ_A,
      actorUserId: USER_A,
      orderId: order.id,
      requestId: `req-${randomUUID()}`,
      quoteFingerprint: quote?.fingerprint ?? "no-such-order",
      paymentMode: "pay_all",
      splitStrategy: "none",
      participants: [participant(Number(order.total))],
      header: { phone_number: "17123456", journal_number: null, bank_name: "Cash" },
      audit: { actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null },
      ...over,
    } as Parameters<typeof payments.recordOrderPayment>[0]);
  };

  /** The audit records of one order's payment (the log is append-only, so tests look at their own order's rows). */
  const paymentAudits = async (orderId: string) =>
    (await db.query(`SELECT * FROM public.audit_log WHERE action = 'payment.record' AND detail->>'order_id' = $1`, [orderId])).rows;

  const orderStatus = async (id: string) => (await db.query(`SELECT payment_status FROM public.orders WHERE id = $1`, [id])).rows[0].payment_status as string;
  const paymentCount = async () => (await db.query(`SELECT count(*)::int AS n FROM public.payments`)).rows[0].n as number;
  const openSession = async () =>
    (await db.query(`INSERT INTO public.table_sessions (business_id, table_id, status, start_mode) VALUES ($1, $2, 'open', 'staff_accept') RETURNING id`, [BIZ_A, T1])).rows[0].id as string;
  const sessionStatus = async (id: string) => (await db.query(`SELECT status, close_reason FROM public.table_sessions WHERE id = $1`, [id])).rows[0];
  const inject = (name: string, table: string, when: string, event = "UPDATE") =>
    db.query(
      `CREATE OR REPLACE FUNCTION public.zz_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected fault'; END $$;
       CREATE TRIGGER ${name} ${when} ${event} ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.zz_boom()`,
    );

  describe("a bill that is ready to be paid", () => {
    it("records the payment, completes the order and closes the table's session, all together", async () => {
      const order = await served([momo(2), suja(1)]);
      const session = await openSession();
      const result = await pay(order);
      expect(result).toMatchObject({ ok: true, alreadyRecorded: false });
      expect(result.ok && result.payment).toMatchObject({ order_id: order.id, business_id: BIZ_A, total_amount: Number(order.total), participant_count: 1, bank_name: "Cash" });
      expect(await orderStatus(order.id)).toBe("completed");
      expect(await paymentCount()).toBe(1);
      expect(await sessionStatus(session)).toEqual({ status: "closed", close_reason: "paid" });
      // The record was written in the same transaction, with the amount and method but no phone or journal numbers.
      const audits = await paymentAudits(order.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ category: "audit", actor_id: USER_A, business_id: BIZ_A, target_type: "payment", ip: null });
      expect(audits[0].changes).toMatchObject({ amount: { from: null, to: Number(order.total) }, method: { to: "Cash" }, payment_mode: { from: null, to: "pay_all" } });
      expect(JSON.stringify(audits[0])).not.toContain("17123456");
    });

    it("keeps the split of a bill between several payers", async () => {
      const order = await served();
      const half = Number(order.total) / 2;
      const result = await pay(order, {
        paymentMode: "split_bill",
        splitStrategy: "equal",
        participants: [participant(half, { person_index: 1, bank_name: "mBOB", journal_number: "TXN1" }), participant(half, { person_index: 2 })],
        header: { phone_number: "17123456", journal_number: null, bank_name: null },
      });
      expect(result.ok && result.payment.participants_json).toHaveLength(2);
      expect(result.ok && result.payment).toMatchObject({ payment_mode: "split_bill", participant_count: 2 });
    });

    it("does not count dishes that were cancelled or held back as unserved", async () => {
      const order = await place([momo(1), suja(1)]);
      const sujaLine = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1 AND item_name = 'Suja'`, [order.id])).rows[0];
      const cancelled = await service.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, userId: USER_A, role: "restaurant-owner", lineId: sujaLine.id, reason: "Guest changed their mind" });
      expect(cancelled.ok).toBe(true);
      const kept = (await db.query(`SELECT id, menu_item_id, size_id FROM public.order_items WHERE order_id = $1 AND status <> 'cancelled'`, [order.id])).rows[0];
      await service.setLineStatus({ businessId: BIZ_A, orderId: order.id, role: "restaurant-owner", lineId: kept.id, menuItemId: kept.menu_item_id, sizeId: kept.size_id, status: "served" });
      const fresh = (await db.query(`SELECT total FROM public.orders WHERE id = $1`, [order.id])).rows[0];
      // the bill is now the momo alone
      expect(Number(fresh.total)).toBeLessThan(Number(order.total));
      expect(await pay({ id: order.id, total: Number(fresh.total) })).toMatchObject({ ok: true });
    });
  });

  // The dialog only disables its button; a stale dialog, another device or a direct call must be refused too.
  describe("an order with a dish that is not served", () => {
    for (const state of ["pending", "preparing", "ready"] as const) {
      it(`refuses it while a dish is ${state}, and changes nothing`, async () => {
        const order = await place([momo(2), suja(1)]);
        if (state !== "pending") await setAll(order.id, state);
        const session = await openSession();
        const result = await pay(order);
        expect(result).toMatchObject({ ok: false, code: "unserved", error: expect.stringMatching(/3 items not served yet/) });
        expect(await orderStatus(order.id)).toBe("pending");
        expect(await paymentCount()).toBe(0);
        expect((await sessionStatus(session)).status).toBe("open");
      });
    }

    it("counts only what is still unserved, and says 'item' for one", async () => {
      const order = await place([momo(1), suja(1)]);
      const [first] = (await db.query(`SELECT id, menu_item_id, size_id FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [order.id])).rows;
      await service.setLineStatus({ businessId: BIZ_A, orderId: order.id, role: "restaurant-owner", lineId: first.id, menuItemId: first.menu_item_id, sizeId: first.size_id, status: "served" });
      expect(await pay(order)).toMatchObject({ ok: false, error: expect.stringMatching(/^1 item not served yet\. Serve it first/) });
    });

    // The reproduction from the browser: the dialog was opened when everything was served, then another device
    // put a dish back to Ready. The total is unchanged, so only the service check can stop it.
    it("refuses a stale payment dialog after a served dish was put back to Ready", async () => {
      const order = await served([momo(1)]);
      await setAll(order.id, "ready");
      expect(await pay(order)).toMatchObject({ ok: false, code: "unserved" });
      expect(await orderStatus(order.id)).toBe("pending");
      expect(await paymentCount()).toBe(0);
      // serve it again and the very same payment goes through
      await setAll(order.id, "served");
      expect(await pay(order)).toMatchObject({ ok: true });
    });
  });

  describe("a bill that is not the one the dialog was worked out for", () => {
    it("refuses a stale dialog after a dish was added, saying what the bill is now", async () => {
      const order = await served([momo(1)]);
      const dialogTotal = Number(order.total);
      const added = await service.editStaffOrder({
        businessId: BIZ_A, userId: USER_A, orderId: order.id,
        audit: { actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null },
        requested: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }, { menu_item_id: SUJA, size_id: SUJA_R, quantity: 1 }],
        snapshots: new Map([[service.lineKey(SUJA, SUJA_R), snap(SUJA, SUJA_R, "Suja")]]),
        verifiedDemandKeys: new Set([service.lineKey(SUJA, SUJA_R)]),
        rates: { gstRate: 5, serviceChargeRate: 10 },
      });
      expect(added).toMatchObject({ ok: true });
      await setAll(order.id, "served");
      const result = await pay({ id: order.id, total: dialogTotal });
      expect(result).toMatchObject({ ok: false, code: "changed", error: expect.stringMatching(/^The bill is Nu\. 230\.00 now, not Nu\. 115\.00/) });
      expect(await orderStatus(order.id)).toBe("pending");
      expect(await paymentCount()).toBe(0);
    });

    it("refuses amounts that do not add up to the bill", async () => {
      const order = await served();
      expect(await pay(order, { participants: [participant(Number(order.total) - 10)] })).toMatchObject({ ok: false, code: "changed" });
      expect(await paymentCount()).toBe(0);
    });
  });

  describe("an order that is not open, or not there", () => {
    it("refuses a written-off order and leaves it written off", async () => {
      const order = await served();
      await db.query(`UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'owner' WHERE id = $1`, [order.id]);
      expect(await pay(order)).toMatchObject({ ok: false, error: "This order is not open for payment" });
      expect(await orderStatus(order.id)).toBe("written_off");
      expect(await paymentCount()).toBe(0);
    });

    it("refuses an order that does not exist, or that belongs to another restaurant", async () => {
      const order = await served();
      expect(await pay({ id: randomUUID(), total: 100 })).toMatchObject({ ok: false, code: "not_found" });
      expect(await pay(order, { businessId: BIZ_B })).toMatchObject({ ok: false, code: "not_found" });
      expect(await orderStatus(order.id)).toBe("pending");
      expect(await paymentCount()).toBe(0);
    });
  });

  describe("paying twice", () => {
    it("gives the same payment back to the same attempt, and records one payment", async () => {
      const order = await served();
      const first = await pay(order);
      const again = await pay(order);
      expect(first).toMatchObject({ ok: true, alreadyRecorded: false });
      expect(again).toMatchObject({ ok: true, alreadyRecorded: true });
      expect(again.ok && again.payment.id).toBe(first.ok && first.payment.id);
      expect(await paymentCount()).toBe(1);
      expect(await paymentAudits(order.id)).toHaveLength(1); // the repeat is not a second payment, so not a second record
    });

    it("the ids the dialog makes up do not make a repeat look like a different payment", async () => {
      const order = await served();
      await pay(order);
      expect(await pay(order, { participants: [participant(Number(order.total), { participant_id: "another-id" })] })).toMatchObject({ ok: true, alreadyRecorded: true });
    });

    it("refuses a different payment for an order that is already paid", async () => {
      const order = await served();
      await pay(order);
      const other = await pay(order, { participants: [participant(Number(order.total), { bank_name: "mBOB", journal_number: "TXN9" })] });
      expect(other).toMatchObject({ ok: false, error: "A different payment is already recorded for this order" });
      expect(await paymentCount()).toBe(1);
    });

    it("two clicks at the same moment record one payment and both end on its receipt", async () => {
      const order = await served();
      const results = await Promise.all([pay(order), pay(order), pay(order)]);
      expect(results.every((r) => r.ok)).toBe(true);
      expect(results.filter((r) => r.ok && !r.alreadyRecorded)).toHaveLength(1);
      expect(new Set(results.map((r) => r.ok && r.payment.id)).size).toBe(1);
      expect(await paymentCount()).toBe(1);
      expect(await orderStatus(order.id)).toBe("completed");
    });
  });

  // The earlier code saved the payment first and updated the order second, with a delete to undo it. A payment
  // row beside a pending order (left by a crash between the steps) blocked every retry.
  describe("a payment row left beside an unpaid order by the earlier code", () => {
    const leftover = async (order: { id: string; total: number }) =>
      db.query(
        `INSERT INTO public.payments (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count, participants_json, phone_number, bank_name)
         VALUES ($1, $2, 'pay_all', 'none', $3, 1, $4::jsonb, '17123456', 'Cash')`,
        [order.id, BIZ_A, Number(order.total), JSON.stringify([participant(Number(order.total))])],
      );

    it("is finished by the same payment instead of blocking it", async () => {
      const order = await served();
      await leftover(order);
      expect(await orderStatus(order.id)).toBe("pending");
      expect(await pay(order)).toMatchObject({ ok: true, alreadyRecorded: true });
      expect(await orderStatus(order.id)).toBe("completed");
      expect(await paymentCount()).toBe(1);
    });

    it("is not finished by a different payment, and not while a dish is unserved", async () => {
      const order = await served();
      await leftover(order);
      expect(await pay(order, { participants: [participant(Number(order.total), { bank_name: "mBOB", journal_number: "TXN9" })] })).toMatchObject({ ok: false, code: "different" });
      await setAll(order.id, "ready");
      expect(await pay(order)).toMatchObject({ ok: false, code: "unserved" });
      expect(await orderStatus(order.id)).toBe("pending");
    });
  });

  // A failure after any step undoes the steps before it: the payment, the order and the session commit together or not at all.
  describe("when a step fails", () => {
    it("after the payment was saved, the order is not paid and no payment is left", async () => {
      const order = await served();
      await inject("zz_boom_before", "orders", "BEFORE", "UPDATE OF payment_status");
      await expect(pay(order)).rejects.toThrow(/injected fault/);
      expect(await orderStatus(order.id)).toBe("pending");
      expect(await paymentCount()).toBe(0);
      expect(await paymentAudits(order.id)).toHaveLength(0);
    });

    it("after the order was marked paid, neither it nor the payment is kept", async () => {
      const order = await served();
      await inject("zz_boom_after", "orders", "AFTER", "UPDATE OF payment_status");
      await expect(pay(order)).rejects.toThrow(/injected fault/);
      expect(await orderStatus(order.id)).toBe("pending");
      expect(await paymentCount()).toBe(0);
    });

    it("when closing the table's session fails, the payment and the order are undone too", async () => {
      const order = await served();
      const session = await openSession();
      await inject("zz_boom_session", "table_sessions", "BEFORE", "UPDATE");
      await expect(pay(order)).rejects.toThrow(/injected fault/);
      expect(await orderStatus(order.id)).toBe("pending");
      expect(await paymentCount()).toBe(0);
      expect((await sessionStatus(session)).status).toBe("open");
    });

    it("when saving the payment itself fails, the order stays open", async () => {
      const order = await served();
      await inject("zz_boom_payment", "payments", "BEFORE", "INSERT");
      await expect(pay(order)).rejects.toThrow(/injected fault/);
      expect(await orderStatus(order.id)).toBe("pending");
      expect(await paymentCount()).toBe(0);
    });

    it("when the audit record cannot be written, the payment is not made", async () => {
      const order = await served();
      await expect(pay(order, { audit: { actorId: "not-a-uuid", actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null } })).rejects.toThrow(/refused/);
      expect(await orderStatus(order.id)).toBe("pending");
      expect(await paymentCount()).toBe(0);
    });

    it("leaves nothing that blocks the retry: once the fault is gone the same payment goes through", async () => {
      const order = await served();
      await inject("zz_boom_after", "orders", "AFTER", "UPDATE OF payment_status");
      await expect(pay(order)).rejects.toThrow();
      await db.query(`DROP TRIGGER zz_boom_after ON public.orders`);
      expect(await pay(order)).toMatchObject({ ok: true, alreadyRecorded: false });
      expect(await orderStatus(order.id)).toBe("completed");
      expect(await paymentCount()).toBe(1);
    });
  });

  // A payment and a change to the same order at the same moment: whichever gets the lock first, an order is never
  // completed with a dish that is not served, and never paid for an amount that is not its bill.
  describe("a new dish at the same moment as the payment", () => {
    it("never leaves a paid order with an unserved dish or a bill that was not paid", async () => {
      for (let round = 0; round < 6; round++) {
        await db.query(`TRUNCATE public.payments, public.order_items, public.order_submissions, public.orders CASCADE`);
        const order = await served([momo(1)]);
        const edit = service.editStaffOrder({ audit: ownerAudit(),
          businessId: BIZ_A, userId: USER_A, orderId: order.id,
          requested: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }, { menu_item_id: SUJA, size_id: SUJA_R, quantity: 1 }],
          snapshots: new Map([[service.lineKey(SUJA, SUJA_R), snap(SUJA, SUJA_R, "Suja")]]),
          verifiedDemandKeys: new Set([service.lineKey(SUJA, SUJA_R)]),
          rates: { gstRate: 5, serviceChargeRate: 10 },
        });
        const [, paid] = await Promise.all([edit, pay(order)]);
        const stored = (await db.query(`SELECT payment_status, total FROM public.orders WHERE id = $1`, [order.id])).rows[0];
        const lines = (await db.query(`SELECT status FROM public.order_items WHERE order_id = $1 AND status NOT IN ('held','cancelled')`, [order.id])).rows;
        const paidRows = (await db.query(`SELECT total_amount FROM public.payments`)).rows;
        if (stored.payment_status === "completed") {
          // the payment won: it was for the bill as it was, with every dish served, and the new dish never joined it
          expect(paid.ok).toBe(true);
          expect(lines.every((l) => l.status === "served")).toBe(true);
          expect(paidRows).toHaveLength(1);
          expect(Number(paidRows[0].total_amount)).toBeCloseTo(Number(stored.total), 2);
        } else {
          // the new dish won: the payment was refused and nothing was recorded
          expect(paid.ok).toBe(false);
          expect(paidRows).toHaveLength(0);
        }
      }
    });
  });
  // The dialog works the split out; the server must not take its word for it (audit F08, issue #118).
  describe("a split whose payers do not follow from the bill", () => {
    const KEY_MOMO = `${MOMO}::${MOMO_R}`;
    const KEY_SUJA = `${SUJA}::${SUJA_R}`;
    const item = (key: string, name: string, quantity: number, over: Record<string, unknown> = {}) => {
      const [menu_item_id, size_id] = key.split("::");
      return { selection_id: key, menu_item_id, size_id, item_name: name, size_name: "Regular", unit_price: 100, quantity, subtotal: 100 * quantity, ...over };
    };
    const split = (order: { total: number }, strategy: "equal" | "by_item" | "percentage", people: Array<Record<string, unknown>>) => ({
      paymentMode: "split_bill" as const,
      splitStrategy: strategy,
      participants: people.map((over, i) => participant(Number(over.amount), { person_index: i + 1, ...over })),
      header: { phone_number: "17123456", journal_number: null, bank_name: null },
    });
    const refusedAndUnchanged = async (orderId: string, result: Awaited<ReturnType<typeof pay>>, message: RegExp) => {
      expect(result).toMatchObject({ ok: false, code: "invalid", error: expect.stringMatching(message) });
      expect(await orderStatus(orderId)).toBe("pending");
      expect(await paymentCount()).toBe(0);
    };

    it("records a by-item split that gives every item to one payer, as the dialog sends it", async () => {
      const order = await served([momo(2), suja(1)]);
      const total = Number(order.total); // 300 + 5% + 10%
      const first = Math.round(total * (200 / 300) * 100) / 100;
      const result = await pay(order, split(order, "by_item", [
        { amount: first, selected_items: [item(KEY_MOMO, "Pork Momo", 2)] },
        { amount: Math.round((total - first) * 100) / 100, selected_items: [item(KEY_SUJA, "Suja", 1)] },
      ]));
      expect(result).toMatchObject({ ok: true });
      expect(await orderStatus(order.id)).toBe("completed");
    });

    it("refuses a by-item split that names a dish that is not on the bill", async () => {
      const order = await served([momo(2), suja(1)]);
      const total = Number(order.total);
      const forged = "99999999-0000-0000-0000-000000000009";
      const result = await pay(order, split(order, "by_item", [
        { amount: total / 2, selected_items: [item(KEY_MOMO, "Pork Momo", 2)] },
        { amount: total / 2, selected_items: [item(`${forged}::${SUJA_R}`, "Suja", 1)] },
      ]));
      await refusedAndUnchanged(order.id, result, /not all on this bill/);
    });

    it("refuses a by-item split that hands out more portions than were ordered, or leaves some with nobody", async () => {
      const order = await served([momo(2), suja(1)]);
      const total = Number(order.total);
      const over = await pay(order, split(order, "by_item", [
        { amount: total / 2, selected_items: [item(KEY_MOMO, "Pork Momo", 2)] },
        { amount: total / 2, selected_items: [item(KEY_MOMO, "Pork Momo", 1), item(KEY_SUJA, "Suja", 1)] },
      ]));
      await refusedAndUnchanged(order.id, over, /exactly one payer/);
      const short = await pay(order, split(order, "by_item", [
        { amount: total / 2, selected_items: [item(KEY_MOMO, "Pork Momo", 1)] },
        { amount: total / 2, selected_items: [item(KEY_SUJA, "Suja", 1)] },
      ]));
      await refusedAndUnchanged(order.id, short, /exactly one payer/);
    });

    it("refuses amounts that add up to the bill but do not follow the split", async () => {
      const order = await served([momo(2), suja(1)]);
      const total = Number(order.total);
      const equal = await pay(order, split(order, "equal", [{ amount: total - 1 }, { amount: 1 }]));
      await refusedAndUnchanged(order.id, equal, /do not match how the bill was split/);
      const percent = await pay(order, split(order, "percentage", [{ amount: total - 1, percentage: 50 }, { amount: 1, percentage: 50 }]));
      await refusedAndUnchanged(order.id, percent, /do not match how the bill was split/);
    });

    it("refuses percentages that do not total 100, and a mode and strategy that disagree", async () => {
      const order = await served([momo(2), suja(1)]);
      const total = Number(order.total);
      const percent = await pay(order, split(order, "percentage", [{ amount: total / 2, percentage: 30 }, { amount: total / 2, percentage: 30 }]));
      await refusedAndUnchanged(order.id, percent, /Percentages must total 100/);
      const mismatch = await pay(order, { paymentMode: "pay_all", splitStrategy: "equal" });
      await refusedAndUnchanged(order.id, mismatch, /cannot be split/);
    });

    it("refuses a by-item split of a bill where one dish has two prices, and still takes an equal split", async () => {
      // the same dish and size twice on one bill, the second at a new price
      const order = await place([momo(1), { ...momo(1), unit_price: 200 }, suja(1)]);
      await setAll(order.id, "served");
      const total = Number((await db.query(`SELECT total FROM public.orders WHERE id = $1`, [order.id])).rows[0].total);
      const result = await pay({ id: order.id, total }, split({ total }, "by_item", [
        { amount: 1, selected_items: [item(KEY_MOMO, "Pork Momo", 2)] },
        { amount: Math.round((total - 1) * 100) / 100, selected_items: [item(KEY_SUJA, "Suja", 1)] },
      ]));
      await refusedAndUnchanged(order.id, result, /two different prices, so it cannot be split by item/);
      const half = Math.round((total / 2) * 100) / 100;
      const equal = await pay({ id: order.id, total }, split({ total }, "equal", [{ amount: half }, { amount: Math.round((total - half) * 100) / 100 }]));
      expect(equal).toMatchObject({ ok: true });
    });

    it("does not need a phone number for cash", async () => {
      const order = await served();
      const result = await pay(order, { participants: [participant(Number(order.total), { phone_number: "" })], header: { phone_number: null, journal_number: null, bank_name: "Cash" } });
      expect(result).toMatchObject({ ok: true });
      expect((await db.query(`SELECT phone_number FROM public.payments`)).rows[0].phone_number).toBeNull();
    });
  });
});
