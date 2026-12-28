import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
import type { Day } from "@/lib/plans/days";
import type { ShownInvoice } from "@/lib/plans/invoicing";
import { PLAN_PRICES } from "@/lib/plans/prices";
import { planAccess, type Subscription } from "@/lib/plans/state";

// Invoices, payments, reversals and end dates against a REAL Postgres (docs/plans/subscription-plans.md, 6, 7 and 15). The rules
// themselves are tested without a database in plan-invoicing.test.ts; here it is what is stored, what is refused, what happens
// twice at once, and that a refusal leaves nothing behind. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": "198.51.100.9", "user-agent": "vitest-ua" }),
}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/cache", () => ({ ...cache, unstable_cache: (fn: () => Promise<unknown>) => fn }));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn(), subscribe: vi.fn(), broadcast: vi.fn() }));

const SUPER = "11111111-0000-4000-8000-000000000001";
const PLATFORM = "11111111-0000-4000-8000-000000000002";
const OWNER = "11111111-0000-4000-8000-0000000000a1";
const WAITER = "11111111-0000-4000-8000-0000000000a4";
const OWNER_B = "11111111-0000-4000-8000-0000000000b1";
const BIZ = "22222222-0000-4000-8000-00000000000a";
const BIZ_B = "22222222-0000-4000-8000-00000000000b";
const AUDIT: AuditContext = { actorId: SUPER, actorRole: "super-admin", actorLabel: "super@example.test", businessId: null, requestId: null, ip: null, userAgent: null };

suite("subscription invoices and payments (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let billing: typeof import("@/lib/plans/billing");
  let read: typeof import("@/lib/plans/billing-read");
  let actions: typeof import("@/lib/actions/billing/actions");
  let mine: typeof import("@/lib/actions/subscription/actions");
  let session: typeof import("@/lib/auth/session");

  beforeAll(async () => {
    dbName = `tzs_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.query(`ALTER DATABASE ${dbName} SET timezone TO 'UTC'`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env.DATABASE_URL = url.toString();
    db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const files = readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
    billing = await import("@/lib/plans/billing");
    read = await import("@/lib/plans/billing-read");
    actions = await import("@/lib/actions/billing/actions");
    mine = await import("@/lib/actions/subscription/actions");
    session = await import("@/lib/auth/session");
    const dbModule = await import("@/lib/db");
    closePool = () => dbModule.pool.end();
  }, 180_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  }, 30_000);

  const addUser = async (id: string, email: string, role: string, name = "Cafe A", employer: string | null = null) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [id, email]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id)
       VALUES ($1, $2, '17000000', $3, 'approved', false, $4)`,
      [id, name, role, employer],
    );
  };

  beforeEach(async () => {
    vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "true");
    jar.clear();
    cache.revalidateTag.mockClear();
    AUDIT.requestId = randomUUID(); // audit_log cannot be emptied, so each test finds its own events by this
    await db.query(
      `TRUNCATE public.subscription_payments, public.subscription_invoices, public.subscription_extensions, public.invoice_counters,
                public.sessions, public.business_information, public.user_profiles, public.users CASCADE`,
    );
    await addUser(SUPER, "super@example.test", "super-admin");
    await addUser(PLATFORM, "platform@example.test", "platform-admin");
    await addUser(OWNER, "owner@example.test", "restaurant-owner");
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner", "Bakery B");
    await db.query(
      `INSERT INTO public.business_information (id, user_id, business_type, location) VALUES ($1, $2, 'cafe', 'Thimphu'), ($3, $4, 'cafe', 'Paro')`,
      [BIZ, OWNER, BIZ_B, OWNER_B],
    );
    await addUser(WAITER, "karma@tzs.internal", "waiter", "Cafe A", BIZ);
    await subscription({});
  });
  afterEach(() => vi.unstubAllEnvs());

  // --- helpers ----------------------------------------------------------------------------------------------------------

  const COLUMNS = ["plan", "period", "paid_until", "trial_ends_on", "pending_plan", "pending_period", "pending_from", "cancelled_at", "basic_since", "renewal_day"] as const;
  type Row = Record<(typeof COLUMNS)[number], string | number | null>;
  const START: Row = {
    plan: "premium", period: "monthly", paid_until: "2027-03-14", trial_ends_on: null, pending_plan: null, pending_period: null,
    pending_from: null, cancelled_at: null, basic_since: null, renewal_day: null,
  };
  /** Puts the restaurant on Premium, paid to 14 March 2027, but for what `over` says. */
  const subscription = (over: Partial<Row>, business = BIZ) => {
    const row = { ...START, ...over };
    return db.query(`UPDATE public.subscriptions SET ${COLUMNS.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE business_id = $1`, [business, ...COLUMNS.map((c) => row[c])]);
  };
  const stored = async (business = BIZ): Promise<Row> =>
    (await db.query(
      `SELECT plan, period, to_char(paid_until, 'YYYY-MM-DD') AS paid_until, to_char(trial_ends_on, 'YYYY-MM-DD') AS trial_ends_on, pending_plan,
              pending_period, to_char(pending_from, 'YYYY-MM-DD') AS pending_from, cancelled_at, basic_since, renewal_day
         FROM public.subscriptions WHERE business_id = $1`,
      [business],
    )).rows[0];

  /** Noon in Bhutan. */
  const at = (day: Day) => new Date(`${day}T06:00:00Z`);
  interface InvoiceRow { id: string; number: string; kind: string; plan: string; total: string; status: string; void_reason: string | null; covers_from: string; covers_to: string }
  /** In the order they were issued. */
  const invoices = async (business = BIZ) =>
    (await db.query<InvoiceRow>(
      `SELECT id, number, kind, plan, total, status, void_reason, to_char(covers_from, 'YYYY-MM-DD') AS covers_from, to_char(covers_to, 'YYYY-MM-DD') AS covers_to
         FROM public.subscription_invoices WHERE business_id = $1 ORDER BY number`,
      [business],
    )).rows;
  const latest = async (business = BIZ) => (await invoices(business)).at(-1)!;
  /** "renewal basic 480 unpaid", and so on. */
  const list = async (business = BIZ) => (await invoices(business)).map((i) => `${i.kind} ${i.plan} ${Number(i.total)} ${i.status}`);
  const paymentOf = async (invoiceId: string): Promise<string> =>
    (await db.query(`SELECT id FROM public.subscription_payments WHERE invoice_id = $1 AND reversed_at IS NULL`, [invoiceId])).rows[0].id;
  const events = async () => (await db.query<{ action: string }>(`SELECT action FROM public.audit_log WHERE request_id = $1`, [AUDIT.requestId])).rows.map((r) => r.action);
  /** Everything a change may write, to show that a refused one wrote nothing. */
  const everything = async () => ({
    row: await stored(),
    invoices: await invoices(),
    payments: (await db.query(`SELECT id, reversed_at FROM public.subscription_payments ORDER BY id`)).rows,
    events: (await events()).length,
  });

  const money = (amount: number, paidOn: Day = "2027-03-09") => ({ paidOn, method: "mBOB", journalNumber: "998877", amount, note: null });
  /** What the page shows, which is what a confirmation sends back. */
  const page = async (now: Date, business = BIZ) => (await read.getRestaurantBilling(business, now))!;
  const shownRenewal = async (now: Date, business = BIZ): Promise<ShownInvoice> => (await page(now, business)).offers.renewal!;
  const shownReplacement = async (invoiceId: string, now: Date): Promise<ShownInvoice> => {
    const quote = (await page(now)).invoices.find((i) => i.id === invoiceId)?.quote;
    return quote && !quote.ok && quote.replacement ? quote.replacement : ANY;
  };
  /** For a request that is refused before anybody looks at what was shown. */
  const ANY: ShownInvoice = { plan: "premium", period: "monthly", covers_from: "2027-03-15", covers_to: "2027-04-14", total: 1480 };
  const CHANGED = (now: string) => `This has changed. The invoice would now be for ${now}. Close this and look again.`;
  const issueRenewal = async (on: Day, business = BIZ) => {
    expect(await billing.issueRenewal({ businessId: business, shown: await shownRenewal(at(on), business) }, AUDIT, at(on))).toMatchObject({ ok: true });
    return latest(business);
  };
  const issueUpgrade = async (on: Day, total: number, newPeriod: "monthly" | "yearly" | null = null) => {
    const { offers } = await page(at(on));
    const shown = (newPeriod ? offers.upgradeToNewPeriod : offers.upgrade)!;
    expect(shown.total).toBe(total);
    expect(await billing.issueUpgrade({ businessId: BIZ, newPeriod, shown }, AUDIT, at(on))).toMatchObject({ ok: true });
    return (await invoices()).filter((i) => i.kind === "upgrade").at(-1)!;
  };
  const pay = async (invoice: { id: string; total: string }, on: Day) =>
    expect(await billing.recordPayment({ invoiceId: invoice.id, payment: money(Number(invoice.total), on) }, AUDIT, at(on))).toMatchObject({ ok: true });
  const reverse = (paymentId: string, on: Day) => billing.reversePayment({ paymentId, reason: "Wrong restaurant" }, AUDIT, at(on));
  /** The refusal, after checking that it changed nothing. */
  const errorOf = async (run: () => Promise<{ ok: boolean; error?: string }>) => {
    const before = await everything();
    const result = await run();
    expect(result.ok).toBe(false);
    expect(await everything()).toEqual(before);
    return result.error;
  };
  const waiterSignedIn = () => db.query(`INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, 'waiter', now() + interval '1 day')`, [WAITER]);
  const signedIn = async () => (await db.query<{ token_hash: string }>(`SELECT token_hash FROM public.sessions ORDER BY token_hash`)).rows.map((r) => r.token_hash);

  // --- invoices -----------------------------------------------------------------------------------------------------------

  describe("numbers", () => {
    it("count up across restaurants and start again each year, by the billing day", async () => {
      await subscription({ paid_until: "2027-12-31" });
      await subscription({ paid_until: "2027-12-31" }, BIZ_B);
      expect((await issueRenewal("2027-12-28")).number).toBe("TZS-2027-0001");
      // 02:00 on 1 January in Bhutan still belongs to the evening before.
      const newYear = new Date("2027-12-31T20:00:00Z");
      await billing.issueRenewal({ businessId: BIZ_B, shown: await shownRenewal(newYear, BIZ_B) }, AUDIT, newYear);
      await billing.issueCorrection({ businessId: BIZ_B, amount: 50, description: "Printed QR cards" }, AUDIT, new Date("2027-12-31T22:00:00Z"));
      expect((await invoices(BIZ_B)).map((i) => i.number)).toEqual(["TZS-2027-0002", "TZS-2028-0001"]);
    });

    it("have no gap after a change that failed half-way", async () => {
      await issueRenewal("2027-03-08");
      const correction = (description: string) => billing.issueCorrection({ businessId: BIZ, amount: 50, description }, AUDIT, at("2027-03-08"));
      await expect(correction("x".repeat(300))).rejects.toThrow(); // too long for the table: refused after the number was taken
      await correction("Printed QR cards");
      expect((await invoices()).map((i) => i.number)).toEqual(["TZS-2027-0001", "TZS-2027-0002"]);
    });

    it("are never given twice when many are issued at once", async () => {
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) => billing.issueCorrection({ businessId: i % 2 ? BIZ : BIZ_B, amount: 10, description: `Item ${i}` }, AUDIT, at("2027-03-08"))),
      );
      expect(results.map((r) => (r.ok ? r.number : r.error)).sort()).toEqual(Array.from({ length: 8 }, (_, i) => `TZS-2027-000${i + 1}`));
    });
  });

  describe("issuing", () => {
    it("one renewal at a time, for what was chosen", async () => {
      await subscription({ pending_plan: "basic" });
      const invoice = await issueRenewal("2027-03-01");
      expect(invoice).toMatchObject({ kind: "renewal", plan: "basic", covers_from: "2027-03-15", covers_to: "2027-04-14" });
      expect(await errorOf(() => billing.issueRenewal({ businessId: BIZ, shown: ANY }, AUDIT, at("2027-03-01")))).toBe(`${invoice.number} is still open. Record its payment, or cancel it first.`);
      expect(await billing.voidInvoice({ invoiceId: invoice.id, reason: "Typing mistake" }, AUDIT, at("2027-03-01"))).toMatchObject({ ok: true });
      await issueRenewal("2027-03-01");
      expect(await list()).toEqual(["renewal basic 480 void", "renewal basic 480 unpaid"]);
      expect((await stored()).pending_from).toBeNull();
    });

    it("only what was confirmed: refused when somebody chose another plan or moved the dates in between", async () => {
      await subscription({ plan: "basic" });
      const now = at("2027-03-01");
      const shown = await shownRenewal(now);
      expect(shown).toMatchObject({ plan: "basic", covers_from: "2027-03-15", total: 480 });
      const confirm = () => billing.issueRenewal({ businessId: BIZ, shown }, AUDIT, now);

      await billing.chooseNext({ businessId: BIZ, plan: "premium", period: "monthly" }, AUDIT, now);
      expect(await errorOf(confirm)).toBe(CHANGED("Premium, monthly, 15 Mar 2027 to 14 Apr 2027: Nu. 1,480.00"));
      await billing.chooseNext({ businessId: BIZ, plan: "basic", period: "yearly" }, AUDIT, now);
      expect(await errorOf(confirm)).toBe(CHANGED("Basic, yearly, 15 Mar 2027 to 14 Mar 2028: Nu. 4,890.00"));

      // The same plan at the same price, for other days.
      await billing.chooseNext({ businessId: BIZ, plan: "basic", period: "monthly" }, AUDIT, now);
      await billing.changeEndDate({ businessId: BIZ, paidUntil: "2027-03-20", reason: "Days given", received: null }, AUDIT, now);
      expect(await errorOf(confirm)).toBe(CHANGED("Basic, monthly, 21 Mar 2027 to 20 Apr 2027: Nu. 480.00"));

      expect(await issueRenewal("2027-03-01")).toMatchObject({ plan: "basic", covers_from: "2027-03-21", covers_to: "2027-04-20" });
      expect(await list()).toEqual(["renewal basic 480 unpaid"]);
    });

    it("nothing for a restaurant without an end date, or for one that does not exist", async () => {
      await subscription({ paid_until: "2099-12-31" });
      const on = at("2027-03-01");
      for (const run of [
        () => billing.issueRenewal({ businessId: BIZ, shown: ANY }, AUDIT, on),
        () => billing.issueUpgrade({ businessId: BIZ, newPeriod: null, shown: ANY }, AUDIT, on),
        () => billing.chooseNext({ businessId: BIZ, plan: "basic", period: "monthly" }, AUDIT, on),
      ]) expect(await errorOf(run)).toBe("This restaurant has no end date yet. Set one first.");
      expect(await errorOf(() => billing.issueRenewal({ businessId: randomUUID(), shown: ANY }, AUDIT))).toBe("Restaurant not found");
      expect(await errorOf(() => billing.voidInvoice({ invoiceId: randomUUID(), reason: "x" }, AUDIT))).toBe("Invoice not found");
      expect(await errorOf(() => billing.reversePayment({ paymentId: randomUUID(), reason: "x" }, AUDIT))).toBe("Payment not found");
      expect(await errorOf(() => billing.reverseEndDate({ extensionId: randomUUID(), reason: "x" }, AUDIT))).toBe("Change not found");
    });

    it("a correction is paid without touching the subscription, and cannot be cancelled once paid", async () => {
      expect(await billing.issueCorrection({ businessId: BIZ, amount: 250.5, description: "Printed QR cards" }, AUDIT, at("2027-03-01"))).toMatchObject({ ok: true });
      const correction = await latest();
      await pay(correction, "2027-03-02");
      expect(await stored()).toEqual(START);
      expect(await errorOf(() => billing.voidInvoice({ invoiceId: correction.id, reason: "x" }, AUDIT))).toBe(`${correction.number} is already paid`);
      expect((await events()).sort()).toEqual(["subscription.invoice.issue", "subscription.payment.record"]);
    });
  });

  // --- payments -----------------------------------------------------------------------------------------------------------

  describe("recording a payment", () => {
    it("adds the days, once, and writes down who, what and when", async () => {
      const invoice = await issueRenewal("2027-03-08");
      await pay(invoice, "2027-03-09");
      expect(await stored()).toEqual({ ...START, paid_until: "2027-04-14" });
      expect(await list()).toEqual(["renewal premium 1480 paid"]);
      expect(await errorOf(() => billing.recordPayment({ invoiceId: invoice.id, payment: money(1480) }, AUDIT, at("2027-03-09")))).toBe(`${invoice.number} is already paid`);
      const { rows } = await db.query(`SELECT to_jsonb(a) AS event FROM public.audit_log a WHERE action = 'subscription.payment.record' AND request_id = $1`, [AUDIT.requestId]);
      expect(rows).toHaveLength(1);
      expect(rows[0].event).toMatchObject({ actor_id: SUPER, business_id: BIZ, changes: { paid_until: { from: "2027-03-14", to: "2027-04-14" } } });
      expect(JSON.stringify(rows[0].event)).toContain(invoice.number);
    });

    it("at the same moment three times: one wins", async () => {
      const invoice = await issueRenewal("2027-03-08");
      const results = await Promise.all([1, 2, 3].map(() => billing.recordPayment({ invoiceId: invoice.id, payment: money(1480) }, AUDIT, at("2027-03-09"))));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect((await stored()).paid_until).toBe("2027-04-14");
    });

    it("takes only the full amount, and notes what was too much", async () => {
      const invoice = await issueRenewal("2027-03-08");
      const record = (amount: number) => billing.recordPayment({ invoiceId: invoice.id, payment: { ...money(amount), note: "By phone." } }, AUDIT, at("2027-03-09"));
      expect(await errorOf(() => record(1000))).toBe("Only the full Nu. 1,480.00 can be recorded. Nu. 480.00 is missing.");
      expect(await record(1500)).toMatchObject({ ok: true });
      const { rows } = await db.query(`SELECT amount, note FROM public.subscription_payments`);
      expect(rows.map((r) => [Number(r.amount), r.note])).toEqual([[1480, "By phone. Received Nu. 1,500.00, which is Nu. 20.00 too much. To be returned."]]);
    });

    it("a renewal for Basic, early: nothing changes for the staff until its first day", async () => {
      await waiterSignedIn();
      await subscription({ pending_plan: "basic" });
      await pay(await issueRenewal("2027-03-08"), "2027-03-09");
      expect(await stored()).toMatchObject({ plan: "premium", pending_plan: "basic", pending_from: "2027-03-15", paid_until: "2027-04-14" });
      expect(await signedIn()).toEqual(["waiter"]);
      expect(await events()).not.toContain("subscription.plan.change");
    });

    it("a renewal for Basic, in the days of grace: Basic at once, the staff signed out, and the open bills can be settled", async () => {
      await waiterSignedIn();
      await db.query(`INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, 'owner', now() + interval '1 day')`, [OWNER]);
      await subscription({ pending_plan: "basic" });
      await pay(await issueRenewal("2027-03-08"), "2027-03-18");
      expect(await stored()).toMatchObject({ plan: "basic", pending_plan: null, pending_from: null, paid_until: "2027-04-14" });
      expect(planAccess({ ...(await stored()), grace_days: 7 } as Subscription, at("2027-03-19"))).toEqual({ plan: "basic", settleBefore: at("2027-03-18").toISOString() });
      expect(await signedIn()).toEqual(["owner"]);
      expect(await events()).toContain("subscription.plan.change");
    });

    it("signs nobody out while the plans are switched off", async () => {
      vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "false");
      await waiterSignedIn();
      await subscription({ pending_plan: "basic" });
      await pay(await issueRenewal("2027-03-08"), "2027-03-18");
      expect((await stored()).plan).toBe("basic");
      expect(await signedIn()).toEqual(["waiter"]);
    });

    it("says so when the restaurant's account is held by something else", async () => {
      const invoice = await issueRenewal("2027-03-08");
      await db.query("BEGIN");
      await db.query(`SELECT 1 FROM public.subscriptions WHERE business_id = $1 FOR UPDATE`, [BIZ]);
      try {
        const result = await billing.recordPayment({ invoiceId: invoice.id, payment: money(1480) }, AUDIT, at("2027-03-09"));
        expect(result).toEqual({ ok: false, error: "This restaurant's account is busy. Please try again." });
      } finally {
        await db.query("ROLLBACK");
      }
    }, 20_000);
  });

  // --- upgrades ---------------------------------------------------------------------------------------------------------

  describe("an upgrade", () => {
    const FEW_DAYS = Math.round((1000 * 12) / 28); // 3 to 14 March, of the 28 days from 15 February
    beforeEach(() => subscription({ plan: "basic" }));

    it("order A: replaces the renewal that waits by a Premium one, so both can be paid", async () => {
      await issueRenewal("2027-03-02");
      const upgrade = await issueUpgrade("2027-03-03", FEW_DAYS);
      expect(await list()).toEqual(["renewal basic 480 void", `upgrade premium ${FEW_DAYS} unpaid`, "renewal premium 1480 unpaid"]);
      expect((await stored()).plan).toBe("basic");
      await pay(upgrade, "2027-03-10");
      expect(await stored()).toEqual(START);
      await pay(await latest(), "2027-03-12");
      expect(await stored()).toEqual({ ...START, paid_until: "2027-04-14" });
    });

    it("cancelled again: the renewal goes back to Basic", async () => {
      await issueRenewal("2027-03-02");
      const upgrade = await issueUpgrade("2027-03-03", FEW_DAYS);
      expect(await billing.voidInvoice({ invoiceId: upgrade.id, reason: "Changed their mind" }, AUDIT, at("2027-03-04"))).toMatchObject({ ok: true });
      expect((await list()).slice(2)).toEqual(["renewal premium 1480 void", "renewal basic 480 unpaid"]);
    });

    it("a renewal issued in between is replaced when the upgrade is paid, and a reversal leaves one for Basic", async () => {
      const upgrade = await issueUpgrade("2027-03-03", FEW_DAYS);
      await issueRenewal("2027-03-08");
      await pay(upgrade, "2027-03-10");
      expect(await list()).toEqual([`upgrade premium ${FEW_DAYS} paid`, "renewal basic 480 void", "renewal premium 1480 unpaid"]);
      expect(await reverse(await paymentOf(upgrade.id), "2027-03-11")).toMatchObject({ ok: true });
      expect(await stored()).toMatchObject({ plan: "basic", pending_plan: null, paid_until: "2027-03-14" });
      expect(await list()).toEqual([`upgrade premium ${FEW_DAYS} unpaid`, "renewal basic 480 void", "renewal premium 1480 void", "renewal basic 480 unpaid"]);
    });

    it("order B: after the renewal the old one is refused, and its replacement covers both periods", async () => {
      const upgrade = await issueUpgrade("2027-03-03", FEW_DAYS);
      await pay(await issueRenewal("2027-03-08"), "2027-03-09");
      expect(await errorOf(() => billing.recordPayment({ invoiceId: upgrade.id, payment: money(FEW_DAYS) }, AUDIT, at("2027-03-10")))).toBe("The paid days have changed since this invoice was issued.");
      const total = Math.round((1000 * 36) / 31); // 10 March to 14 April
      const shown = await shownReplacement(upgrade.id, at("2027-03-10"));
      const reissue = (sent: ShownInvoice) => billing.reissueInvoice({ invoiceId: upgrade.id, shown: sent, payment: money(FEW_DAYS), honourOldPrice: null }, AUDIT, at("2027-03-10"));
      expect(await errorOf(() => reissue({ ...shown, total: 1 }))).toBe(CHANGED("Premium, monthly, 10 Mar 2027 to 14 Apr 2027: Nu. 1,161.00"));
      // What they had sent is not enough: the new one waits for the full amount.
      expect(shown.total).toBe(total);
      expect(await reissue(shown)).toMatchObject({ ok: true, paid: false, missing: total - FEW_DAYS });
      expect((await list()).at(-1)).toBe(`upgrade premium ${total} unpaid`);
      await pay(await latest(), "2027-03-10");
      expect(await stored()).toEqual({ ...START, paid_until: "2027-04-14" });
    });

    it("order C: after the paid days, Premium for the next period takes its place and that of a waiting renewal", async () => {
      const upgrade = await issueUpgrade("2027-03-03", FEW_DAYS);
      await issueRenewal("2027-03-08");
      const shown = await shownReplacement(upgrade.id, at("2027-03-16"));
      expect(shown.total).toBe(1480);
      const reissue = (honourOldPrice: string | null, sent: ShownInvoice) =>
        billing.reissueInvoice({ invoiceId: upgrade.id, shown: sent, payment: money(1480), honourOldPrice }, AUDIT, at("2027-03-16"));
      // The price of twelve days does not buy a month.
      expect(await errorOf(() => reissue("They are friends", { ...shown, total: FEW_DAYS }))).toBe("The old price cannot be kept for this invoice");
      expect(await reissue(null, shown)).toMatchObject({ ok: true, paid: true });
      expect(await list()).toEqual([`upgrade premium ${FEW_DAYS} void`, "renewal basic 480 void", "renewal premium 1480 paid"]);
      expect(await stored()).toEqual({ ...START, paid_until: "2027-04-14" });
    });

    it("to a yearly period: starts today, and the renewal that waits is only cancelled", async () => {
      await issueRenewal("2027-03-02");
      const upgrade = await issueUpgrade("2027-03-03", 14960 - Math.round((480 * 12) / 28), "yearly");
      expect((await list())[0]).toBe("renewal basic 480 unpaid");
      await pay(upgrade, "2027-03-04");
      expect(await stored()).toEqual({ ...START, period: "yearly", paid_until: "2028-03-02" });
      expect((await list())[0]).toBe("renewal basic 480 void");
      expect(await reverse(await paymentOf(upgrade.id), "2027-03-05")).toMatchObject({ ok: true });
      expect((await invoices()).map((i) => `${i.kind} ${i.status}`)).toEqual(["renewal void", "upgrade unpaid"]);
    });

    it("in the days of grace: a Premium renewal, in place of the one that waits", async () => {
      await issueRenewal("2027-03-08");
      const shown = (await page(at("2027-03-16"))).offers.upgrade!;
      expect(shown.total).toBe(1480);
      const choosePremium = () => billing.issueUpgrade({ businessId: BIZ, newPeriod: null, shown }, AUDIT, at("2027-03-16"));
      expect(await choosePremium()).toMatchObject({ ok: true });
      expect(await list()).toEqual(["renewal basic 480 void", "renewal premium 1480 unpaid"]);
      const renewal = await latest();
      expect(await errorOf(choosePremium)).toBe(`${renewal.number} is already for Premium`);
      await pay(renewal, "2027-03-16");
      expect(await stored()).toEqual({ ...START, paid_until: "2027-04-14" });
    });

    it("in the days of grace, for other days than the ones shown: refused, although the price is the same", async () => {
      const shown = (await page(at("2027-03-18"))).offers.upgrade!;
      await subscription({ plan: "basic", paid_until: "2027-03-16" });
      const upgrade = () => billing.issueUpgrade({ businessId: BIZ, newPeriod: null, shown }, AUDIT, at("2027-03-18"));
      expect(await errorOf(upgrade)).toBe(CHANGED("Premium, monthly, 17 Mar 2027 to 16 Apr 2027: Nu. 1,480.00"));
    });

    it("is refused at a price that is not the one shown, replaces an older one, and needs something to upgrade", async () => {
      const shown = { ...(await page(at("2027-03-03"))).offers.upgrade!, total: 1 };
      const upgrade = () => billing.issueUpgrade({ businessId: BIZ, newPeriod: null, shown }, AUDIT, at("2027-03-03"));
      expect(await errorOf(upgrade)).toBe(CHANGED(`Premium, monthly, 3 Mar 2027 to 14 Mar 2027: Nu. ${FEW_DAYS}.00`));
      await issueUpgrade("2027-03-03", FEW_DAYS);
      await issueUpgrade("2027-03-04", Math.round((1000 * 11) / 28));
      expect((await list())[0]).toBe(`upgrade premium ${FEW_DAYS} void`);
      await subscription({});
      expect(await errorOf(upgrade)).toBe("This restaurant already has Premium for all its paid days");
    });
  });

  // --- late, and money that already came ------------------------------------------------------------------------------------

  describe("an invoice that can no longer be paid as it is", () => {
    const LATE: Day = "2027-04-22"; // 31 days after the first day without access

    it("closed for long: replaced by one from today and paid, in one step", async () => {
      const old = await issueRenewal("2027-03-08");
      const shown = await shownReplacement(old.id, at(LATE));
      const reissue = (on: Day = LATE) => billing.reissueInvoice({ invoiceId: old.id, shown, payment: money(1480, LATE), honourOldPrice: null }, AUDIT, at(on));
      expect(await errorOf(() => billing.recordPayment({ invoiceId: old.id, payment: money(1480, LATE) }, AUDIT, at(LATE)))).toBe(
        "This restaurant has been closed since 22 Mar 2027. The paid period has to start today.",
      );
      // Left open until the next day: the period would start a day later than was shown.
      expect(await errorOf(() => reissue("2027-04-23"))).toBe(CHANGED("Premium, monthly, 23 Apr 2027 to 22 May 2027: Nu. 1,480.00"));
      expect(await reissue()).toMatchObject({ ok: true, paid: true });
      expect(await stored()).toEqual({ ...START, paid_until: "2027-05-21" });
      expect(await list()).toEqual(["renewal premium 1480 void", "renewal premium 1480 paid"]);
      expect(await errorOf(() => reissue())).toBe(`${old.number} was cancelled and can no longer be paid`);
    });

    it("a failure in the middle leaves nothing changed", async () => {
      const old = await issueRenewal("2027-03-08");
      const before = await everything();
      const shown = await shownReplacement(old.id, at(LATE));
      const payment = { ...money(1480, LATE), method: "Barter" }; // refused by the database, after the new invoice was issued
      await expect(billing.reissueInvoice({ invoiceId: old.id, shown, payment, honourOldPrice: null }, AUDIT, at(LATE))).rejects.toThrow();
      expect(await everything()).toEqual(before);
    });

    it("after a price rise: today's price, unless the old one is kept with a reason", async () => {
      const old = await issueRenewal("2027-03-08");
      const price = PLAN_PRICES.premium.monthly;
      PLAN_PRICES.premium.monthly = 1580;
      try {
        const shown = { ...(await shownReplacement(old.id, at(LATE))), total: 1480 };
        const reissue = (honourOldPrice: string | null) =>
          billing.reissueInvoice({ invoiceId: old.id, shown, payment: money(1480, LATE), honourOldPrice }, AUDIT, at(LATE));
        expect(await errorOf(() => reissue(null))).toBe(CHANGED("Premium, monthly, 22 Apr 2027 to 21 May 2027: Nu. 1,580.00"));
        expect(await reissue("Paid before the price went up")).toMatchObject({ ok: true, paid: true });
        expect(await list()).toEqual(["renewal premium 1480 void", "renewal premium 1480 paid"]);
        const { rows } = await db.query(`SELECT to_jsonb(a)::text AS event FROM public.audit_log a WHERE action = 'subscription.invoice.issue' AND request_id = $1`, [AUDIT.requestId]);
        expect(rows.filter((r) => r.event.includes("Old price kept: Paid before the price went up"))).toHaveLength(1);
      } finally {
        PLAN_PRICES.premium.monthly = price;
      }
    });

    it("one that can still be paid is not replaced", async () => {
      const invoice = await issueRenewal("2027-03-08");
      const reissue = () => billing.reissueInvoice({ invoiceId: invoice.id, shown: ANY, payment: null, honourOldPrice: null }, AUDIT, at("2027-03-09"));
      expect(await errorOf(reissue)).toBe(`${invoice.number} can be paid as it is`);
    });
  });

  // --- the end date ---------------------------------------------------------------------------------------------------------

  describe("another end date", () => {
    const setEnd = (paidUntil: Day, on: Day, received: { invoiceId: string; amount: number } | null = null) =>
      billing.changeEndDate(
        { businessId: BIZ, paidUntil, reason: "Days given back", received: received && { invoiceId: received.invoiceId, payment: money(received.amount, on) } },
        AUDIT,
        at(on),
      );
    const lastChange = async () => (await db.query(`SELECT id, days FROM public.subscription_extensions ORDER BY extended_at DESC LIMIT 1`)).rows[0] as { id: string; days: number };

    it("cancels what was priced for the old one, and the next renewal starts from the new", async () => {
      const old = await issueRenewal("2027-03-08");
      expect(await setEnd("2027-03-24", "2027-03-10")).toMatchObject({ ok: true, missing: 0 });
      expect((await stored()).paid_until).toBe("2027-03-24");
      expect((await invoices()).find((i) => i.id === old.id)?.void_reason).toBe("The end date was changed");
      expect((await lastChange()).days).toBe(10);
      const next = await issueRenewal("2027-03-20");
      expect(next).toMatchObject({ covers_from: "2027-03-25", covers_to: "2027-04-24" });
      await pay(next, "2027-03-20");
      expect(await events()).toContain("subscription.extend");
    });

    it("gives a restaurant from before the plans its real one", async () => {
      await subscription({ paid_until: "2099-12-31" });
      expect(await setEnd("2027-06-30", "2027-03-10")).toMatchObject({ ok: true });
      expect((await stored()).paid_until).toBe("2027-06-30");
      expect((await lastChange()).days).toBeLessThan(-20_000);
      await issueRenewal("2027-06-25");
    });

    it("opens an expired restaurant, and records a renewal they had already paid in the same step", async () => {
      const renewal = await issueRenewal("2027-03-08");
      expect(await setEnd("2027-04-10", "2027-04-01", { invoiceId: renewal.id, amount: 1480 })).toMatchObject({ ok: true, missing: 0 });
      expect(await list()).toEqual(["renewal premium 1480 void", "renewal premium 1480 paid"]);
      expect((await stored()).paid_until).toBe("2027-05-10");
    });

    it("leaves the new invoice open when less was paid", async () => {
      const renewal = await issueRenewal("2027-03-08");
      expect(await setEnd("2027-03-24", "2027-03-10", { invoiceId: renewal.id, amount: 1000 })).toMatchObject({ ok: true, missing: 480 });
      expect(await list()).toEqual(["renewal premium 1480 void", "renewal premium 1480 unpaid"]);
    });

    it("never goes before today, or into a renewal that is already paid", async () => {
      expect(await errorOf(() => setEnd("2027-03-09", "2027-03-10"))).toBe("Choose today or a later day");
      expect(await errorOf(() => setEnd("2027-03-14", "2027-03-10"))).toBe("14 Mar 2027 is already the last paid day");
      await subscription({ pending_plan: "basic" });
      await pay(await issueRenewal("2027-03-08"), "2027-03-09");
      expect(await errorOf(() => setEnd("2027-03-12", "2027-03-10"))).toBe("Basic, monthly is already paid from 15 Mar 2027. Choose that day or a later one.");
      expect(await setEnd("2027-04-24", "2027-03-10")).toMatchObject({ ok: true });
      expect((await stored()).pending_from).toBe("2027-03-15");
    });

    it("is undone newest first, together with payments", async () => {
      const invoice = await issueRenewal("2027-03-08");
      await pay(invoice, "2027-03-09");
      await setEnd("2027-04-24", "2027-03-10");
      const payment = await paymentOf(invoice.id);
      expect(await errorOf(() => reverse(payment, "2027-03-11"))).toBe("A change of the end date by 10 days was recorded after this payment. Take that back first.");

      const change = await lastChange();
      const undo = () => billing.reverseEndDate({ extensionId: change.id, reason: "Wrong restaurant" }, AUDIT, at("2027-04-20"));
      await issueRenewal("2027-04-20");
      expect(await undo()).toMatchObject({ ok: true });
      expect((await stored()).paid_until).toBe("2027-04-14");
      expect((await list()).at(-1)).toBe("renewal premium 1480 void");
      expect(await errorOf(undo)).toBe("This change was already taken back");
      expect(await reverse(payment, "2027-04-20")).toMatchObject({ ok: true });
      expect(await stored()).toEqual(START);
    });

    it("cannot be undone under a later payment", async () => {
      await setEnd("2027-03-24", "2027-03-10");
      const change = await lastChange();
      const later = await issueRenewal("2027-03-20");
      await pay(later, "2027-03-20");
      expect(await errorOf(() => billing.reverseEndDate({ extensionId: change.id, reason: "x" }, AUDIT, at("2027-03-20")))).toBe(
        `The payment of ${later.number} was recorded after this change. Take that back first.`,
      );
    });
  });

  // --- taking a payment back ------------------------------------------------------------------------------------------------

  describe("taking a payment back", () => {
    it("restores everything, and the invoice can be paid again", async () => {
      await subscription({ paid_until: "2027-01-30", cancelled_at: "2027-01-10T00:00:00.000Z", pending_period: "yearly" });
      const before = await stored();
      const invoice = await issueRenewal("2027-01-25");
      await pay(invoice, "2027-01-26");
      expect(await stored()).toMatchObject({ paid_until: "2028-01-30", renewal_day: 31, cancelled_at: null });
      expect(await reverse(await paymentOf(invoice.id), "2027-01-27")).toMatchObject({ ok: true });
      expect(await stored()).toEqual(before);
      await pay(invoice, "2027-01-28");
      expect((await stored()).paid_until).toBe("2028-01-30");
    });

    it("the last one first, and only once", async () => {
      const first = await issueRenewal("2027-03-08");
      await pay(first, "2027-03-09");
      const second = await issueRenewal("2027-03-10");
      await pay(second, "2027-03-10");
      const firstPayment = await paymentOf(first.id);
      const secondPayment = await paymentOf(second.id);
      expect(await errorOf(() => reverse(firstPayment, "2027-03-11"))).toBe(`The payment of ${second.number} was recorded after this payment. Take that back first.`);
      expect(await reverse(secondPayment, "2027-03-11")).toMatchObject({ ok: true });
      expect(await errorOf(() => reverse(secondPayment, "2027-03-11"))).toBe("This payment was already taken back");
      // The second invoice is open again, priced for days that the first one gave: it goes with them.
      expect(await reverse(firstPayment, "2027-03-11")).toMatchObject({ ok: true });
      expect(await list()).toEqual(["renewal premium 1480 unpaid", "renewal premium 1480 void"]);
      expect(await stored()).toEqual(START);
    });

    it("into a restaurant without access signs the staff out; one for a correction changes nothing", async () => {
      const invoice = await issueRenewal("2027-03-08");
      await pay(invoice, "2027-03-20");
      await billing.issueCorrection({ businessId: BIZ, amount: 100, description: "Printed QR cards" }, AUDIT, at("2027-03-21"));
      const correction = await latest();
      await pay(correction, "2027-03-21");
      await waiterSignedIn();
      const paid = await stored();
      expect(await reverse(await paymentOf(correction.id), "2027-03-25")).toMatchObject({ ok: true });
      expect(await stored()).toEqual(paid);
      expect(await signedIn()).toEqual(["waiter"]);
      expect(await reverse(await paymentOf(invoice.id), "2027-03-25")).toMatchObject({ ok: true });
      expect(await signedIn()).toEqual([]);
    });
  });

  // --- the next renewal's plan ------------------------------------------------------------------------------------------------

  describe("choosing the next plan", () => {
    const choose = (plan: "basic" | "premium", period: "monthly" | "yearly", on: Day = "2027-03-09") => billing.chooseNext({ businessId: BIZ, plan, period }, AUDIT, at(on));

    it("costs nothing now, replaces the renewal that waits, and can be undone", async () => {
      await issueRenewal("2027-03-08");
      expect(await choose("basic", "monthly")).toMatchObject({ ok: true });
      expect(await stored()).toEqual({ ...START, pending_plan: "basic" });
      expect(await list()).toEqual(["renewal premium 1480 void", "renewal basic 480 unpaid"]);
      expect(await choose("premium", "yearly")).toMatchObject({ ok: true });
      expect(await stored()).toEqual({ ...START, pending_period: "yearly" });
      expect(await choose("premium", "monthly")).toMatchObject({ ok: true });
      expect(await stored()).toEqual(START);
      expect((await list()).at(-1)).toBe("renewal premium 1480 unpaid");
    });

    it("the same as before writes nothing", async () => {
      expect(await choose("premium", "monthly")).toMatchObject({ ok: true });
      expect(await events()).toEqual([]);
    });

    it("is refused while a renewal that is paid brings its own", async () => {
      await choose("basic", "monthly");
      await pay(await issueRenewal("2027-03-09"), "2027-03-09");
      expect(await errorOf(() => choose("premium", "monthly", "2027-03-10"))).toBe(
        "Basic, monthly is already paid from 15 Mar 2027. To stay on Premium, upgrade: the difference for that period is invoiced.",
      );
      // From that day on it is simply the plan, and the next choice is free again.
      expect(await choose("premium", "monthly", "2027-03-15")).toMatchObject({ ok: true });
      expect(await stored()).toMatchObject({ plan: "basic", pending_plan: "premium", pending_from: null });
      expect(await events()).toContain("subscription.plan.change");
    });
  });

  // --- what a restaurant does itself --------------------------------------------------------------------------------------------

  describe("a restaurant changing its own plan", () => {
    const signIn = async (userId: string) => {
      jar.clear();
      await session.createSession(userId);
    };
    const mySubscription = async () => {
      const answer = await mine.getMySubscription();
      if (!answer.success) throw new Error(answer.error);
      return answer.data;
    };
    const daysFromNow = async (days: number): Promise<Day> => (await db.query(`SELECT to_char(public.billing_today() + $1::int, 'YYYY-MM-DD') AS d`, [days])).rows[0].d;
    /** The signed-in people's own events: theirs have no request id in common with AUDIT. */
    const eventsBy = async (userId: string) => (await db.query<{ action: string }>(`SELECT action FROM public.audit_log WHERE actor_id = $1 ORDER BY at, action`, [userId])).rows.map((r) => r.action);

    it("asks for Premium: one invoice for the days left, at the price shown, and Premium only once it is paid", async () => {
      await subscription({ plan: "basic", paid_until: await daysFromNow(19) });
      await signIn(OWNER);
      const { upgrade, next } = await mySubscription();
      expect(upgrade).toMatchObject({ kind: "upgrade", plan: "premium", period: "monthly", covers_from: await daysFromNow(0), covers_to: await daysFromNow(19) });
      expect(next).toEqual({ plan: "basic", period: "monthly" });
      const already = (await eventsBy(OWNER)).length;

      const ask = () => mine.upgradeMyPlan({ shown: upgrade! });
      expect(await mine.upgradeMyPlan({ shown: { ...upgrade!, total: 1 } })).toMatchObject({ success: false, error: expect.stringContaining("This has changed.") });
      expect(await invoices()).toEqual([]);
      // Pressed twice, or on two devices: still one invoice.
      const answers = await Promise.all([ask(), ask()]);
      expect(answers.map((a) => a.success).sort()).toEqual([false, true]);
      const invoice = await latest();
      expect(answers.find((a) => !a.success)).toEqual({ success: false, error: `${invoice.number} is already waiting to be paid for this upgrade` });
      expect(await list()).toEqual([`upgrade premium ${upgrade!.total} unpaid`]);
      expect((await eventsBy(OWNER)).slice(already)).toEqual(["subscription.invoice.issue"]);
      expect(await stored()).toMatchObject({ plan: "basic", paid_until: await daysFromNow(19) });
      expect((await mySubscription()).upgrade).toBeNull();

      expect(await billing.recordPayment({ invoiceId: invoice.id, payment: money(upgrade!.total, await daysFromNow(0)) }, AUDIT)).toMatchObject({ ok: true });
      expect(await stored()).toMatchObject({ plan: "premium", period: "monthly", paid_until: await daysFromNow(19), pending_plan: null });
    });

    it("changes their mind after asking for Premium: choosing Basic brings its renewal back", async () => {
      await subscription({ plan: "basic", paid_until: await daysFromNow(3) });
      await billing.issueRenewal({ businessId: BIZ, shown: await shownRenewal(new Date()) }, AUDIT);
      await signIn(OWNER);
      const before = await mySubscription();
      expect(await mine.upgradeMyPlan({ shown: before.upgrade! })).toMatchObject({ success: true });
      expect((await mySubscription()).next).toEqual({ plan: "premium", period: "monthly" }); // what the open renewal says
      expect(await mine.chooseMyNextPlan({ plan: "basic", period: "monthly" })).toMatchObject({ success: true });
      expect((await mySubscription()).next).toEqual({ plan: "basic", period: "monthly" });
      expect((await list()).filter((line) => line.endsWith("unpaid"))).toEqual([`upgrade premium ${before.upgrade!.total} unpaid`, "renewal basic 480 unpaid"]);
      // The upgrade is still there to be paid, and then the renewal is for Premium again.
      await billing.recordPayment({ invoiceId: (await invoices()).find((i) => i.kind === "upgrade")!.id, payment: money(before.upgrade!.total, await daysFromNow(0)) }, AUDIT);
      expect((await list()).at(-1)).toBe("renewal premium 1480 unpaid");
    });

    it("chooses the next plan, in the trial too, until that renewal is paid", async () => {
      const last = await daysFromNow(3);
      await subscription({ paid_until: last, trial_ends_on: last });
      await signIn(OWNER);
      expect(await mySubscription()).toMatchObject({ choosesFrom: await daysFromNow(4), upgrade: null, summary: { trial: true } });
      expect(await mine.chooseMyNextPlan({ plan: "basic", period: "yearly" })).toMatchObject({ success: true });
      expect(await stored()).toMatchObject({ plan: "premium", pending_plan: "basic", pending_period: "yearly", pending_from: null, paid_until: last });
      expect(await invoices()).toEqual([]);

      await billing.issueRenewal({ businessId: BIZ, shown: await shownRenewal(new Date()) }, AUDIT);
      expect(await list()).toEqual(["trial_end basic 4890 unpaid"]);
      await billing.recordPayment({ invoiceId: (await latest()).id, payment: money(4890, await daysFromNow(0)) }, AUDIT);
      expect((await mine.chooseMyNextPlan({ plan: "premium", period: "yearly" }))).toMatchObject({ success: false, error: expect.stringContaining("already paid from") });
      // The way back to Premium is the difference for the renewal that is paid.
      const after = await mySubscription();
      expect(after).toMatchObject({ choosesFrom: null, upgrade: { covers_from: await daysFromNow(4), total: 14960 - 4890 } });
    });

    it("only for their own restaurant, and only with the permission", async () => {
      const last = await daysFromNow(19);
      await subscription({ plan: "basic", paid_until: last });
      await subscription({ plan: "basic", paid_until: last }, BIZ_B);
      const shown = (await page(new Date())).offers.upgrade!;
      const untouched = async () => {
        expect(await invoices()).toEqual([]);
        expect(await stored()).toMatchObject({ plan: "basic", pending_plan: null });
      };
      const both = async () => [await mine.upgradeMyPlan({ shown }), await mine.chooseMyNextPlan({ plan: "premium", period: "yearly" })];
      await signIn(OWNER_B);
      // Another restaurant named in the request is not listened to.
      expect(await mine.chooseMyNextPlan({ plan: "premium", period: "yearly", businessId: BIZ } as never)).toMatchObject({ success: true });
      expect(await stored(BIZ_B)).toMatchObject({ pending_plan: "premium", pending_period: "yearly" });
      await untouched();
      for (const who of [SUPER, null]) {
        jar.clear();
        if (who) await signIn(who);
        expect((await both()).map((a) => a.success), String(who)).toEqual([false, false]);
      }
      vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "");
      await signIn(WAITER);
      expect((await both()).map((a) => a.success)).toEqual([false, false]);
      await signIn(OWNER);
      expect(await mine.chooseMyNextPlan({ plan: "gold", period: "monthly" } as never)).toMatchObject({ success: false });
      await untouched();
    });

    it("nothing to choose or upgrade without an end date", async () => {
      await subscription({ paid_until: "2099-12-31" });
      await signIn(OWNER);
      expect(await mySubscription()).toMatchObject({ choosesFrom: null, upgrade: null });
      expect(await mine.chooseMyNextPlan({ plan: "basic", period: "monthly" })).toMatchObject({ success: false });
      expect(await stored()).toMatchObject({ pending_plan: null });
    });
  });

  // --- the pages ----------------------------------------------------------------------------------------------------------------

  describe("what the Billing pages show", () => {
    it("the list: states, open invoices and counts, without the test restaurants", async () => {
      const tester = randomUUID();
      await addUser(tester, "tester@example.test", "restaurant-owner", "TEST Cafe");
      await addUser(randomUUID(), "new@example.test", "restaurant-owner", "Not Yet Open");
      await db.query(`INSERT INTO public.business_information (user_id, business_type, location) VALUES ($1, 'cafe', 'Paro')`, [tester]);
      await issueRenewal("2027-03-08");
      await subscription({ paid_until: "2027-04-14", trial_ends_on: "2027-04-14" }, BIZ_B);
      await billing.issueCorrection({ businessId: BIZ_B, amount: 100, description: "Printed QR cards" }, AUDIT, at("2027-03-08"));
      await pay(await latest(BIZ_B), "2027-03-09");

      const overview = await read.getBillingOverview(at("2027-03-09"));
      expect(overview.counts).toEqual({ states: { trial: 1, active: 0, due_soon: 1, grace: 0, expired: 0 }, openTotal: 1480, openCount: 1, collectedThisMonth: 100 });
      expect(overview.notStarted).toEqual(["Not Yet Open"]);
      expect(overview.rows.map((r) => [r.name, r.state, r.paidUntil, r.openTotal, r.openDue, r.isTest])).toEqual([
        ["Cafe A", "due_soon", "2027-03-14", 1480, "2027-03-14", false],
        ["Bakery B", "trial", "2027-04-14", 0, null, false],
        ["TEST Cafe", "active", null, 0, null, true],
      ]);
      expect((await read.getBillingOverview(at("2027-03-25"))).counts).toMatchObject({ states: { expired: 1 }, collectedThisMonth: 100 });
      expect((await read.getBillingOverview(at("2027-04-01"))).counts.collectedThisMonth).toBe(0);
    });

    it("one restaurant: what each open invoice would do, at the prices the changes use", async () => {
      await subscription({ plan: "basic" });
      const upgrade = await issueUpgrade("2027-03-03", Math.round((1000 * 12) / 28));
      await issueRenewal("2027-03-08");
      const shown = await page(at("2027-03-09"));
      expect(shown.summary).toMatchObject({ plan: "basic", state: "due_soon", lastDayOfAccess: "2027-03-21", coming: null });
      expect(shown.offers.upgrade?.total).toBe(Math.round((1000 * 6) / 28));
      expect(shown.offers.upgradeToNewPeriod?.period).toBe("yearly");
      expect(shown.invoices.map((i) => [i.kind, i.quote])).toEqual([
        ["renewal", { ok: true, paidUntil: "2027-04-14", change: null }],
        ["upgrade", { ok: true, paidUntil: "2027-03-14", change: { plan: "premium", period: "monthly", from: "2027-03-09" } }],
      ]);
      // After the paid days the upgrade says why it cannot be paid, and what takes its place.
      const late = await page(at("2027-03-16"));
      expect(late.invoices.find((i) => i.id === upgrade.id)?.quote).toMatchObject({
        ok: false, problem: "The paid days have changed since this invoice was issued", replacement: { kind: "renewal", plan: "premium", total: 1480 },
      });
      expect(late.offers.upgrade).toMatchObject({ kind: "renewal", plan: "premium", total: 1480 });
      expect(await read.getRestaurantBilling(randomUUID())).toBeNull();
    });

    it("in grace Premium is offered once: not again while its invoice waits", async () => {
      await subscription({ plan: "basic" });
      const offered = (await page(at("2027-03-16"))).offers.upgrade!;
      expect(await billing.issueUpgrade({ businessId: BIZ, newPeriod: null, shown: offered }, AUDIT, at("2027-03-16"))).toMatchObject({ ok: true });
      const after = await page(at("2027-03-16"));
      expect(after.offers.upgrade).toBeNull();
      expect(after.invoices.map((i) => [i.kind, i.plan, i.status, i.quote?.ok])).toEqual([["renewal", "premium", "unpaid", true]]);
    });

    it("the menu's badge counts restaurants with an invoice due within 3 days or a change of plan coming, each once", async () => {
      await issueRenewal("2027-03-08"); // due on the 14th
      expect(await read.countBillingAttention(at("2027-03-10"))).toBe(0);
      expect(await read.countBillingAttention(at("2027-03-11"))).toBe(1);
      expect(await read.countBillingAttention(at("2027-03-20"))).toBe(1); // overdue still counts
      await billing.chooseNext({ businessId: BIZ, plan: "basic", period: "monthly" }, AUDIT, at("2027-03-08"));
      expect(await read.countBillingAttention(at("2027-03-08"))).toBe(1);
      expect(await read.countBillingAttention(at("2027-03-11"))).toBe(1);
      await db.query(`UPDATE public.user_profiles SET business_name = 'TEST Cafe' WHERE id = $1`, [OWNER]);
      expect(await read.countBillingAttention(at("2027-03-11"))).toBe(0);
    });

    it("a payment that was taken back stays visible, with its reason", async () => {
      const invoice = await issueRenewal("2027-03-08");
      await pay(invoice, "2027-03-09");
      await reverse(await paymentOf(invoice.id), "2027-03-10");
      const [shown] = (await read.getRestaurantBilling(BIZ, at("2027-03-10")))!.invoices;
      expect(shown).toMatchObject({ status: "unpaid", payment: null, takenBack: [{ amount: 1480, recordedBy: "super@example.test", reversalReason: "Wrong restaurant" }] });
      expect(await read.getPrintedInvoice(invoice.id)).toMatchObject({ number: invoice.number, total: 1480, payment: null, restaurant: { name: "Cafe A", location: "Thimphu" } });
    });
  });

  describe("what a restaurant sees of its own", () => {
    const SECRETS = ["super@example.test", "Gave a discount", "Wrong restaurant", "Agreed by phone"];
    const signIn = async (userId: string) => {
      jar.clear();
      await session.createSession(userId);
    };

    it("its plan and invoices, without what the platform wrote down about them", async () => {
      const today = (await db.query(`SELECT to_char(public.billing_today(), 'YYYY-MM-DD') AS d`)).rows[0].d as Day;
      await subscription({ paid_until: today });
      // By the clock, like the correction below: at noon it would be the newer of the two for everyone who runs this in the morning.
      expect(await billing.issueRenewal({ businessId: BIZ, shown: await shownRenewal(new Date()) }, AUDIT)).toMatchObject({ ok: true });
      const renewal = await latest();
      expect(await billing.recordPayment({ invoiceId: renewal.id, payment: { ...money(Number(renewal.total), today), note: "Gave a discount" } }, AUDIT)).toMatchObject({ ok: true });
      await reverse(await paymentOf(renewal.id), today);
      await pay(renewal, today);
      await billing.issueCorrection({ businessId: BIZ, amount: 50, description: "Printed QR cards" }, AUDIT);
      await billing.voidInvoice({ invoiceId: (await latest()).id, reason: "Agreed by phone" }, AUDIT);

      await signIn(OWNER);
      const answer = await mine.getMySubscription();
      expect(answer).toMatchObject({ success: true, data: { summary: { plan: "premium" }, invoices: [{ kind: "correction", status: "void" }, { kind: "renewal", status: "paid", payment: { method: "mBOB", journalNumber: "998877" } }] } });
      const printed = await mine.getMyInvoice(renewal.id);
      expect(printed).toMatchObject({ success: true, data: { number: renewal.number, restaurant: { name: "Cafe A" }, payment: { method: "mBOB" } } });
      for (const secret of SECRETS) expect(JSON.stringify([answer, printed]), secret).not.toContain(secret);
    });

    it("never those of another restaurant, and the staff see none", async () => {
      await subscription({}, BIZ_B);
      const theirs = await issueRenewal("2027-03-08", BIZ_B);
      await signIn(OWNER);
      const missing = { success: false, error: "Not found" };
      expect(await mine.getMyInvoice(theirs.id)).toEqual(missing);
      expect(await mine.getMyInvoice(randomUUID())).toEqual(missing);
      expect(await mine.getMyInvoice("' OR 1=1")).toEqual(missing);
      expect(await mine.getMySubscription()).toMatchObject({ success: true, data: { invoices: [] } });
      await subscription({ paid_until: "2099-12-31" }); // Premium, so that the waiter can be signed in at all
      await signIn(WAITER);
      expect((await mine.getMySubscription()).success).toBe(false);
      await signIn(SUPER);
      expect((await mine.getMySubscription()).success).toBe(false);
    });

    it("works after the subscription has ended, when nothing else does", async () => {
      await subscription({ paid_until: "2020-01-01" });
      await signIn(OWNER);
      expect(await mine.getMySubscription()).toMatchObject({ success: true, data: { summary: { state: "expired" }, notice: { kind: "ended" } } });
    });

    it("the reminder is the same whether read for every page or with the whole billing page", async () => {
      const { standingOf } = read;
      for (const [name, over, on] of [
        ["nothing to pay yet", {}, "2027-02-20"],
        ["a renewal waits", {}, "2027-03-09"],
        ["grace", {}, "2027-03-16"],
        ["ended, just now", {}, "2027-03-23"],
        ["ended, too long for the invoice that waits", {}, "2027-08-20"],
        ["trial", { trial_ends_on: "2027-03-14" }, "2027-03-10"],
        ["cancelled", { cancelled_at: "2027-03-01" }, "2027-03-10"],
        ["no end date", { paid_until: "2099-12-31" }, "2027-03-10"],
      ] as Array<[string, Partial<Row>, Day]>) {
        await db.query(`TRUNCATE public.subscription_payments, public.subscription_invoices CASCADE`);
        await subscription(over);
        if (name !== "nothing to pay yet" && name !== "cancelled" && name !== "no end date") await issueRenewal("2027-03-08");
        const quick = await read.readStanding(BIZ, at(on));
        expect(quick, name).toEqual(standingOf((await read.getRestaurantBilling(BIZ, at(on)))!));
        expect(quick!.renewal === null, name).toBe(["nothing to pay yet", "cancelled", "no end date", "ended, too long for the invoice that waits"].includes(name));
      }
      expect(await read.readStanding(randomUUID())).toBeNull();
    });
  });

  describe("who may do it", () => {
    const signIn = async (userId: string) => {
      jar.clear();
      await session.createSession(userId);
    };
    const today = async (): Promise<Day> => (await db.query(`SELECT to_char(public.billing_today(), 'YYYY-MM-DD') AS d`)).rows[0].d;

    it("the super admin does everything, and the restaurant's guest pages are read again", async () => {
      await subscription({ paid_until: await today() });
      await signIn(SUPER);
      expect(await actions.issueRenewalInvoice({ businessId: BIZ, shown: ANY })).toMatchObject({ success: false, error: expect.stringContaining("This has changed") });
      // As the dialog does: the whole draft goes along, and only what was shown is read from it.
      expect(await actions.issueRenewalInvoice({ businessId: BIZ, shown: await shownRenewal(new Date()) })).toMatchObject({ success: true });
      expect(cache.revalidateTag).toHaveBeenCalledWith(`menu-${BIZ}`, { expire: 0 });
      const { id } = await latest();
      expect(await actions.getSubscriptions()).toMatchObject({ success: true });
      expect(await actions.getRestaurantSubscription(BIZ)).toMatchObject({ success: true, data: { businessId: BIZ } });
      expect(await actions.getSubscriptionInvoice(id)).toMatchObject({ success: true, data: { id } });
      expect(await actions.recordSubscriptionPayment({ invoiceId: id, payment: money(1480, await today()) })).toMatchObject({ success: true });
    });

    it("a platform admin only looks, until the super admin allows more", async () => {
      await signIn(PLATFORM);
      expect(await actions.getSubscriptions()).toMatchObject({ success: true });
      expect(await actions.issueRenewalInvoice({ businessId: BIZ, shown: await shownRenewal(at("2027-03-08")) })).toMatchObject({ success: false });
      expect(await list()).toEqual([]);
    });

    it("an owner and the staff see and change nothing here", async () => {
      for (const user of [OWNER, WAITER]) {
        await signIn(user);
        expect(await actions.getSubscriptions()).toMatchObject({ success: false });
        expect(await actions.getRestaurantSubscription(BIZ)).toMatchObject({ success: false });
        expect(await actions.setEndDate({ businessId: BIZ, paidUntil: "2030-01-01", reason: "Please", received: null })).toMatchObject({ success: false });
      }
      expect((await stored()).paid_until).toBe("2027-03-14");
    });

    it("what is sent is checked, in words", async () => {
      await signIn(SUPER);
      const id = randomUUID();
      const payment = money(1480, await today());
      const cases: Array<[Promise<{ success: boolean; error?: string }>, string]> = [
        [actions.getRestaurantSubscription("1; drop"), "Not found"],
        [actions.issueRenewalInvoice({ businessId: "x", shown: ANY }), "Choose a restaurant"],
        [actions.issueRenewalInvoice({ businessId: id } as never), "Look at the invoice again"],
        [actions.issueRenewalInvoice({ businessId: id, shown: { ...ANY, covers_from: "soon" } }), "Look at the invoice again"],
        [actions.replaceInvoice({ invoiceId: id, shown: ANY, payment, honourOldPrice: "  " }), "Say why the old price is kept"],
        [actions.cancelInvoice({ invoiceId: id, reason: "  " }), "Say why, so it can be understood later"],
        [actions.recordSubscriptionPayment({ invoiceId: id, payment: { ...payment, journalNumber: " " } }), "Enter the journal number"],
        [actions.recordSubscriptionPayment({ invoiceId: id, payment: { ...payment, paidOn: "2099-01-01" } }), "The day it was paid cannot be in the future"],
        [actions.recordSubscriptionPayment({ invoiceId: id, payment: { ...payment, amount: 10.005 } }), "Use at most two decimals"],
        [actions.recordSubscriptionPayment({ invoiceId: id, payment: { ...payment, method: "Barter" } }), "Choose how it was paid"],
        [actions.setEndDate({ businessId: id, paidUntil: "2027-02-30", reason: "x", received: null }), "Choose the new end date"],
        [actions.issueCorrectionInvoice({ businessId: id, amount: 0, description: "x" }), "Enter the amount"],
      ];
      for (const [run, message] of cases) expect((await run).error).toBe(message);
    });
  });
});
