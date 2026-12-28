import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
import type { Day } from "@/lib/plans/days";

// The daily billing job and the billing e-mails against a REAL Postgres (docs/plans/subscription-plans.md, 11, 12.8, 12.9 and 15):
// what is issued and queued, that a second run changes nothing, what stays untouched while the plans are switched off, and that
// an e-mail is sent once, or not at all when it is no longer true. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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

// Our own details, filled in or not; the real ones are still missing.
const company = vi.hoisted(() => ({ missing: [] as string[] }));
vi.mock("@/lib/plans/company", () => ({
  COMPANY: { name: "Toh Zawa Sho", address: "Thimphu", tpn: "TEST-TPN", signatory: "Test Person", bankAccounts: [{ bank: "Test Bank", accountName: "Test Account", accountNumber: "000111" }] },
  missingCompanyDetails: () => company.missing,
}));
interface Mail { to: string; subject: string; html: string; text: string }
const mail = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock("@/lib/email/service", async (importOriginal) => ({ ...(await importOriginal<object>()), sendEmail: mail.sendEmail }));

const SUPER = "11111111-0000-4000-8000-000000000001";
const OWNER = "11111111-0000-4000-8000-0000000000a1";
const WAITER = "11111111-0000-4000-8000-0000000000a4";
const OWNER_B = "11111111-0000-4000-8000-0000000000b1";
const BIZ = "22222222-0000-4000-8000-00000000000a";
const BIZ_B = "22222222-0000-4000-8000-00000000000b";
const who = (actorId: string, actorRole: string, businessId: string | null): AuditContext => ({ actorId, actorRole, actorLabel: `${actorRole}@example.test`, businessId, requestId: null, ip: null, userAgent: null });
const US = who(SUPER, "super-admin", null);
const THEM = who(OWNER, "restaurant-owner", BIZ);

/** Paid to 14 March 2027: due soon from the 8th, grace from the 15th to the 21st, no access from the 22nd. */
const LAST = "2027-03-14";

suite("the daily billing job (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let job: typeof import("@/lib/jobs/billing");
  let mailer: typeof import("@/lib/jobs/billing-mail");
  let housekeeping: typeof import("@/lib/jobs/housekeeping");
  let tick: typeof import("@/lib/jobs/tick");
  let billing: typeof import("@/lib/plans/billing");
  let read: typeof import("@/lib/plans/billing-read");
  let notices: typeof import("@/lib/plans/notices");
  let session: typeof import("@/lib/auth/session");
  let roles: typeof import("@/lib/auth/roles");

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
    job = await import("@/lib/jobs/billing");
    mailer = await import("@/lib/jobs/billing-mail");
    housekeeping = await import("@/lib/jobs/housekeeping");
    tick = await import("@/lib/jobs/tick");
    billing = await import("@/lib/plans/billing");
    read = await import("@/lib/plans/billing-read");
    notices = await import("@/lib/plans/notices");
    session = await import("@/lib/auth/session");
    roles = await import("@/lib/auth/roles");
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

  // --- helpers ----------------------------------------------------------------------------------------------------------

  const addUser = async (id: string, email: string, role: string, name: string, employer: string | null = null) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [id, email]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id)
       VALUES ($1, $2, '17000000', $3, 'approved', false, $4)`,
      [id, name, role, employer],
    );
  };
  const set = (columns: Record<string, string | null>, business = BIZ) => {
    const names = Object.keys(columns);
    return db.query(`UPDATE public.subscriptions SET ${names.map((name, i) => `${name} = $${i + 2}`).join(", ")} WHERE business_id = $1`, [business, ...Object.values(columns)]);
  };
  const stored = async (business = BIZ) =>
    (await db.query(
      `SELECT plan, period, to_char(paid_until, 'YYYY-MM-DD') AS paid_until, pending_plan, basic_since IS NOT NULL AS settling,
              to_char(expiry_handled_for, 'YYYY-MM-DD') AS handled FROM public.subscriptions WHERE business_id = $1`,
      [business],
    )).rows[0];

  /** Noon in Bhutan. */
  const at = (day: Day) => new Date(`${day}T06:00:00Z`);
  const run = (day: Day) => job.billTheDay(at(day));
  const NOTHING = { invoices: 0, held: 0, expired: 0, changesStarted: 0, failed: 0 };
  const invoices = async (business = BIZ) =>
    (await db.query<{ id: string; number: string; line: string; issued_by: string | null }>(
      `SELECT id, number, concat_ws(' ', kind, plan, total::float8::int, status) AS line, issued_by FROM public.subscription_invoices WHERE business_id = $1 ORDER BY number`,
      [business],
    )).rows;
  const list = async (business = BIZ) => (await invoices(business)).map((i) => i.line);
  const queued = async (business = BIZ) =>
    (await db.query<{ kind: string }>(`SELECT kind FROM public.billing_notices WHERE business_id = $1 ORDER BY created_at, kind`, [business])).rows.map((r) => r.kind);
  const waiterSessions = async () => (await db.query(`SELECT count(*)::int AS n FROM public.sessions WHERE user_id = $1`, [WAITER])).rows[0].n as number;
  /** audit_log cannot be emptied, so each test counts from where it started. */
  let auditFrom = "0";
  const events = async (business = BIZ) =>
    (await db.query<{ action: string; actor_label: string }>(`SELECT action, actor_label FROM public.audit_log WHERE id > $1 AND business_id = $2 ORDER BY id`, [auditFrom, business])).rows;
  const expiries = async () => (await events()).filter((e) => e.action === "subscription.expire").length;
  const pay = async (on: Day, business = BIZ) => {
    const open = (await invoices(business)).filter((i) => i.line.endsWith("unpaid")).at(-1)!;
    const amount = Number(open.line.split(" ")[2]);
    expect(await billing.recordPayment({ invoiceId: open.id, payment: { paidOn: on, method: "mBOB", journalNumber: "1", amount, note: null } }, US, at(on))).toMatchObject({ ok: true });
  };

  beforeEach(async () => {
    vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "true");
    vi.stubEnv("BILLING_EMAILS_ENABLED", "true");
    vi.stubEnv("SUPPORT_EMAIL", "support@example.test");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test/");
    company.missing = [];
    jar.clear();
    cache.revalidateTag.mockClear();
    mail.sendEmail.mockReset().mockResolvedValue({ success: true });
    await db.query(
      `TRUNCATE public.housekeeping_runs, public.subscription_payments, public.subscription_invoices, public.subscription_extensions, public.invoice_counters,
                public.billing_notices, public.sessions, public.business_information, public.user_profiles, public.users CASCADE`,
    );
    auditFrom = (await db.query(`SELECT COALESCE(max(id), 0) AS id FROM public.audit_log`)).rows[0].id;
    await addUser(SUPER, "super@example.test", "super-admin", "Platform");
    await addUser(OWNER, "owner@example.test", "restaurant-owner", "Cafe A");
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner", "Bakery B");
    await db.query(
      `INSERT INTO public.business_information (id, user_id, business_type, location) VALUES ($1, $2, 'cafe', 'Thimphu'), ($3, $4, 'cafe', 'Paro')`,
      [BIZ, OWNER, BIZ_B, OWNER_B],
    );
    await addUser(WAITER, "karma@tzs.internal", "waiter", "Cafe A", BIZ);
    await session.createSession(WAITER);
    await set({ paid_until: LAST });
  });
  afterEach(() => vi.unstubAllEnvs());

  describe("the renewal invoice", () => {
    it("is issued 7 days before the end with one reminder, and a second run adds nothing", async () => {
      expect(await run("2027-03-07")).toEqual({ ...NOTHING, restaurants: 0 });
      expect(await run("2027-03-08")).toEqual({ ...NOTHING, restaurants: 1, invoices: 1 });
      expect(await run("2027-03-08")).toEqual({ ...NOTHING, restaurants: 1 });
      expect(await run("2027-03-11")).toEqual({ ...NOTHING, restaurants: 1 });
      expect(await list()).toEqual(["renewal premium 1480 unpaid"]);
      expect((await invoices())[0].issued_by).toBeNull();
      expect(await queued()).toEqual(["due_soon"]); // and no "invoice issued" beside it: the reminder names the invoice
      expect(await events()).toEqual([{ action: "subscription.invoice.issue", actor_label: "system: daily billing" }]);
      expect(await waiterSessions()).toBe(1);
    });

    it("after the trial is for what was chosen", async () => {
      await set({ trial_ends_on: LAST, pending_plan: "basic", pending_period: "yearly" });
      await run("2027-03-08");
      expect(await list()).toEqual(["trial_end basic 4890 unpaid"]);
    });

    it("waits while our own details are missing, and nobody is reminded of an invoice that is not there", async () => {
      company.missing = ["TPN"];
      expect(await run("2027-03-08")).toEqual({ ...NOTHING, restaurants: 1, held: 1 });
      expect(await list()).toEqual([]);
      expect(await queued()).toEqual([]);
      company.missing = [];
      expect(await run("2027-03-09")).toMatchObject({ invoices: 1, held: 0 });
      expect(await queued()).toEqual(["due_soon"]);
    });

    it("is issued again, once, after the end date was moved", async () => {
      await run("2027-03-08");
      expect(await billing.changeEndDate({ businessId: BIZ, paidUntil: "2027-03-17", reason: "Three days given", received: null }, US, at("2027-03-09"))).toMatchObject({ ok: true });
      await run("2027-03-10");
      expect(await list()).toEqual(["renewal premium 1480 void"]);
      await run("2027-03-11");
      await run("2027-03-12");
      expect(await list()).toEqual(["renewal premium 1480 void", "renewal premium 1480 unpaid"]);
      expect(await queued()).toEqual(["due_soon", "due_soon"]); // one for each end date
    });

    it("is not issued beside one that was issued by hand", async () => {
      const shown = (await read.getRestaurantBilling(BIZ, at("2027-03-02")))!.offers.renewal!;
      await billing.issueRenewal({ businessId: BIZ, shown }, US, at("2027-03-02"));
      expect(await run("2027-03-08")).toMatchObject({ invoices: 0 });
      expect(await list()).toHaveLength(1);
      expect(await queued()).toEqual(["invoice_issued", "due_soon"]);
    });

    it("never goes to a suspended or cancelled restaurant, one without an end date, or one closed for long", async () => {
      await db.query(`UPDATE public.user_profiles SET status = 'rejected' WHERE id = $1`, [OWNER]);
      expect(await run("2027-03-10")).toEqual({ ...NOTHING, restaurants: 1 });
      await db.query(`UPDATE public.user_profiles SET status = 'approved' WHERE id = $1`, [OWNER]);
      await set({ cancelled_at: "2027-03-01T06:00:00Z" });
      expect(await run("2027-03-10")).toEqual({ ...NOTHING, restaurants: 1 });
      await set({ cancelled_at: null });
      expect(await run("2027-04-22")).toMatchObject({ invoices: 0, held: 0 }); // the 31st day after the first without access
      expect(await list()).toEqual([]);
      expect(await run("2027-04-21")).toMatchObject({ invoices: 1 });
      expect(await list(BIZ_B)).toEqual([]);
      expect(await queued(BIZ_B)).toEqual([]);
    });

    it("one restaurant that is busy does not stop the others, and it is tried again after an hour, not every minute", async () => {
      await set({ paid_until: LAST }, BIZ_B);
      await db.query("BEGIN");
      await db.query(`SELECT 1 FROM public.subscriptions WHERE business_id = $1 FOR UPDATE`, [BIZ]);
      const minutesLater = async (minutes: number) => (await housekeeping.runDailyHousekeeping(new Date(at("2027-03-08").getTime() + minutes * 60_000))).billing;
      const first = await minutesLater(0).finally(() => db.query("ROLLBACK"));
      expect(first).toEqual({ ...NOTHING, restaurants: 2, invoices: 1, failed: 1 });
      expect(await list()).toEqual([]);
      expect(await minutesLater(1)).toBeNull();
      expect(await minutesLater(59)).toBeNull();
      const retries = await Promise.all([minutesLater(60), minutesLater(60)]);
      expect(retries.filter(Boolean)).toEqual([{ ...NOTHING, restaurants: 2, invoices: 1 }]);
      expect(await minutesLater(180)).toBeNull(); // done, so there is nothing left to try again
      expect([...(await list()), ...(await list(BIZ_B))]).toHaveLength(2);
    }, 30_000);
  });

  it("is claimed once per billing day, from 04:00 in Bhutan, however many ask", async () => {
    const claims = await Promise.all([1, 2, 3].map(() => job.claimBillingDay(at("2027-03-08"))));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await job.claimBillingDay(new Date("2027-03-08T21:59:00Z"))).toBe(false); // 03:59 on the 9th
    expect(await job.claimBillingDay(new Date("2027-03-08T22:00:00Z"))).toBe(true);
    expect(await job.claimBillingDay(at("2027-03-08"))).toBe(false); // a server whose clock is behind
  });

  describe("when access ends", () => {
    const PAST = "2027-03-22";

    it("nobody notices while the plans are switched off; switched on, the same day is caught up", async () => {
      vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "");
      await run(PAST);
      await run(PAST);
      expect(await waiterSessions()).toBe(1);
      expect(cache.revalidateTag).not.toHaveBeenCalled();
      expect(await expiries()).toBe(0);
      expect(await queued()).toEqual(["invoice_issued"]); // nothing about an end
      expect((await stored()).handled).toBeNull();
      expect(await roles.requirePermission("order:view")).toMatchObject({ ok: true });

      vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "true");
      expect(await run(PAST)).toEqual({ ...NOTHING, restaurants: 1, expired: 1 });
      expect(await run(PAST)).toEqual({ ...NOTHING, restaurants: 1 });
      expect(await waiterSessions()).toBe(0);
      expect(cache.revalidateTag.mock.calls.filter(([tag]) => tag === `menu-${BIZ}`)).toHaveLength(1);
      expect(await expiries()).toBe(1);
      expect((await queued()).sort()).toEqual(["access_stopped", "invoice_issued"]);
    });

    it("keeps everybody in during the days of grace, and says that the plan ended once", async () => {
      await run("2027-03-08");
      await run("2027-03-15");
      await run("2027-03-21");
      expect(await waiterSessions()).toBe(1);
      expect(await queued()).toEqual(["due_soon", "plan_ended"]);
      expect(await expiries()).toBe(0);
    });

    it("is dealt with again after the next period", async () => {
      await run("2027-03-08");
      await run(PAST);
      await pay("2027-03-23");
      expect((await stored()).paid_until).toBe("2027-04-14");
      expect(await run("2027-03-24")).toEqual({ ...NOTHING, restaurants: 0 });
      await session.createSession(WAITER);
      expect(await run("2027-04-22")).toMatchObject({ expired: 1 });
      expect(await waiterSessions()).toBe(0);
      expect(await expiries()).toBe(2);
    });

    it("signs out the staff of a suspended restaurant too, without writing to its owner", async () => {
      await db.query(`UPDATE public.user_profiles SET status = 'rejected' WHERE id = $1`, [OWNER]);
      expect(await run(PAST)).toMatchObject({ expired: 1, invoices: 0 });
      expect(await waiterSessions()).toBe(0);
      expect(await queued()).toEqual([]);
    });
  });

  describe("a paid change of plan", () => {
    const toBasic = async () => {
      await set({ pending_plan: "basic" });
      await run("2027-03-08");
      await pay("2027-03-10");
      expect(await stored()).toMatchObject({ plan: "premium", pending_plan: "basic", paid_until: "2027-04-14" });
    };

    it("starts on its day: Basic, the staff signed out, the guests' pages read again", async () => {
      await toBasic();
      expect(await run(LAST)).toEqual({ ...NOTHING, restaurants: 0 });
      expect(await waiterSessions()).toBe(1);
      expect(await run("2027-03-15")).toEqual({ ...NOTHING, restaurants: 1, changesStarted: 1 });
      expect(await stored()).toMatchObject({ plan: "basic", pending_plan: null, settling: true });
      expect(await waiterSessions()).toBe(0);
      expect(cache.revalidateTag).toHaveBeenCalledWith(`menu-${BIZ}`, { expire: 0 });
      expect(await run("2027-03-15")).toEqual({ ...NOTHING, restaurants: 0 });
      expect((await events()).filter((e) => e.action === "subscription.plan.change")).toHaveLength(1);
    });

    it("waits while the plans are switched off", async () => {
      vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "");
      await toBasic();
      expect(await run("2027-03-15")).toEqual({ ...NOTHING, restaurants: 0 });
      expect(await stored()).toMatchObject({ plan: "premium", pending_plan: "basic" });
      expect(await waiterSessions()).toBe(1);
    });
  });

  it("a new restaurant hears nothing 3 months later while the go-live day is not set", async () => {
    const { rows } = await db.query<{ day: string }>(`SELECT to_char(public.billing_today() + 92, 'YYYY-MM-DD') AS day`);
    await set({ paid_until: "2099-12-31" });
    expect(await run(rows[0].day)).toEqual({ ...NOTHING, restaurants: 0 });
    expect(await stored(BIZ_B)).toMatchObject({ plan: "premium", paid_until: "2099-12-31" });
    expect(await read.readStanding(BIZ_B, at(rows[0].day))).toMatchObject({ renewal: null, summary: { paidUntil: null } });
    expect([...(await list(BIZ_B)), ...(await queued(BIZ_B))]).toEqual([]);
  });

  describe("the queue", () => {
    it("takes one notice per payment, also for an upgrade that does not move the end date; a second one is no error", async () => {
      await set({ plan: "basic" });
      const shown = (await read.getRestaurantBilling(BIZ, at("2027-03-01")))!.offers.upgrade!;
      await billing.issueUpgrade({ businessId: BIZ, newPeriod: null, shown }, THEM, at("2027-03-01"));
      await pay("2027-03-01");
      await run("2027-03-08");
      await pay("2027-03-09");
      expect((await queued()).filter((kind) => kind === "payment_received")).toHaveLength(2);

      const { rows } = await db.query<{ payment_id: string }>(`SELECT payment_id FROM public.billing_notices WHERE kind = 'payment_received' LIMIT 1`);
      const before = (await queued()).length;
      await notices.queueNotice(db, BIZ, { kind: "payment_received", paymentId: rows[0].payment_id });
      await notices.queueNotice(db, BIZ, { kind: "due_soon", paidUntil: LAST });
      expect(await queued()).toHaveLength(before);
    });

    it("tells us once what the owner chose in the end, and not what we chose for them", async () => {
      const choose = (plan: "basic" | "premium", period: "monthly" | "yearly", audit: AuditContext) => billing.chooseNext({ businessId: BIZ, plan, period }, audit, at("2027-03-01"));
      await choose("basic", "monthly", US);
      expect(await queued()).toEqual([]);
      await choose("premium", "yearly", THEM);
      await choose("basic", "yearly", THEM);
      expect(await queued()).toEqual(["change_requested"]);
      expect(await mailer.deliverBillingMail(at("2027-03-01"))).toEqual({ sent: 1, failed: 0, dropped: 0 });
      expect(mail.sendEmail.mock.calls[0][0]).toMatchObject({ to: "support@example.test", subject: "Cafe A chose Basic, yearly for the next renewal" });
      await choose("premium", "yearly", THEM);
      expect(await queued()).toEqual(["change_requested", "change_requested"]);
    });
  });

  describe("sending", () => {
    const deliver = (day: Day) => mailer.deliverBillingMail(at(day));
    const sent = (): Mail[] => mail.sendEmail.mock.calls.map(([message]) => message as Mail);
    const texts = () => sent().map((message) => message.text);

    it("tells the owner each thing once, in words that are true on that day", async () => {
      await run("2027-03-08");
      expect(await Promise.all([deliver("2027-03-08"), deliver("2027-03-08")]).then((all) => all.reduce((n, r) => n + r.sent, 0))).toBe(1);
      const { number } = (await invoices())[0];
      expect(sent()[0]).toMatchObject({ to: "owner@example.test", subject: "Your plan renews on 15 Mar 2027" });
      expect(texts()[0]).toBe(
        [
          "Your plan renews on 15 Mar 2027.",
          `Pay invoice ${number} (Nu. 1,480.00) by 14 Mar 2027 to keep using Toh Zawa Sho.`,
          "How to pay: transfer the amount and give the invoice number as the payment reference.",
          "Test Bank: Test Account, 000111",
          "Open Billing: https://example.test/owner-dashboard/billing",
          "Toh Zawa Sho",
        ].join("\n\n"),
      );
      await run("2027-03-16");
      await deliver("2027-03-16");
      expect(sent()[1].subject).toBe("Your plan ended on 14 Mar 2027");
      expect(texts()[1]).toContain(`Pay invoice ${number} (Nu. 1,480.00) by 21 Mar 2027. Without it, access stops on 22 Mar 2027.`);
      await run("2027-03-22");
      await deliver("2027-03-22");
      expect(sent()[2].subject).toBe("Your access to Toh Zawa Sho has stopped");
      expect(texts()[2]).toContain("Your menu, tables and records are safe.");
      await pay("2027-03-23");
      await deliver("2027-03-23");
      expect(sent()[3].subject).toBe("We received your payment of Nu. 1,480.00");
      expect(texts()[3]).toContain("Your plan is Premium, monthly. It is paid until 14 Apr 2027.");
      expect(await deliver("2027-03-23")).toEqual({ sent: 0, failed: 0, dropped: 0 });
      expect(sent()).toHaveLength(4);
    });

    it("names a trial, and an invoice issued by hand", async () => {
      await set({ trial_ends_on: LAST });
      await run("2027-03-08");
      await billing.issueCorrection({ businessId: BIZ, amount: 250, description: "Setup <help>" }, US, at("2027-03-08"));
      await deliver("2027-03-08");
      expect(sent().map((m) => m.subject).sort()).toEqual(["Invoice TZS-2027-0002: Nu. 250.00", "Your free trial ends on 14 Mar 2027"]);
      const invoice = sent().find((m) => m.subject.startsWith("Invoice"))!;
      expect(invoice.text).toContain("It is for: Setup <help>.");
      expect(invoice.html).toContain("Setup &lt;help&gt;.");
      expect(invoice.html).not.toContain("<help>");
    });

    it("is off by default and while our own details are missing: nothing goes out, and after 3 days it is dropped", async () => {
      await run("2027-03-08");
      vi.stubEnv("BILLING_EMAILS_ENABLED", "");
      expect(await deliver("2027-03-08")).toEqual({ sent: 0, failed: 0, dropped: 0 });
      vi.stubEnv("BILLING_EMAILS_ENABLED", "true");
      company.missing = ["bank account"];
      expect(await deliver("2027-03-08")).toEqual({ sent: 0, failed: 0, dropped: 0 });
      vi.stubEnv("BILLING_EMAILS_ENABLED", "");
      await db.query(`UPDATE public.billing_notices SET created_at = now() - interval '73 hours'`);
      expect(await deliver("2027-03-08")).toEqual({ sent: 0, failed: 0, dropped: 1 });
      vi.stubEnv("BILLING_EMAILS_ENABLED", "true");
      company.missing = [];
      expect(await deliver("2027-03-08")).toEqual({ sent: 0, failed: 0, dropped: 0 });
      await run("2027-03-08"); // and is not queued again for the same days
      expect(await deliver("2027-03-08")).toMatchObject({ sent: 0 });
      expect(mail.sendEmail).not.toHaveBeenCalled();
    });

    it("drops what is no longer true: paid since, taken back since, suspended since", async () => {
      await run("2027-03-08");
      await pay("2027-03-09");
      expect(await deliver("2027-03-09")).toEqual({ sent: 1, failed: 0, dropped: 1 });
      expect(sent()[0].subject).toContain("We received your payment");

      await set({ paid_until: LAST }, BIZ_B);
      await run("2027-03-10");
      await pay("2027-03-10", BIZ_B);
      const { rows } = await db.query<{ id: string }>(`SELECT p.id FROM public.subscription_payments p JOIN public.subscription_invoices i ON i.id = p.invoice_id WHERE i.business_id = $1`, [BIZ_B]);
      await billing.reversePayment({ paymentId: rows[0].id, reason: "Wrong restaurant" }, US, at("2027-03-10"));
      await db.query(`UPDATE public.user_profiles SET status = 'rejected' WHERE id = $1`, [OWNER_B]);
      expect(await deliver("2027-03-10")).toEqual({ sent: 0, failed: 0, dropped: 2 });
    });

    it("tries again later when it fails, and says so without the address", async () => {
      await run("2027-03-08");
      mail.sendEmail.mockResolvedValueOnce({ success: false, error: "No connection" }).mockRejectedValueOnce(new Error("No connection"));
      expect(await deliver("2027-03-08")).toEqual({ sent: 0, failed: 1, dropped: 0 });
      expect(await deliver("2027-03-08")).toEqual({ sent: 0, failed: 0, dropped: 0 }); // not before its wait is over
      const again = () => db.query(`UPDATE public.billing_notices SET next_attempt_at = now()`);
      await again();
      expect(await deliver("2027-03-08")).toEqual({ sent: 0, failed: 1, dropped: 0 });
      await again();
      expect(await deliver("2027-03-08")).toEqual({ sent: 1, failed: 0, dropped: 0 });
    });

    it("does not send a button that leads nowhere", async () => {
      await run("2027-03-08");
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
      expect(await deliver("2027-03-08")).toEqual({ sent: 0, failed: 1, dropped: 0 });
      expect(mail.sendEmail).not.toHaveBeenCalled();
    });

    it("runs with the tick", async () => {
      expect(await tick.runTick()).toMatchObject({ ran: true, housekeeping: { billing: { failed: 0 } }, billingMail: { sent: 0, failed: 0, dropped: 0 } });
      expect(await tick.runTick()).toMatchObject({ ran: true, housekeeping: { billing: null } });
    });
  });
});
