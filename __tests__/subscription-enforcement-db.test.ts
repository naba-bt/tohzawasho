import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import pg from "pg";

// What a restaurant may do on its plan, against a REAL Postgres (docs/plans/subscription-plans.md, 12.5 and 15): real sessions,
// the real permission check, the real money and table services. Only the framework around them is replaced. Staff signing in with
// Google is in google-signin-db.test.ts and accepting an invitation in invites-db.test.ts. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: () => Promise<unknown>) => fn }));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn(), subscribe: vi.fn(), broadcast: vi.fn() }));

const SUPER = "11111111-0000-4000-8000-000000000001";
const OWNER = "11111111-0000-4000-8000-0000000000a1";
const MANAGER = "11111111-0000-4000-8000-0000000000a2"; // the restaurant's admin
const WAITER = "11111111-0000-4000-8000-0000000000a4";
const COOK = "11111111-0000-4000-8000-0000000000a5";
const BIZ = "22222222-0000-4000-8000-00000000000a";
const T1 = "33333333-1111-4000-8000-000000000001";
const T2 = "33333333-1111-4000-8000-000000000002";
const CAT = "66666666-0000-4000-8000-000000000001";
const MOMO = "44444444-1111-4000-8000-000000000001";
const MOMO_R = "55555555-1111-4000-8000-000000000001";
const PASSWORD = "Password123!";

const NOT_IN_PLAN = "Your plan does not include this";
const HAS_ENDED = "Your subscription has ended";
const NOT_TO_SETTLE = "This order is not part of the bills you can still settle";
const MENU_UNAVAILABLE = "This menu is not available right now";

suite("what a restaurant's plan allows (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let session: typeof import("@/lib/auth/session");
  let orders: typeof import("@/lib/actions/order/actions");
  let payments: typeof import("@/lib/actions/payment/actions");
  let tables: typeof import("@/lib/actions/session/actions");
  let tableAdmin: typeof import("@/lib/actions/table/actions");
  let menu: typeof import("@/lib/actions/menu/actions");
  let staff: typeof import("@/lib/actions/employee/actions");
  let settings: typeof import("@/lib/actions/settings/actions");
  let calls: typeof import("@/lib/actions/waiter-call/actions");
  let analytics: typeof import("@/lib/actions/analytics/actions");
  let profile: typeof import("@/lib/actions/profile/actions");
  let platform: typeof import("@/lib/actions/admin/actions");
  let guestCalls: typeof import("@/lib/sessions/waiter-call");
  let guestTables: typeof import("@/lib/sessions/service");
  let orderService: typeof import("@/lib/orders/service");
  let push: typeof import("@/lib/push/service");
  let plans: typeof import("@/lib/plans/subscription");
  let mine: typeof import("@/lib/actions/subscription/actions");
  let banner: typeof import("@/lib/plans/banner");
  let login: typeof import("@/app/api/auth/login/route");
  let attention: typeof import("@/app/api/staff/attention/route");
  let reminder: typeof import("@/app/api/staff/billing-reminder/route");
  let queue: typeof import("@/app/api/staff/station-queue/route");
  let tableMenu: typeof import("@/app/api/t/[token]/availability/route");
  let restaurantMenu: typeof import("@/app/api/r/[businessId]/availability/route");

  beforeAll(async () => {
    dbName = `tzs_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    // As on the server. orders.created_at is stored by the database's own clock, so elsewhere a new bill would look hours old.
    await admin.query(`ALTER DATABASE ${dbName} SET timezone TO 'UTC'`);
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    process.env.DATABASE_URL = url.toString();
    db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const files = readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
    session = await import("@/lib/auth/session");
    orders = await import("@/lib/actions/order/actions");
    payments = await import("@/lib/actions/payment/actions");
    tables = await import("@/lib/actions/session/actions");
    tableAdmin = await import("@/lib/actions/table/actions");
    menu = await import("@/lib/actions/menu/actions");
    staff = await import("@/lib/actions/employee/actions");
    settings = await import("@/lib/actions/settings/actions");
    calls = await import("@/lib/actions/waiter-call/actions");
    analytics = await import("@/lib/actions/analytics/actions");
    profile = await import("@/lib/actions/profile/actions");
    platform = await import("@/lib/actions/admin/actions");
    guestCalls = await import("@/lib/sessions/waiter-call");
    guestTables = await import("@/lib/sessions/service");
    orderService = await import("@/lib/orders/service");
    push = await import("@/lib/push/service");
    plans = await import("@/lib/plans/subscription");
    mine = await import("@/lib/actions/subscription/actions");
    banner = await import("@/lib/plans/banner");
    login = await import("@/app/api/auth/login/route");
    attention = await import("@/app/api/staff/attention/route");
    reminder = await import("@/app/api/staff/billing-reminder/route");
    queue = await import("@/app/api/staff/station-queue/route");
    tableMenu = await import("@/app/api/t/[token]/availability/route");
    restaurantMenu = await import("@/app/api/r/[businessId]/availability/route");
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

  const hash = bcrypt.hashSync(PASSWORD, 4);
  const addUser = async (id: string, email: string, role: string, employer: string | null = null, username: string | null = null) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, 'Cafe A', '17000000', $2, 'approved', false, $3, $4)`,
      [id, role, employer, username],
    );
  };

  beforeEach(async () => {
    vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "true");
    vi.stubEnv("COMBINED_BILLING_ENABLED", "true");
    vi.stubEnv("PASSWORD_LOGIN_ROLES", "");
    jar.clear();
    await db.query(
      `TRUNCATE public.sessions, public.auth_attempts, public.waiter_calls, public.waiter_call_requests, public.notification_outbox, public.push_subscriptions,
                public.table_sessions, public.order_items, public.order_submissions, public.checkout_requests, public.payments, public.payment_groups,
                public.orders, public.restaurant_tables, public.menu_items, public.menu_categories, public.business_information,
                public.user_profiles, public.users CASCADE`,
    );
    await addUser(SUPER, "super@example.test", "super-admin");
    await addUser(OWNER, "owner@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 0, 0)`, [BIZ, OWNER]);
    await addUser(MANAGER, "manager@example.test", "restaurant-admin", BIZ);
    await addUser(WAITER, "karma@tzs.internal", "waiter", BIZ, "karma");
    await addUser(COOK, "dorji@tzs.internal", "kitchen", BIZ, "dorji");
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $2, 'Food')`, [CAT, BIZ]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $2, 'Pork Momo')`, [MOMO, CAT]);
    await db.query(`INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $2, 'Regular', 100)`, [MOMO_R, MOMO]);
    await db.query(`UPDATE public.business_settings SET waiter_call_enabled = true, customer_ordering_enabled = true WHERE business_id = $1`, [BIZ]);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  // --- the restaurant's subscription ------------------------------------------------------------------------------------

  type Row = { plan: "basic" | "premium"; paid_until: string; pending_plan?: string | null; pending_from?: string | null; basic_since?: string | null };
  const setSubscription = (row: Row) =>
    db.query(
      `UPDATE public.subscriptions
          SET plan = $2, period = 'monthly', paid_until = $3, trial_ends_on = NULL, grace_days = 7, cancelled_at = NULL,
              pending_plan = $4, pending_period = NULL, pending_from = $5, basic_since = $6
        WHERE business_id = $1`,
      [BIZ, row.plan, row.paid_until, row.pending_plan ?? null, row.pending_from ?? null, row.basic_since ?? null],
    );
  const day = async (offset: number): Promise<string> =>
    (await db.query(`SELECT to_char(public.billing_today() + $1::int, 'YYYY-MM-DD') AS d`, [offset])).rows[0].d;
  const premium = async () => setSubscription({ plan: "premium", paid_until: await day(20) });
  const basic = async () => setSubscription({ plan: "basic", paid_until: await day(20) });
  const ended = async () => setSubscription({ plan: "premium", paid_until: await day(-8) }); // the 7 days of grace are over too
  /** The restaurant moves to Basic at this moment: what was open before it can still be settled. */
  const switchToBasic = async () => {
    const { rows } = await db.query(`SELECT clock_timestamp() AS now`);
    await setSubscription({ plan: "basic", paid_until: await day(20), basic_since: rows[0].now });
  };

  const signIn = async (userId: string) => {
    jar.clear();
    await session.createSession(userId);
  };
  type Answer = { success: boolean; error?: string };
  const errorOf = async (run: Promise<Answer>) => (await run).error;

  // --- orders, made by the service itself so a test can have one on any plan ---------------------------------------------

  const served = async (tableId = T1): Promise<{ id: string; total: number }> => {
    const placed = await orderService.placeStaffOrder({
      businessId: BIZ, userId: OWNER, tableId, specialNote: null, gstRate: 0, serviceChargeRate: 0, clientRequestId: `req-${randomUUID()}`,
      lines: [{ menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 1, note: null }],
    });
    if (!placed.ok) throw new Error(placed.error);
    for (const line of (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1`, [placed.order.id])).rows) {
      const r = await orderService.setLineStatus({ businessId: BIZ, orderId: placed.order.id, role: "restaurant-owner", lineId: line.id, menuItemId: MOMO, sizeId: MOMO_R, status: "served" });
      if (!r.ok) throw new Error(r.error);
    }
    return { id: placed.order.id, total: Number(placed.order.total) };
  };
  const seated = async (tableId: string, orderId: string | null): Promise<string> =>
    (await db.query(`INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, order_id) VALUES ($1, $2, 'open', 'staff_accept', $3) RETURNING id`, [BIZ, tableId, orderId])).rows[0].id;
  const statusOf = async (orderId: string) => (await db.query(`SELECT payment_status FROM public.orders WHERE id = $1`, [orderId])).rows[0].payment_status as string;
  const sessionStatus = async (id: string) => (await db.query(`SELECT status FROM public.table_sessions WHERE id = $1`, [id])).rows[0].status as string;
  const cash = (amount: number) => [{ participant_id: "p1", person_index: 1, phone_number: "17123456", bank_name: "Cash" as const, journal_number: null, amount }];

  const pay = async (order: { id: string; total: number }) => {
    const quoted = await payments.getCheckoutQuote(order.id);
    // The quote itself is refused where taking the payment is, so a refusal shows whichever comes first.
    return payments.recordPayment({
      order_id: order.id, request_id: randomUUID(), quote_fingerprint: (quoted as { quote?: { fingerprint: string } }).quote?.fingerprint ?? "not-quoted",
      payment_mode: "pay_all", split_strategy: "none", participants: cash(order.total),
    } as never);
  };
  const payTogether = async (list: Array<{ id: string; total: number }>) => {
    const ids = list.map((o) => o.id);
    const reviewed = await payments.getCombinedReview(ids);
    return payments.recordCombined({
      order_ids: ids, request_id: randomUUID(), quote_fingerprint: reviewed.review?.fingerprint ?? "not-quoted",
      participants: cash(list.reduce((sum, o) => sum + o.total, 0)),
    } as never);
  };
  const writeOff = (order: { id: string; total: number }) => tables.writeOffUnpaidTab({ orderId: order.id, note: "walked out", expectedTotal: order.total });

  const tokenOf = async (tableId: string) => (await db.query(`SELECT public_token FROM public.restaurant_tables WHERE id = $1`, [tableId])).rows[0].public_token as string;
  const guestCallsWaiter = () => guestCalls.placeCall({ tableId: T1, keys: ["a".repeat(64)], clientRequestId: `req-${randomUUID()}` });
  const signInWithPassword = async (who: string) => {
    jar.clear();
    const response = await login.POST(new NextRequest("http://localhost/api/auth/login", { method: "POST", body: JSON.stringify({ emailOrPhone: who, password: PASSWORD }), headers: { "content-type": "application/json" } }));
    return { status: response.status, body: (await response.json()) as { success: boolean; error?: string }, signedIn: jar.has(session.SESSION_COOKIE) };
  };

  /** What only Premium includes, one action per area. */
  const premiumOnly = (): Array<[string, () => Promise<Answer>]> => [
    ["take an order", () => orders.createOrder({ table_id: T1, items: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }] })],
    ["take a payment", () => payments.recordPayment({ order_id: randomUUID(), request_id: randomUUID(), quote_fingerprint: "x", payment_mode: "pay_all", split_strategy: "none", participants: cash(100) } as never)],
    ["see the payments", () => payments.getPaymentHistory()],
    ["see the figures", () => analytics.getRevenueAnalytics({})],
    ["add staff", () => staff.createWaiter({ username: "pema", password: PASSWORD, role: "waiter" })],
    ["change the ordering settings", () => settings.setOrderingPaused(true)],
    ["see the phone orders", () => tables.getSessionBoard()],
  ];
  /** What Basic includes. */
  const basicList = (): Array<[string, () => Promise<Answer>]> => [
    ["edit the menu", () => menu.createMenuCategory({ name: "Drinks" })],
    ["add a table", () => tableAdmin.createTable({ table_number: "T9" })],
    ["switch waiter calls on and off", () => calls.setWaiterCallEnabled(true)],
  ];

  describe("Basic", () => {
    beforeEach(basic);

    it("refuses the owner everything that is Premium, and changes nothing", async () => {
      await signIn(OWNER);
      for (const [what, run] of premiumOnly()) expect(await errorOf(run()), what).toBe(NOT_IN_PLAN);
      expect((await db.query(`SELECT (SELECT count(*)::int FROM public.orders) AS orders, (SELECT count(*)::int FROM public.user_profiles WHERE role = 'waiter') AS waiters`)).rows[0]).toEqual({ orders: 0, waiters: 1 });
    });

    it("gives the owner the menu, the tables and the waiter calls", async () => {
      await signIn(OWNER);
      for (const [what, run] of basicList()) expect((await run()).success, what).toBe(true);
      expect((await profile.getProfileData()).success).toBe(true);
    });

    it("lets a guest call a waiter; the owner sees the call, and no orders, and answers it", async () => {
      await served(); // an order from before: not theirs to see any more
      expect(await guestCallsWaiter()).toMatchObject({ ok: true });
      await signIn(OWNER);
      const response = await attention.GET();
      expect(response.status).toBe(200);
      const { items, plan } = (await response.json()) as { items: Array<{ kind: string; id: string }>; plan: string };
      expect(plan).toBe("basic");
      expect(items.map((i) => i.kind)).toEqual(["waiter_call"]);
      const callId = (await db.query(`SELECT id FROM public.waiter_calls`)).rows[0].id;
      expect(await calls.answerWaiterCall({ callId, answer: "done" })).toMatchObject({ success: true, state: "done" });
    });

    it("keeps the menu open to guests, without ordering from the phone", async () => {
      const token = await tokenOf(T1);
      const live = await (await tableMenu.GET(new Request("http://localhost"), { params: Promise.resolve({ token }) })).json();
      expect(live).toMatchObject({ ordering: { enabled: false, waiterCall: true } });
      expect(live).not.toHaveProperty("unavailable");
      const page = await tableAdmin.getPublicMenuDataByToken(token);
      expect(page.success).toBe(true);
      expect(page.data?.restaurant.ordering_enabled).toBe(false);
      expect(await guestTables.checkOrderingAvailable(db, BIZ, T1)).toEqual({ ok: false, reason: "not_available" });
      expect(await guestTables.customerOrderingOn(db, BIZ)).toBe(false);
      // The restaurant's own switch is left alone, for when it is back on Premium.
      expect((await db.query(`SELECT customer_ordering_enabled AS on FROM public.business_settings WHERE business_id = $1`, [BIZ])).rows[0].on).toBe(true);
    });

    it("cannot be given ordering from phones by the platform, which can still switch it off", async () => {
      await signIn(SUPER);
      expect((await platform.setRestaurantCustomerOrdering(BIZ, false)).success).toBe(true);
      expect(await errorOf(platform.setRestaurantCustomerOrdering(BIZ, true))).toMatch(/part of Premium/);
      await premium();
      expect((await platform.setRestaurantCustomerOrdering(BIZ, true)).success).toBe(true);
    });
  });

  describe("staff accounts", () => {
    it("are signed out when the restaurant leaves Premium, and come back by themselves with it", async () => {
      for (const who of [MANAGER, WAITER]) {
        await premium();
        await signIn(who);
        const token = jar.get(session.SESSION_COOKIE)!;
        expect((await session.getUserByToken(token))?.id).toBe(who);
        for (const leave of [basic, ended]) {
          await leave();
          expect(await session.getUserByToken(token)).toBeNull();
          expect(await session.getContextByToken(token)).toBeNull();
          expect(await errorOf(orders.createOrder({ table_id: T1, items: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }] }))).toBeTruthy();
        }
        await premium();
        expect((await session.getUserByToken(token))?.id).toBe(who); // the account and the session were kept
      }
    });

    it("have a screen open: it is told, so that it loads its page again and they get to the login page", async () => {
      const alerts = async () => (await attention.GET()).json() as Promise<{ success: boolean; plan: string | null }>;
      const kitchen = async () => (await queue.GET(new NextRequest("http://localhost/api/staff/station-queue?station=kitchen"))).json() as Promise<{ success: boolean; plan?: string | null }>;
      for (const [who, read] of [[MANAGER, alerts], [WAITER, alerts], [COOK, kitchen]] as const) {
        await premium();
        await signIn(who);
        const open = await read();
        expect(open.success, who).toBe(true);
        expect(open.plan ?? "premium").toBe("premium");
        for (const leave of [basic, ended]) {
          await leave();
          expect(await read(), who).toMatchObject({ success: false, plan: "none" });
        }
      }
      vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "");
      jar.clear();
      expect(await alerts()).toMatchObject({ success: false, plan: "premium" }); // while off, as it always was
    });

    it("cannot sign in with the right password, and are told why; a wrong one says only that it is wrong", async () => {
      await basic();
      expect(await signInWithPassword("karma")).toEqual({ status: 403, signedIn: false, body: { success: false, error: "Your restaurant's plan does not include staff accounts. Ask the owner." } });
      await ended();
      expect(await signInWithPassword("karma")).toEqual({ status: 403, signedIn: false, body: { success: false, error: "Your restaurant's subscription has ended. Ask the owner." } });
      await premium();
      expect(await signInWithPassword("karma")).toMatchObject({ status: 200, signedIn: true });
    });

    it("never include the owner or the platform: both sign in whatever the plan", async () => {
      for (const set of [basic, ended]) {
        await set();
        expect(await signInWithPassword("owner@example.test")).toMatchObject({ status: 200, signedIn: true });
        expect(await signInWithPassword("super@example.test")).toMatchObject({ status: 200, signedIn: true });
      }
    });
  });

  describe("an open page asking for its billing reminder", () => {
    const asked = async () => {
      const response = await reminder.GET();
      return [response.status, response.headers.get("cache-control"), (await response.json()).banner?.kind ?? null];
    };
    const paidUntil = async (offset: number) => setSubscription({ plan: "premium", paid_until: await day(offset) });

    it("learns that payment is due and that the days of grace have begun, while the plan stays Premium", async () => {
      await signIn(OWNER);
      for (const [offset, kind] of [[7, null], [6, "due_soon"], [0, "due_soon"], [-1, "grace"], [-7, "grace"], [-8, "ended"]] as const) {
        await paidUntil(offset);
        expect(await asked(), String(offset)).toEqual([200, "no-store", kind]);
      }
    });

    it("is told the same as the page shows, and the invoice only when they may see the subscription", async () => {
      await paidUntil(-1);
      for (const who of [OWNER, MANAGER]) {
        await signIn(who);
        expect((await (await reminder.GET()).json()).banner, who).toEqual(JSON.parse(JSON.stringify(await banner.readBanner())));
      }
    });

    it("tells staff, and someone who is not signed in, nothing", async () => {
      await paidUntil(-1);
      for (const who of [WAITER, COOK]) {
        await signIn(who);
        expect(await asked(), who).toEqual([200, "no-store", null]);
      }
      jar.clear();
      expect(await asked()).toEqual([200, "no-store", null]);
    });
  });

  describe("after the subscription has ended", () => {
    it("refuses the owner everything except Billing and the Profile", async () => {
      await ended();
      await signIn(OWNER);
      for (const [what, run] of [...premiumOnly(), ...basicList()]) expect(await errorOf(run()), what).toBe(HAS_ENDED);
      const refused = await attention.GET();
      expect([refused.status, (await refused.json()).plan]).toEqual([403, "none"]); // an open screen learns it here
      expect((await mine.getMySubscription()).success).toBe(true);
      expect(await banner.readBanner()).toMatchObject({ kind: "ended", late: true });
      expect((await profile.getProfileData()).success).toBe(true);
    });

    it("shows guests that the menu is not available, on every way in, and nothing of it", async () => {
      await ended();
      const token = await tokenOf(T1);
      expect(await tableAdmin.getPublicMenuDataByToken(token)).toEqual({ success: false, error: MENU_UNAVAILABLE });
      expect(await tableAdmin.getPublicMenuData(BIZ, T1)).toEqual({ success: false, error: MENU_UNAVAILABLE });
      expect(await tableAdmin.getPublicRestaurantMenu(BIZ)).toEqual({ success: false, error: MENU_UNAVAILABLE });
      const byTable = await (await tableMenu.GET(new Request("http://localhost"), { params: Promise.resolve({ token }) })).json();
      expect(byTable).toEqual({ soldOut: [], ordering: { enabled: false, paused: false, waiterCall: false, toGo: false }, unavailable: true });
      const byRestaurant = await (await restaurantMenu.GET(new Request("http://localhost"), { params: Promise.resolve({ businessId: BIZ }) })).json();
      expect(byRestaurant).toEqual({ soldOut: [], unavailable: true });
      expect(await guestCallsWaiter()).toMatchObject({ ok: false, reason: "switched_off" });
      expect(await guestTables.checkOrderingAvailable(db, BIZ, T1)).toEqual({ ok: false, reason: "not_available" });
      await premium();
      expect((await tableAdmin.getPublicMenuDataByToken(token)).success).toBe(true);
    });

    it("comes only after the seven days of grace: the last of them still has everything", async () => {
      await setSubscription({ plan: "premium", paid_until: await day(-7) });
      expect(await plans.readPlanAccess(BIZ)).toEqual({ plan: "premium", settleBefore: null });
      await setSubscription({ plan: "premium", paid_until: await day(-8) });
      expect(await plans.readPlanAccess(BIZ)).toEqual({ plan: "none", settleBefore: null });
    });

    it("is also the answer for a restaurant that somehow has no subscription", async () => {
      await db.query(`DELETE FROM public.subscriptions WHERE business_id = $1`, [BIZ]);
      expect(await plans.readPlanAccess(BIZ)).toEqual({ plan: "none", settleBefore: null });
    });
  });

  describe("bills that were open at the switch to Basic", () => {
    it("can be paid or written off by the owner", async () => {
      const [a, b] = [await served(T1), await served(T2)];
      await switchToBasic();
      await signIn(OWNER);
      expect(await pay(a)).toMatchObject({ success: true });
      expect(await statusOf(a.id)).toBe("completed");
      expect(await writeOff(b)).toMatchObject({ success: true });
      expect(await statusOf(b.id)).toBe("written_off");
    });

    it("can be paid together, and a group can be closed with or without a bill", async () => {
      const [a, b] = [await served(T1), await served(T2)];
      const [withBill, without] = [await seated(T1, a.id), await seated(T2, null)];
      await switchToBasic();
      await signIn(OWNER);
      expect(await tables.closeTable({ tableId: T1, sessionId: withBill })).toMatchObject({ success: true });
      expect(await sessionStatus(withBill)).toBe("closed");
      expect(await tables.closeTable({ tableId: T2, sessionId: without })).toMatchObject({ success: true });
      expect(await payTogether([a, b])).toMatchObject({ success: true });
      expect([await statusOf(a.id), await statusOf(b.id)]).toEqual(["completed", "completed"]);
    });

    it("are the only ones: a bill made after the switch is refused by each action, and nothing happens to it", async () => {
      const old = await served(T1);
      await switchToBasic();
      const late = await served(T2);
      const group = await seated(T2, late.id);
      await signIn(OWNER);
      expect(await errorOf(pay(late))).toBe(NOT_TO_SETTLE);
      expect(await errorOf(payTogether([old, late]))).toBe(NOT_TO_SETTLE); // one of the two is enough
      expect(await errorOf(writeOff(late))).toBe(NOT_TO_SETTLE);
      expect(await errorOf(tables.closeTable({ tableId: T2, sessionId: group }))).toBe(NOT_TO_SETTLE);
      expect(await errorOf(tables.cancelOrder({ sessionId: group, expectedOrderId: late.id }))).toBe(NOT_TO_SETTLE);
      expect(await errorOf(tables.seatNextGroup({ sessionId: group, expectedOrderId: late.id }))).toBe(NOT_TO_SETTLE);
      expect([await statusOf(old.id), await statusOf(late.id), await sessionStatus(group)]).toEqual(["pending", "pending", "open"]);
    });

    it("are paid once: the same payment sent again gets its first answer, another one is refused", async () => {
      const order = await served();
      await switchToBasic();
      await signIn(OWNER);
      const quoted = (await payments.getCheckoutQuote(order.id)) as { quote?: { fingerprint: string } };
      const send = (requestId: string, payer: object = {}) =>
        payments.recordPayment({ order_id: order.id, request_id: requestId, quote_fingerprint: quoted.quote!.fingerprint, payment_mode: "pay_all", split_strategy: "none", participants: [{ ...cash(order.total)[0], ...payer }] } as never);
      const requestId = randomUUID();
      expect(await send(requestId)).toMatchObject({ success: true });
      expect(await send(requestId)).toMatchObject({ success: true });
      expect(await send(randomUUID(), { bank_name: "mBOB", journal_number: "JRN-2" })).toMatchObject({ success: false, error: "A different payment is already recorded for this order" });
      expect((await writeOff(order)).success).toBe(false);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.payments`)).rows[0].n).toBe(1);
    });

    it("are listed with what is left to settle: not what is paid, closed or from after the switch", async () => {
      const [unpaid, paid] = [await served(T1), await served(T2)];
      const [withBill, gone] = [await seated(T1, unpaid.id), await seated(T2, paid.id)];
      await signIn(OWNER);
      await premium();
      expect(await pay(paid)).toMatchObject({ success: true });
      const alone = await seated(T2, null); // the next guests at the table that has paid
      expect((await mine.getOpenBills()).success).toBe(false); // nothing is listed while the plan is Premium
      expect(await sessionStatus(gone)).toBe("closed");
      await switchToBasic();
      const later = (await db.query(`INSERT INTO public.restaurant_tables (business_id, table_number) VALUES ($1, 'T3') RETURNING id`, [BIZ])).rows[0].id as string;
      await served(later);
      const answer = await mine.getOpenBills();
      if (!answer.success) throw new Error(answer.error);
      expect(answer.data.bills).toMatchObject([{ orderId: unpaid.id, takeaway: false, tableNumber: "T1", total: 100, items: [{ item_name: "Pork Momo", status: "served" }] }]);
      expect(answer.data.visits).toMatchObject([{ sessionId: alone, tableId: T2, tableNumber: "T2" }]);
      expect(await sessionStatus(withBill)).toBe("open"); // it has its bill in the list, not a line of its own
      const until = (await db.query(`SELECT basic_since + interval '7 days' AS until FROM public.subscriptions WHERE business_id = $1`, [BIZ])).rows[0].until as Date;
      expect(answer.data.until).toBe(new Date(until).toISOString());

      expect(await banner.readBanner()).toMatchObject({ kind: "settle", opens: true, text: "You have 1 open bill from before you moved to Basic." });
      expect(await pay(unpaid)).toMatchObject({ success: true });
      expect(await tables.closeTable({ tableId: T2, sessionId: alone })).toMatchObject({ success: true });
      expect(await mine.getOpenBills()).toEqual({ success: false, error: "Not found" });
      expect(await banner.readBanner()).toBeNull();
    });

    it("with a dish nobody marked as served: it can be, for these bills only, and is then paid", async () => {
      const cooking = async (tableId: string) => {
        const order = await served(tableId);
        await db.query(`UPDATE public.order_items SET status = 'preparing', served_at = NULL WHERE order_id = $1`, [order.id]);
        await db.query(`UPDATE public.orders SET items = jsonb_set(items, '{0,status}', '"preparing"') WHERE id = $1`, [order.id]);
        return order;
      };
      const old = await cooking(T1);
      await signIn(OWNER);
      await premium();
      expect(await mine.markServedToSettle(old.id)).toEqual({ ok: false, error: "This bill is settled on the Orders page" });
      await switchToBasic();
      const late = await cooking(T2);
      expect((await pay(old)).success).toBe(false); // why it is needed
      expect(await mine.markServedToSettle(late.id)).toEqual({ ok: false, error: NOT_TO_SETTLE });
      expect(await mine.markServedToSettle("not-an-id")).toMatchObject({ ok: false });
      expect(await mine.markServedToSettle(old.id)).toMatchObject({ ok: true, total: 100, items: [{ status: "served" }] });
      expect((await db.query(`SELECT order_id, status FROM public.order_items ORDER BY status`)).rows).toEqual([{ order_id: late.id, status: "preparing" }, { order_id: old.id, status: "served" }]);
      // On the record by itself, whether the payment follows or not; and only the one that changed something.
      const recorded = `SELECT actor_id, target_id, detail FROM public.audit_log WHERE action = 'order.settle.serve'`;
      const once = [{ actor_id: OWNER, target_id: old.id, detail: { table: expect.any(String), lines: [expect.stringMatching(/^1 × /)] } }];
      expect((await db.query(recorded)).rows).toEqual(once);
      expect((await mine.markServedToSettle(old.id)).ok).toBe(true); // tapped twice
      expect((await db.query(recorded)).rows).toEqual(once);
      expect(await pay(old)).toMatchObject({ success: true });
      expect((await mine.markServedToSettle(old.id)).ok).toBe(false);
    });

    it("can no longer be settled after seven days, and never by a waiter or by someone with nothing else", async () => {
      const order = await served();
      await switchToBasic();
      await signIn(OWNER);
      for (const [what, run] of premiumOnly().filter(([what]) => !/payment$/.test(what))) expect(await errorOf(run()), what).toBe(NOT_IN_PLAN);
      await db.query(`UPDATE public.subscriptions SET basic_since = now() - interval '7 days 1 minute' WHERE business_id = $1`, [BIZ]);
      await db.query(`UPDATE public.orders SET created_at = now() - interval '8 days' WHERE id = $1`, [order.id]);
      expect(await errorOf(pay(order))).toBe(NOT_IN_PLAN);
      expect(await errorOf(writeOff(order))).toBe(NOT_IN_PLAN);
      expect(await errorOf(mine.getOpenBills())).toBe(NOT_IN_PLAN);
      expect(await mine.markServedToSettle(order.id)).toEqual({ ok: false, error: NOT_IN_PLAN });
      await db.query(`UPDATE public.subscriptions SET basic_since = now() - interval '6 days 23 hours' WHERE business_id = $1`, [BIZ]);
      expect(await pay(order)).toMatchObject({ success: true });
    });
  });

  describe("a payment and a change of plan at the same moment", () => {
    it("cannot cross: the payment waits for the change, then goes by the new plan", async () => {
      await premium();
      const order = await served();
      await signIn(OWNER);
      const quoted = (await payments.getCheckoutQuote(order.id)) as { quote?: { fingerprint: string } };
      await db.query("BEGIN");
      await ended(); // on `db`, not committed yet: the guard still sees Premium
      let finished = false;
      const paying = payments
        .recordPayment({ order_id: order.id, request_id: randomUUID(), quote_fingerprint: quoted.quote!.fingerprint, payment_mode: "pay_all", split_strategy: "none", participants: cash(order.total) } as never)
        .then((r) => {
          finished = true;
          return r;
        });
      await new Promise((r) => setTimeout(r, 500));
      expect(finished).toBe(false);
      await db.query("COMMIT");
      expect(await errorOf(paying)).toBe(HAS_ENDED);
      expect(await statusOf(order.id)).toBe("pending");
    });
  });

  describe("a Basic renewal paid early", () => {
    // Premium paid until 14 March, renewed early on Basic: Basic from 04:00 on 15 March, in Bhutan (section 6.3).
    const at = (iso: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });
    const SWITCH = "2027-03-14T22:00:00.000Z";
    beforeEach(() => setSubscription({ plan: "premium", paid_until: "2027-04-14", pending_plan: "basic", pending_from: "2027-03-15" }));

    it("leaves Premium and the staff working through 14 March, though Basic is already paid", async () => {
      await signIn(WAITER);
      const token = jar.get(session.SESSION_COOKIE)!;
      at("2027-03-14T21:59:00Z");
      expect((await session.getUserByToken(token))?.id).toBe(WAITER);
      expect(await orders.createOrder({ table_id: T1, items: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }] })).toMatchObject({ success: true });
    });

    it("is Basic from 04:00 on 15 March, before any job has written it down, with the open bills to settle", async () => {
      const order = await served();
      await signIn(WAITER);
      const waiter = jar.get(session.SESSION_COOKIE)!;
      at(SWITCH);
      expect(await plans.readPlanAccess(BIZ)).toEqual({ plan: "basic", settleBefore: SWITCH });
      expect(await session.getUserByToken(waiter)).toBeNull();
      await signIn(OWNER);
      expect(await errorOf(orders.createOrder({ table_id: T2, items: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }] }))).toBe(NOT_IN_PLAN);
      expect(await pay(order)).toMatchObject({ success: true });
      at("2027-03-21T22:00:00Z"); // seven days later
      expect(await plans.readPlanAccess(BIZ)).toEqual({ plan: "basic", settleBefore: null });
    });
  });

  describe("notifications on the phone", () => {
    const CONFIG = { publicKey: "public", privateKey: "private", subject: "mailto:test@example.test" } as never;
    const announce = async () => {
      const sent: string[] = [];
      const row = { id: 1, business_id: BIZ, kind: "new_lines", station: "kitchen", payload: { submission_id: randomUUID() }, attempts: 1, created_at: new Date().toISOString() } as never;
      const outcome = await push.pushOutboxRow(row, { client: async (target: { endpoint: string }) => void sent.push(target.endpoint), config: CONFIG } as never);
      return { outcome, sent: sent.length };
    };
    beforeEach(() =>
      db.query(`INSERT INTO public.push_subscriptions (user_id, business_id, station, role, endpoint, p256dh, auth) VALUES ($1, $2, NULL, 'restaurant-owner', 'https://fcm.googleapis.com/fcm/send/owner', 'p256dh-key-for-test', 'auth-key-for-test')`, [OWNER, BIZ]),
    );

    it("are part of Premium: off it nothing is sent, nothing is tried again and the device is kept", async () => {
      await premium();
      expect(await announce()).toEqual({ outcome: { sent: 1, removed: 0, failed: 0 }, sent: 1 });
      for (const leave of [basic, ended]) {
        await leave();
        expect(await announce()).toEqual({ outcome: { sent: 0, removed: 0, failed: 0 }, sent: 0 }); // no error, so the row is done
      }
      expect((await db.query(`SELECT count(*)::int AS n FROM public.push_subscriptions`)).rows[0].n).toBe(1);
      await premium();
      expect((await announce()).sent).toBe(1);
    });
  });

  describe("while the plans are not enforced", () => {
    beforeEach(async () => {
      vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "");
      await ended();
    });

    it("nobody notices a subscription that ended: owner, staff and guests all have everything", async () => {
      expect(await signInWithPassword("karma")).toMatchObject({ status: 200, signedIn: true });
      expect(await orders.createOrder({ table_id: T1, items: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }] })).toMatchObject({ success: true });
      await signIn(OWNER);
      expect(await payments.getPaymentHistory()).toMatchObject({ success: true });
      const order = await served(T2);
      expect(await pay(order)).toMatchObject({ success: true });
      const token = await tokenOf(T1);
      expect((await tableAdmin.getPublicMenuDataByToken(token)).data?.restaurant.ordering_enabled).toBe(true);
      const live = await (await tableMenu.GET(new Request("http://localhost"), { params: Promise.resolve({ token }) })).json();
      expect(live).toMatchObject({ ordering: { enabled: true, waiterCall: true } });
      expect(live).not.toHaveProperty("unavailable");
      expect(await guestCallsWaiter()).toMatchObject({ ok: true });
    });

    it("does not even look at the table", async () => {
      await db.query(`ALTER TABLE public.subscriptions RENAME TO subscriptions_away`);
      try {
        expect(await plans.readPlanAccess(BIZ)).toEqual({ plan: "premium", settleBefore: null });
        await signIn(OWNER);
        expect((await payments.getPaymentHistory()).success).toBe(true);
      } finally {
        await db.query(`ALTER TABLE public.subscriptions_away RENAME TO subscriptions`);
      }
    });
  });
});
