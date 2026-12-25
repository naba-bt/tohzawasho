import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { addDays, addMonths } from "@/lib/plans/days";
import { billingToday, effectivePlan, periodEnd, subscriptionState, type Subscription } from "@/lib/plans/state";

// Migration 066 (docs/plans/subscription-plans.md, section 12.2) against a REAL Postgres: what an existing and a new restaurant
// get, "today" and the month arithmetic being the same in SQL and in TypeScript, and the rules the tables enforce themselves.
// Installed the way production will be: everything before it, a restaurant already there, then 066. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const FILE = "066_subscriptions.sql";
const sqlOf = (file: string) => readFileSync(path.join(process.cwd(), "db", "local", file), "utf8");
const ADMIN = "99999999-0000-0000-0000-000000000001";

suite("subscriptions (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let existing = "";

  const one = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0];
  const newBusiness = async (): Promise<string> => {
    const user = randomUUID();
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [user, `${user}@example.test`]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login)
       VALUES ($1, 'Cafe', '17000000', 'restaurant-owner', 'approved', false)`,
      [user],
    );
    return (await one(`INSERT INTO public.business_information (user_id, business_type, location) VALUES ($1, 'cafe', 'Thimphu') RETURNING id`, [user])).id;
  };
  const DAY_COLUMNS = ["paid_until", "trial_ends_on", "pending_from"].map((c) => `to_char(${c}, 'YYYY-MM-DD') AS ${c}`).join(", ");
  const subscriptionOf = (business: string): Promise<Subscription> =>
    one(`SELECT plan, period, grace_days, pending_plan, pending_period, cancelled_at, ${DAY_COLUMNS} FROM public.subscriptions WHERE business_id = $1`, [business]);
  const goLive = (offset: number | null) =>
    db.query(`UPDATE public.billing_settings SET go_live_on = public.billing_today() + $1::int`, [offset]);

  /** Fails unless the database refuses the statement because of this constraint or index. */
  const refusedBy = async (constraint: string, run: () => Promise<unknown>) => {
    const error = await run().then(() => null, (e: { constraint?: string; message: string }) => e);
    expect(error, `expected ${constraint} to refuse it`).not.toBeNull();
    expect(error?.constraint ?? error?.message).toBe(constraint);
  };

  let nextNumber = 0;
  const invoice = async (business: string, over: Record<string, unknown> = {}): Promise<string> => {
    const row = {
      number: `TZS-2027-${String(++nextNumber).padStart(4, "0")}`, business_id: business, kind: "renewal", plan: "premium", period: "monthly",
      covers_from: "2027-03-15", covers_to: "2027-04-14", continues_period: true, priced_paid_until: "2027-03-14",
      amount: 1480, credit: 0, total: 1480, due_on: "2027-03-14", ...over,
    };
    const keys = Object.keys(row);
    return (await one(
      `INSERT INTO public.subscription_invoices (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
      Object.values(row),
    )).id;
  };
  const payment = async (invoiceId: string, over: Record<string, unknown> = {}): Promise<string> => {
    const row = {
      invoice_id: invoiceId, paid_on: "2027-03-12", method: "mBOB", journal_number: "1234567", amount: 1480,
      previous_paid_until: "2027-03-14", previous_plan: "premium", previous_period: "monthly", recorded_by: ADMIN, ...over,
    };
    const keys = Object.keys(row);
    return (await one(
      `INSERT INTO public.subscription_payments (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
      Object.values(row),
    )).id;
  };

  beforeAll(async () => {
    dbName = `tzs_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    // Not UTC and not Bhutan: a rule that leans on the session's time zone fails here.
    db = new pg.Client({ connectionString: url.toString(), options: "-c timezone=Pacific/Auckland" });
    await db.connect();
    const files = readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files.filter((f) => f < FILE)) await db.query(sqlOf(file));
    existing = await newBusiness();
    for (const file of files.filter((f) => f >= FILE)) await db.query(sqlOf(file));
  }, 120_000);

  afterAll(async () => {
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  }, 30_000);

  beforeEach(async () => {
    await goLive(null);
  });

  const UNTOUCHED = {
    plan: "premium", period: "monthly", paid_until: "2099-12-31", trial_ends_on: null, grace_days: 7,
    pending_plan: null, pending_period: null, pending_from: null, cancelled_at: null,
  };

  describe("what a restaurant gets", () => {
    it("one that existed before: Premium until 2099 and no trial", async () => {
      expect(await subscriptionOf(existing)).toEqual(UNTOUCHED);
    });

    it("a new one, before the go-live day is set or reached: the same", async () => {
      expect(await subscriptionOf(await newBusiness())).toEqual(UNTOUCHED);
      await goLive(1);
      expect(await subscriptionOf(await newBusiness())).toEqual(UNTOUCHED);
    });

    it("a new one, on the go-live day and after it: a 2-month trial of Premium", async () => {
      for (const offset of [0, -40]) {
        await goLive(offset);
        const today = (await one(`SELECT to_char(public.billing_today(), 'YYYY-MM-DD') AS d`)).d;
        const lastDay = addDays(addMonths(today, 2), -1);
        const row = await subscriptionOf(await newBusiness());
        expect(row).toEqual({ ...UNTOUCHED, paid_until: lastDay, trial_ends_on: lastDay });
        expect(subscriptionState(row, today)).toBe("trial");
        expect(effectivePlan(row, today)).toBe("premium");
      }
    });

    it("running the file again changes no subscription and no go-live day, and fills a gap", async () => {
      const moved = await newBusiness();
      const gap = await newBusiness();
      await db.query(`UPDATE public.subscriptions SET plan = 'basic', paid_until = '2027-03-14' WHERE business_id = $1`, [moved]);
      await db.query(`DELETE FROM public.subscriptions WHERE business_id = $1`, [gap]);
      await db.query(`UPDATE public.billing_settings SET go_live_on = '2027-02-01'`);
      await db.query(sqlOf(FILE));
      expect(await subscriptionOf(moved)).toMatchObject({ plan: "basic", paid_until: "2027-03-14" });
      expect(await subscriptionOf(gap)).toEqual(UNTOUCHED);
      expect(await one(`SELECT to_char(go_live_on, 'YYYY-MM-DD') AS d, count(*) OVER ()::int AS n FROM public.billing_settings`)).toEqual({ d: "2027-02-01", n: 1 });
      // ...and still only one subscription for a new restaurant (the trigger is not there twice).
      const again = await newBusiness();
      expect((await one(`SELECT count(*)::int AS n FROM public.subscriptions WHERE business_id = $1`, [again])).n).toBe(1);
    });

    it("keeps one row of settings", async () => {
      await refusedBy("billing_settings_pkey", () => db.query(`INSERT INTO public.billing_settings (go_live_on) VALUES ('2027-01-01')`));
      await refusedBy("billing_settings_only_row_check", () => db.query(`INSERT INTO public.billing_settings (only_row) VALUES (false)`));
    });
  });

  describe("the database and the app agree", () => {
    it("on today: around 04:00 in Bhutan, at the end of a month and of a year", async () => {
      const days = ["2027-03-15", "2027-03-01", "2028-02-29", "2028-03-01", "2027-12-31", "2028-01-01"];
      for (const day of days) {
        for (const time of ["00:00:00", "03:59:00", "03:59:59", "04:00:00", "05:59:59", "06:00:00", "23:59:59"]) {
          const moment = new Date(`${day}T${time}+06:00`);
          const { d } = await one(`SELECT to_char(public.billing_today($1::timestamptz), 'YYYY-MM-DD') AS d`, [moment.toISOString()]);
          expect(billingToday(moment), `${day} ${time}`).toBe(d);
          expect(d).toBe(time < "04:00:00" ? addDays(day, -1) : day);
        }
      }
    });

    it("on where every period ends, for each start day across a leap year", async () => {
      const { rows } = await db.query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS start, to_char(d + interval '1 month' - interval '1 day', 'YYYY-MM-DD') AS monthly,
                to_char(d + interval '1 year' - interval '1 day', 'YYYY-MM-DD') AS yearly
           FROM generate_series('2027-01-01'::date, '2029-03-01'::date, interval '1 day') AS d`,
      );
      expect(rows.length).toBeGreaterThan(700);
      expect(rows.map((r) => ({ start: r.start, monthly: periodEnd(r.start, "monthly"), yearly: periodEnd(r.start, "yearly") }))).toEqual(rows);
    });
  });

  describe("what the tables refuse", () => {
    let biz = "";
    beforeEach(async () => {
      biz = await newBusiness();
    });

    it("an unknown plan or period, and a start day with nothing pending", async () => {
      const set = (sql: string) => () => db.query(`UPDATE public.subscriptions SET ${sql} WHERE business_id = $1`, [biz]);
      await refusedBy("subscriptions_plan_check", set(`plan = 'gold'`));
      await refusedBy("subscriptions_period_check", set(`period = 'weekly'`));
      await refusedBy("subscriptions_pending_plan_check", set(`pending_plan = 'gold'`));
      await refusedBy("subscriptions_pending_period_check", set(`pending_period = 'weekly'`));
      await refusedBy("subscriptions_pending_from_check", set(`pending_from = '2027-03-15'`));
      await set(`pending_from = '2027-03-15', pending_plan = 'basic'`)();
      await set(`pending_from = '2027-03-15', pending_plan = NULL, pending_period = 'yearly'`)();
      await refusedBy("subscriptions_pending_from_check", set(`pending_period = NULL`));
    });

    it("an invoice for nothing (except a correction), one that does not add up, and one that ends before it starts", async () => {
      await refusedBy("subscription_invoices_free_check", () => invoice(biz, { kind: "upgrade", amount: 480, credit: 480, total: 0 }));
      await refusedBy("subscription_invoices_free_check", () => invoice(biz, { kind: "correction", amount: 480, credit: 580, total: -100 }));
      await refusedBy("subscription_invoices_total_check", () => invoice(biz, { amount: 1480, credit: 100, total: 1480 }));
      await refusedBy("subscription_invoices_covers_check", () => invoice(biz, { covers_to: "2027-03-14" }));
      await refusedBy("subscription_invoices_number_check", () => invoice(biz, { number: "INV-1" }));
      await invoice(biz, { kind: "correction", amount: 0, total: 0 });
      await invoice(biz, { kind: "upgrade", amount: 14960, credit: 240, total: 14720 });
    });

    it("the same number twice", async () => {
      await invoice(biz, { number: "TZS-2030-0001" });
      await refusedBy("subscription_invoices_number_key", () => invoice(biz, { number: "TZS-2030-0001", kind: "upgrade" }));
    });

    it("a second open renewal, counting the first one after a trial, until the open one is void", async () => {
      const open = await invoice(biz, { kind: "trial_end" });
      await refusedBy("subscription_invoices_one_open_renewal", () => invoice(biz));
      await invoice(biz, { kind: "upgrade", amount: 1000, total: 1000 }); // an upgrade is not a renewal
      await invoice(await newBusiness()); // nor is another restaurant's
      await refusedBy("subscription_invoices_void_check", () =>
        db.query(`UPDATE public.subscription_invoices SET status = 'void', voided_at = now(), void_reason = ' ' WHERE id = $1`, [open]));
      await db.query(`UPDATE public.subscription_invoices SET status = 'void', voided_at = now(), voided_by = $2, void_reason = 'replaced' WHERE id = $1`, [open, ADMIN]);
      await invoice(biz);
    });

    it("a second live payment for an invoice; a reversed one lets it be paid again", async () => {
      const inv = await invoice(biz);
      const first = await payment(inv);
      await refusedBy("subscription_payments_one_live", () => payment(inv));
      await refusedBy("subscription_payments_reversal_check", () => db.query(`UPDATE public.subscription_payments SET reversed_at = now() WHERE id = $1`, [first]));
      await db.query(`UPDATE public.subscription_payments SET reversed_at = now(), reversed_by = $2, reversal_reason = 'wrong restaurant' WHERE id = $1`, [first, ADMIN]);
      await payment(inv);
      await refusedBy("subscription_payments_one_live", () => payment(inv));
    });

    it("a payment of nothing, by an unknown method, or without a journal number unless it is cash", async () => {
      const inv = await invoice(biz);
      await refusedBy("subscription_payments_amount_check", () => payment(inv, { amount: 0 }));
      await refusedBy("subscription_payments_method_check", () => payment(inv, { method: "PayPal" }));
      for (const journal_number of [null, "  "]) await refusedBy("subscription_payments_journal_check", () => payment(inv, { journal_number }));
      await payment(inv, { method: "Cash", journal_number: null });
    });

    it("an extension of no days or without a reason; one that brings the date back is allowed", async () => {
      const extend = (days: number, reason: string) => () =>
        db.query(
          `INSERT INTO public.subscription_extensions (business_id, days, reason, previous_paid_until, extended_by) VALUES ($1, $2, $3, '2099-12-31', $4)`,
          [biz, days, reason, ADMIN],
        );
      await refusedBy("subscription_extensions_days_check", extend(0, "existing customer"));
      await refusedBy("subscription_extensions_reason_check", extend(10, " "));
      await extend(10, "outage on 3 March")();
      await extend(-26_000, "existing customer")();
    });

    it("the same notice twice, without mixing up periods, invoices and payments", async () => {
      const notice = (row: Record<string, unknown>) => async () => {
        const keys = Object.keys(row);
        const { rowCount } = await db.query(
          `INSERT INTO public.billing_notices (business_id, ${keys.join(", ")}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")}) ON CONFLICT DO NOTHING`,
          [biz, ...Object.values(row)],
        );
        return rowCount;
      };
      const inv = await invoice(biz);
      const pay = await payment(inv);
      const upgrade = await payment(await invoice(biz, { kind: "upgrade", amount: 1000, total: 1000 }), { amount: 1000 });
      const dueSoon = notice({ kind: "due_soon", for_paid_until: "2027-03-14" });
      expect([await dueSoon(), await dueSoon()]).toEqual([1, 0]);
      expect(await notice({ kind: "plan_ended", for_paid_until: "2027-03-14" })()).toBe(1);
      expect(await notice({ kind: "due_soon", for_paid_until: "2027-04-14" })()).toBe(1);
      const issued = notice({ kind: "invoice_issued", invoice_id: inv });
      expect([await issued(), await issued()]).toEqual([1, 0]);
      // Two payments that leave paid_until where it was each get their own.
      const received = notice({ kind: "payment_received", payment_id: pay });
      expect([await received(), await received(), await notice({ kind: "payment_received", payment_id: upgrade })()]).toEqual([1, 0, 1]);
      // Not a reminder: cancelled, undone and cancelled again in one period is two notices.
      const cancelled = notice({ kind: "cancelled", for_paid_until: "2027-03-14" });
      expect([await cancelled(), await cancelled()]).toEqual([1, 1]);
      await refusedBy("billing_notices_subject_check", notice({ kind: "payment_received", payment_id: pay, for_paid_until: "2027-03-14" }));
      await refusedBy("billing_notices_subject_check", notice({ kind: "payment_received", invoice_id: inv }));
      await refusedBy("billing_notices_subject_check", notice({ kind: "due_soon" }));
    });

    it("deleting a restaurant that has an invoice; without one its subscription goes with it", async () => {
      await db.query(`DELETE FROM public.business_information WHERE id = $1`, [biz]);
      expect(await subscriptionOf(biz)).toBeUndefined();
      const invoiced = await newBusiness();
      await invoice(invoiced);
      await refusedBy("subscription_invoices_business_id_fkey", () => db.query(`DELETE FROM public.business_information WHERE id = $1`, [invoiced]));
    });
  });
});
