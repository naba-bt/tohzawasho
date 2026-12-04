import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The two switches for customer ordering (plan 7.11) against a REAL Postgres: on or off for the restaurant is the
// SUPER ADMIN's decision, and the one-tap pause for a rush is the owner's. Checks who may flip each, what each state
// means to the server that guests talk to (a guest cannot start a table when it is off or paused), and that the
// caches guests read are dropped. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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
  const { can } = await import("@/lib/auth/permissions");
  return {
    ...real,
    // Same idea for a permission: the test says who is calling, and the permission map is the real one.
    requirePermission: async (permission: Parameters<typeof can>[1]) => {
      const c = caller.value;
      if (!c.ok) return c;
      return can(c.role, permission) ? c : { ok: false as const, error: "You do not have access to this." };
    },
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
  let platform: typeof import("@/lib/actions/admin/actions");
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
    platform = await import("@/lib/actions/admin/actions");
    board =await import("@/lib/actions/session/actions");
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

  // The platform's switch: a super admin (no business of their own) allows or removes the feature for a restaurant,
  // then the test goes back to being whoever it was.
  const setEnabled = async (enabled: boolean, business = BIZ_A) => {
    const before = caller.value;
    caller.value = { ok: true, userId: USER_A, businessId: "", role: "super-admin" };
    try {
      return await platform.setRestaurantCustomerOrdering(business, enabled);
    } finally {
      caller.value = before;
    }
  };

  describe("who can switch the feature on or off (super admin only)", () => {
    it("starts with ordering off and not paused", async () => {
      expect(await settings.getCustomerOrdering()).toEqual({ success: true, data: { enabled: false, paused: false } });
    });

    it("the owner has no way to switch it on: the owner's actions only pause and resume", async () => {
      expect(Object.keys(settings)).not.toContain("setCustomerOrdering");
      // Pausing a restaurant that does not have the feature changes nothing (it would not be switched on by it either).
      expect(await settings.setOrderingPaused(true)).toMatchObject({ success: false });
      expect(await stored()).toEqual({ enabled: false, paused: false });
    });

    it("an owner, a waiter, kitchen or bar login and a signed-out caller cannot call the platform switch", async () => {
      for (const role of ["restaurant-owner", "waiter", "kitchen", "bar"]) {
        caller.value = { ok: true, userId: USER_A, businessId: BIZ_A, role };
        expect(await platform.setRestaurantCustomerOrdering(BIZ_A, true), role).toMatchObject({ success: false });
      }
      caller.value = { ok: false, error: "User not authenticated" };
      expect(await platform.setRestaurantCustomerOrdering(BIZ_A, true)).toMatchObject({ success: false });
      expect(await stored()).toEqual({ enabled: false, paused: false });
    });

    it("a super admin switches any restaurant, one at a time", async () => {
      expect(await setEnabled(true, BIZ_B)).toEqual({ success: true, data: { businessId: BIZ_B, enabled: true } });
      expect(await stored(BIZ_B)).toEqual({ enabled: true, paused: false });
      expect(await stored(BIZ_A)).toEqual({ enabled: false, paused: false });
    });

    it("refuses an unknown restaurant, a malformed id and a wrongly typed value", async () => {
      expect(await setEnabled(true, "22222222-0000-0000-0000-0000000000ff")).toMatchObject({ success: false, error: "Restaurant not found" });
      expect(await setEnabled(true, "not-a-uuid")).toMatchObject({ success: false });
      expect(await setEnabled("yes" as never)).toMatchObject({ success: false });
      expect(await db.query(`SELECT 1 FROM public.business_settings WHERE business_id = '22222222-0000-0000-0000-0000000000ff'`)).toHaveProperty("rowCount", 0);
      expect(await stored()).toEqual({ enabled: false, paused: false });
    });
  });

  describe("on, off and pause", () => {
    it("the super admin turns it on and off; the owner pauses and resumes while it is on", async () => {
      expect(await setEnabled(true)).toMatchObject({ success: true, data: { enabled: true } });
      expect(await settings.setOrderingPaused(true)).toEqual({ success: true, data: { enabled: true, paused: true } });
      expect(await settings.setOrderingPaused(false)).toEqual({ success: true, data: { enabled: true, paused: false } });
      expect(await setEnabled(false)).toMatchObject({ success: true, data: { enabled: false } });
      expect(await stored()).toEqual({ enabled: false, paused: false });
    });

    it("only the owner can pause, and only their own restaurant's", async () => {
      await setEnabled(true);
      for (const role of ["kitchen", "bar", "waiter"]) {
        caller.value = { ok: true, userId: USER_A, businessId: BIZ_A, role };
        expect(await settings.setOrderingPaused(true), role).toMatchObject({ success: false });
        expect(await settings.getCustomerOrdering(), role).toMatchObject({ success: false });
      }
      asOtherOwner(); // B does not have the feature: A's switch is not B's
      expect(await settings.setOrderingPaused(true)).toMatchObject({ success: false });
      expect(await stored(BIZ_A)).toEqual({ enabled: true, paused: false });
      expect(await stored(BIZ_B)).toEqual({ enabled: false, paused: false });
    });

    it("refuses a wrongly typed pause", async () => {
      await setEnabled(true);
      expect(await settings.setOrderingPaused("yes" as never)).toMatchObject({ success: false });
      expect(await stored()).toEqual({ enabled: true, paused: false });
    });

    it("switching it on or off clears an old pause, so a later On never starts out paused", async () => {
      await setEnabled(true);
      await settings.setOrderingPaused(true);
      expect(await setEnabled(false)).toMatchObject({ success: true });
      expect(await stored()).toEqual({ enabled: false, paused: false });
      expect(await setEnabled(true)).toMatchObject({ success: true });
      expect(await stored()).toEqual({ enabled: true, paused: false });
    });

    it("works the first time for a restaurant that has no settings row yet, and leaves its other settings alone", async () => {
      await db.query(`DELETE FROM public.business_settings WHERE business_id = $1`, [BIZ_A]);
      await db.query(`INSERT INTO public.business_settings (business_id, separate_bar, batch_window_minutes) VALUES ($1, true, 10)`, [BIZ_A]);
      expect(await setEnabled(true)).toMatchObject({ success: true });
      const row = (await db.query(`SELECT separate_bar, batch_window_minutes FROM public.business_settings WHERE business_id = $1`, [BIZ_A])).rows[0];
      expect(row).toEqual({ separate_bar: true, batch_window_minutes: 10 });
      await db.query(`DELETE FROM public.business_settings WHERE business_id = $1`, [BIZ_A]);
      expect(await setEnabled(true)).toMatchObject({ success: true });
      expect(await stored()).toEqual({ enabled: true, paused: false });
    });
  });

  describe("what the server does with them", () => {
    it("a guest cannot start a table while it is off, or paused, and can once it is on", async () => {
      expect(await startDraft()).toMatchObject({ ok: false, reason: "not_available" });
      await setEnabled(true);
      await settings.setOrderingPaused(true);
      expect(await startDraft()).toMatchObject({ ok: false, reason: "not_available" });
      await settings.setOrderingPaused(false);
      expect(await startDraft()).toMatchObject({ ok: true });
    });

    it("a guest cannot start a table once the super admin removes the feature again", async () => {
      await setEnabled(true);
      await setEnabled(false);
      expect(await startDraft()).toMatchObject({ ok: false, reason: "not_available" });
    });

    it("an open menu reads the same state through the availability cache", async () => {
      expect(await availability.getOrderingState(BIZ_A)).toEqual({ enabled: false, paused: false, waiterCall: false });
      await setEnabled(true);
      expect(await availability.getOrderingState(BIZ_A)).toEqual({ enabled: true, paused: false, waiterCall: false });
      await settings.setOrderingPaused(true);
      expect(await availability.getOrderingState(BIZ_A)).toEqual({ enabled: true, paused: true, waiterCall: false });
      expect(await availability.getOrderingState(BIZ_B)).toEqual({ enabled: false, paused: false, waiterCall: false });
      // "Call a waiter" is its own switch (038): it does not follow ordering, and ordering does not follow it.
      await db.query(`UPDATE public.business_settings SET waiter_call_enabled = true WHERE business_id = $1`, [BIZ_B]);
      expect(await availability.getOrderingState(BIZ_B)).toEqual({ enabled: false, paused: false, waiterCall: true });
    });

    it("the owner's board says whether it is paused", async () => {
      await setEnabled(true);
      expect(await board.getSessionBoard()).toMatchObject({ success: true, data: { orderingEnabled: true, orderingPaused: false } });
      await settings.setOrderingPaused(true);
      expect(await board.getSessionBoard()).toMatchObject({ success: true, data: { orderingEnabled: true, orderingPaused: true } });
    });

    it("drops the cached menu page and the cached live state at once, so guests see it in seconds", async () => {
      await setEnabled(true);
      expect(cache.tags).toEqual(expect.arrayContaining([`menu-${BIZ_A}`, availability.availabilityTag(BIZ_A)]));
      expect(cache.paths).toEqual(expect.arrayContaining(["/owner-dashboard/settings", "/owner-dashboard/order"]));
      expect(cache.tags.every((t) => !t.includes(BIZ_B))).toBe(true);
    });

    it("pausing drops the same caches", async () => {
      await setEnabled(true);
      cache.tags.length = 0;
      await settings.setOrderingPaused(true);
      expect(cache.tags).toEqual(expect.arrayContaining([`menu-${BIZ_A}`, availability.availabilityTag(BIZ_A)]));
    });
  });
});
