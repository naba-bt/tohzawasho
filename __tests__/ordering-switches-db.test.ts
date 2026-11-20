import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The owner's two switches for customer ordering (plan 7.11) against a REAL Postgres: on or off for the
// restaurant, and the one-tap pause. Checks who may flip them, what each state means to the server that guests
// talk to (a guest cannot start a table when it is off or paused), and that the caches guests read are dropped.
// Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const caller = vi.hoisted(() => ({
  value: { ok: true, userId: "11111111-0000-0000-0000-00000000000a", businessId: "22222222-0000-0000-0000-00000000000a", role: "restaurant-owner" } as
    | { ok: true; userId: string; businessId: string; role: string }
    | { ok: false; error: string },
}));
const cache = vi.hoisted(() => ({ paths: [] as string[], tags: [] as string[] }));

vi.mock("@/lib/auth/roles", async (original) => {
  const real = await original<typeof import("@/lib/auth/roles")>();
  return {
    ...real,
    // The real check reads the signed-in user; here the test says who is calling, and the role list is still the real one.
    requireRole: async (allowed: readonly string[]) => {
      const c = caller.value;
      if (!c.ok) return c;
      return allowed.includes(c.role) ? c : { ok: false as const, error: "You do not have access to this." };
    },
  };
});
vi.mock("next/cache", () => ({
  revalidatePath: (p: string) => cache.paths.push(p),
  revalidateTag: (t: string) => cache.tags.push(t),
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn(), subscribe: vi.fn(), broadcast: vi.fn() }));
// The settings actions import the Supabase-style client for other settings; these two switches use only the pool.
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(), supabaseAdmin: {} }));

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";

suite("customer ordering switches (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let settings: typeof import("@/lib/actions/settings/actions");
  let board: typeof import("@/lib/actions/session/actions");
  let sessions: typeof import("@/lib/sessions/service");
  let availability: typeof import("@/lib/menu/availability");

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
    settings = await import("@/lib/actions/settings/actions");
    board = await import("@/lib/actions/session/actions");
    sessions = await import("@/lib/sessions/service");
    availability = await import("@/lib/menu/availability");
    closePool = (await import("@/lib/db")).pool.end.bind((await import("@/lib/db")).pool);
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    caller.value = { ok: true, userId: USER_A, businessId: BIZ_A, role: "restaurant-owner" };
    cache.paths.length = 0;
    cache.tags.length = 0;
    await db.query(
      `TRUNCATE public.order_items, public.order_submissions, public.payments, public.orders, public.table_session_events,
                public.restaurant_tables, public.menu_items, public.menu_categories, public.business_information,
                public.user_profiles, public.users CASCADE`,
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
  });

  const asOtherOwner = () => {
    caller.value = { ok: true, userId: USER_B, businessId: BIZ_B, role: "restaurant-owner" };
  };
  const stored = async (business = BIZ_A) =>
    (await db.query(`SELECT customer_ordering_enabled AS enabled, ordering_paused AS paused FROM public.business_settings WHERE business_id = $1`, [business])).rows[0];
  const startDraft = () => sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });

  describe("who can flip them", () => {
    it("starts with ordering off and not paused", async () => {
      expect(await settings.getCustomerOrdering()).toEqual({ success: true, data: { enabled: false, paused: false } });
    });

    it("only the owner: a kitchen, bar or waiter login and a signed-out caller change nothing", async () => {
      for (const role of ["kitchen", "bar", "waiter"]) {
        caller.value = { ok: true, userId: USER_A, businessId: BIZ_A, role };
        expect(await settings.setCustomerOrdering({ enabled: true })).toMatchObject({ success: false });
        expect(await settings.getCustomerOrdering()).toMatchObject({ success: false });
      }
      caller.value = { ok: false, error: "User not authenticated" };
      expect(await settings.setCustomerOrdering({ enabled: true })).toMatchObject({ success: false });
      expect(await stored()).toEqual({ enabled: false, paused: false });
    });

    it("only for the owner's own restaurant", async () => {
      asOtherOwner();
      expect(await settings.setCustomerOrdering({ enabled: true })).toMatchObject({ success: true, data: { enabled: true } });
      expect(await stored(BIZ_B)).toEqual({ enabled: true, paused: false });
      expect(await stored(BIZ_A)).toEqual({ enabled: false, paused: false });
    });

    it("refuses an empty or a wrongly typed change", async () => {
      for (const bad of [{}, { enabled: "yes" }, { paused: 1 }, { enabled: null }] as never[]) {
        expect(await settings.setCustomerOrdering(bad), JSON.stringify(bad)).toMatchObject({ success: false });
      }
      expect(await stored()).toEqual({ enabled: false, paused: false });
    });
  });

  describe("on, off and pause", () => {
    it("turns on, pauses, resumes and turns off", async () => {
      expect(await settings.setCustomerOrdering({ enabled: true })).toEqual({ success: true, data: { enabled: true, paused: false } });
      expect(await settings.setCustomerOrdering({ paused: true })).toEqual({ success: true, data: { enabled: true, paused: true } });
      expect(await settings.setCustomerOrdering({ paused: false })).toEqual({ success: true, data: { enabled: true, paused: false } });
      expect(await settings.setCustomerOrdering({ enabled: false })).toEqual({ success: true, data: { enabled: false, paused: false } });
    });

    it("turning on clears an old pause, so On means on; turning off keeps the pause as it was", async () => {
      await settings.setCustomerOrdering({ enabled: true });
      await settings.setCustomerOrdering({ paused: true });
      expect(await settings.setCustomerOrdering({ enabled: false })).toMatchObject({ data: { enabled: false, paused: true } });
      expect(await settings.setCustomerOrdering({ enabled: true })).toMatchObject({ data: { enabled: true, paused: false } });
    });

    it("works the first time for a restaurant that has no settings row yet, and leaves its other settings alone", async () => {
      await db.query(`DELETE FROM public.business_settings WHERE business_id = $1`, [BIZ_A]);
      await db.query(`INSERT INTO public.business_settings (business_id, separate_bar, batch_window_minutes) VALUES ($1, true, 10)`, [BIZ_A]);
      expect(await settings.setCustomerOrdering({ enabled: true })).toMatchObject({ success: true });
      const row = (await db.query(`SELECT separate_bar, batch_window_minutes FROM public.business_settings WHERE business_id = $1`, [BIZ_A])).rows[0];
      expect(row).toEqual({ separate_bar: true, batch_window_minutes: 10 });
      await db.query(`DELETE FROM public.business_settings WHERE business_id = $1`, [BIZ_A]);
      expect(await settings.setCustomerOrdering({ paused: true })).toMatchObject({ success: true, data: { enabled: false, paused: true } });
    });
  });

  describe("what the server does with them", () => {
    it("a guest cannot start a table while it is off, or paused, and can once it is on", async () => {
      expect(await startDraft()).toMatchObject({ ok: false, reason: "not_available" });
      await settings.setCustomerOrdering({ enabled: true });
      await settings.setCustomerOrdering({ paused: true });
      expect(await startDraft()).toMatchObject({ ok: false, reason: "not_available" });
      await settings.setCustomerOrdering({ paused: false });
      expect(await startDraft()).toMatchObject({ ok: true });
    });

    it("an open menu reads the same state through the availability cache", async () => {
      expect(await availability.getOrderingState(BIZ_A)).toEqual({ enabled: false, paused: false });
      await settings.setCustomerOrdering({ enabled: true });
      expect(await availability.getOrderingState(BIZ_A)).toEqual({ enabled: true, paused: false });
      await settings.setCustomerOrdering({ paused: true });
      expect(await availability.getOrderingState(BIZ_A)).toEqual({ enabled: true, paused: true });
      expect(await availability.getOrderingState(BIZ_B)).toEqual({ enabled: false, paused: false });
    });

    it("the owner's board says whether it is paused", async () => {
      await settings.setCustomerOrdering({ enabled: true });
      expect(await board.getSessionBoard()).toMatchObject({ success: true, data: { orderingEnabled: true, orderingPaused: false } });
      await settings.setCustomerOrdering({ paused: true });
      expect(await board.getSessionBoard()).toMatchObject({ success: true, data: { orderingEnabled: true, orderingPaused: true } });
    });

    it("drops the cached menu page and the cached live state at once, so guests see it in seconds", async () => {
      await settings.setCustomerOrdering({ enabled: true });
      expect(cache.tags).toEqual(expect.arrayContaining([`menu-${BIZ_A}`, availability.availabilityTag(BIZ_A)]));
      expect(cache.paths).toEqual(expect.arrayContaining(["/owner-dashboard/settings", "/owner-dashboard/order"]));
      expect(cache.tags.every((t) => !t.includes(BIZ_B))).toBe(true);
    });
  });
});
