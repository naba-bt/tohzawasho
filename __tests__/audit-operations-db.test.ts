import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The restaurant-operations writers of phase 4 (docs/plans/audit-logging.md, section 12): the settings switches, the table move and
// the order edit are recorded in the transaction that makes the change; menu, table and QR card edits go through the pgrest client
// and are recorded after the response, best effort. Real Postgres (`npm run test:db`); only the guards are replaced.

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const SUPER = "11111111-0000-0000-0000-000000000001";
const OWNER = "11111111-0000-0000-0000-0000000000a1";
const OWNER_B = "11111111-0000-0000-0000-0000000000b1";
const BIZ = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const T4 = "33333333-0000-0000-0000-00000000000a";
const T5 = "33333333-0000-0000-0000-00000000000b";
const T_OTHER = "33333333-0000-0000-0000-00000000000c";

const state = vi.hoisted(() => ({
  guard: null as null | { ok: true; userId: string; businessId: string; role: string },
  user: null as null | { userId: string; role: string; businessId: string | null; label: string | null },
}));
vi.mock("@/lib/auth/roles", () => ({
  requirePermission: async () => state.guard ?? { ok: false, error: "User not authenticated" },
  requirePermissionForRoute: async () => state.guard ?? { ok: false, response: new Response("{}", { status: 401 }) },
}));
vi.mock("@/lib/auth/business", () => ({ getCurrentUserContext: async () => state.user, getOwnedBusinessId: async () => state.user?.businessId ?? null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: () => Promise<unknown>) => fn }));

suite("restaurant operations are recorded (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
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
    const dir = path.join(process.cwd(), "db", "local");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files) await db.query(readFileSync(path.join(dir, file), "utf8"));
    const { pool } = await import("@/lib/db");
    closePool = pool.end.bind(pool);
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  });

  const hash = bcrypt.hashSync("Password123!", 4);
  const addUser = async (id: string, email: string, role: string, name: string) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(`INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, $2, '17000000', $3, 'approved', false)`, [id, name, role]);
  };
  const addBusiness = (id: string, owner: string) =>
    db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [id, owner]);

  beforeEach(async () => {
    await db.query(`SELECT set_config('app.audit_prune', 'on', false)`);
    await db.query(`DELETE FROM public.audit_log`);
    await db.query(`SELECT set_config('app.audit_prune', '', false)`);
    await db.query(`TRUNCATE public.orders, public.restaurant_tables, public.business_settings, public.sessions, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(SUPER, "super@example.test", "super-admin", "Super");
    await addUser(OWNER, "owner@example.test", "restaurant-owner", "Momo House");
    await addBusiness(BIZ, OWNER);
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner", "Tea Room");
    await addBusiness(BIZ_B, OWNER_B);
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, '4'), ($2, $3, '5'), ($4, $5, '9')`, [T4, T5, BIZ, T_OTHER, BIZ_B]);
    asOwner();
  });

  const asOwner = () => {
    state.guard = { ok: true, userId: OWNER, businessId: BIZ, role: "restaurant-owner" };
    state.user = { userId: OWNER, role: "restaurant-owner", businessId: BIZ, label: "owner@example.test" };
  };
  /** A guard whose user id the audit envelope refuses: the record cannot be built. */
  const asBrokenAudit = () => {
    state.guard = { ok: true, userId: "not-a-uuid", businessId: BIZ, role: "restaurant-owner" };
  };
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

  const events = async (action: string) => (await db.query(`SELECT * FROM public.audit_log WHERE action = $1 ORDER BY id`, [action])).rows;
  /** Best-effort records land after the response: wait for them (they are written without delaying it). */
  const eventually = async (action: string, count = 1) => {
    for (let i = 0; i < 80; i++) {
      const rows = await events(action);
      if (rows.length >= count) return rows;
      await new Promise((r) => setTimeout(r, 25));
    }
    return events(action);
  };
  const settings = async () => (await db.query(`SELECT * FROM public.business_settings WHERE business_id = $1`, [BIZ])).rows[0];

  describe("settings switches (in the transaction)", () => {
    it("records the kitchen and bar change from and to, once, and rolls back with a record that cannot be written", async () => {
      const { createMenuCategory } = await import("@/lib/actions/menu/actions");
      const { updateStationSettings } = await import("@/lib/actions/settings/actions");
      const drinks = await createMenuCategory({ name: "Drinks" });
      if (!drinks.success || !drinks.category) throw new Error("category");

      asBrokenAudit();
      const spy = quiet();
      expect((await updateStationSettings({ separate_bar: true, bar_category_ids: [drinks.category.id] })).success).toBe(false);
      spy.mockRestore();
      expect((await settings()).separate_bar).toBe(false); // the switch did not happen
      expect((await db.query(`SELECT station FROM public.menu_categories WHERE id = $1`, [drinks.category.id])).rows[0].station).toBe("kitchen");

      asOwner();
      expect((await updateStationSettings({ separate_bar: true, bar_category_ids: [drinks.category.id] })).success).toBe(true);
      const [row] = await events("settings.stations.update");
      expect(row).toMatchObject({ actor_id: OWNER, business_id: BIZ, category: "audit" });
      expect(row.changes).toEqual({ separate_bar: { from: false, to: true }, bar_categories: { from: [], to: ["Drinks"] } });
      expect((await updateStationSettings({ separate_bar: true, bar_category_ids: [drinks.category.id] })).success).toBe(true);
      expect(await events("settings.stations.update")).toHaveLength(1);
    });

    it("records pausing and resuming customer ordering once each, and nothing for a repeat", async () => {
      const { setRestaurantCustomerOrdering } = await import("@/lib/actions/admin/actions");
      const { setOrderingPaused } = await import("@/lib/actions/settings/actions");
      expect((await setOrderingPaused(true)).success).toBe(false); // not switched on for the restaurant
      expect(await events("settings.ordering.pause")).toHaveLength(0);

      state.guard = { ok: true, userId: SUPER, businessId: "", role: "super-admin" };
      state.user = { userId: SUPER, role: "super-admin", businessId: null, label: "super@example.test" };
      await setRestaurantCustomerOrdering(BIZ, true);
      asOwner();

      asBrokenAudit();
      const spy = quiet();
      expect((await setOrderingPaused(true)).success).toBe(false);
      spy.mockRestore();
      expect((await settings()).ordering_paused).toBe(false);

      asOwner();
      expect((await setOrderingPaused(true)).success).toBe(true);
      expect((await setOrderingPaused(true)).success).toBe(true);
      expect(await events("settings.ordering.pause")).toHaveLength(1);
      expect((await events("settings.ordering.pause"))[0]).toMatchObject({ actor_id: OWNER, business_id: BIZ });
      expect((await setOrderingPaused(false)).success).toBe(true);
      expect(await events("settings.ordering.resume")).toHaveLength(1);
    });

    it("records the waiter call switch from and to, and nothing when it is already so", async () => {
      const { setWaiterCallEnabled } = await import("@/lib/actions/waiter-call/actions");
      asBrokenAudit();
      const spy = quiet();
      expect((await setWaiterCallEnabled(true)).success).toBe(false);
      spy.mockRestore();
      expect((await settings()).waiter_call_enabled).toBe(false); // the switch did not happen

      asOwner();
      expect((await setWaiterCallEnabled(true)).success).toBe(true);
      expect((await setWaiterCallEnabled(true)).success).toBe(true);
      const rows = await events("settings.waiter-call.update");
      expect(rows).toHaveLength(1);
      expect(rows[0].changes).toEqual({ enabled: { from: false, to: true } });
      await setWaiterCallEnabled(false);
      expect((await events("settings.waiter-call.update"))[1].changes).toEqual({ enabled: { from: true, to: false } });
    });
  });

  describe("moving a bill to another table (now in the transaction)", () => {
    const ORDER = "88888888-0000-4000-8000-000000000001";
    beforeEach(async () => {
      await db.query(`INSERT INTO public.orders (id, business_id, table_id, items, total, payment_status) VALUES ($1, $2, $3, '[]', 100, 'pending')`, [ORDER, BIZ, T4]);
    });
    const tableOfOrder = async () => (await db.query(`SELECT table_id FROM public.orders WHERE id = $1`, [ORDER])).rows[0].table_id as string;

    it("moves it and records from and to, and records nothing for a refusal", async () => {
      const { switchOrderTable } = await import("@/lib/actions/order/actions");
      expect(await switchOrderTable(ORDER, T4)).toMatchObject({ success: false, error: "Order is already on that table" });
      expect(await switchOrderTable(ORDER, T_OTHER)).toMatchObject({ success: false, error: "Target table not found" }); // another restaurant's table
      expect(await events("order.table.switch")).toHaveLength(0);

      const moved = await switchOrderTable(ORDER, T5);
      expect(moved.success).toBe(true);
      expect(moved.order?.table_id).toBe(T5);
      expect(await tableOfOrder()).toBe(T5);
      const [row] = await events("order.table.switch");
      expect(row).toMatchObject({ actor_id: OWNER, business_id: BIZ, target_type: "order", target_id: ORDER, target_label: "Table 5" });
      expect(row.changes).toEqual({ table: { from: "Table 4", to: "Table 5" } });
    });

    it("leaves the bill where it was when the record cannot be written", async () => {
      const { switchOrderTable } = await import("@/lib/actions/order/actions");
      asBrokenAudit();
      const spy = quiet();
      expect((await switchOrderTable(ORDER, T5)).success).toBe(false);
      spy.mockRestore();
      expect(await tableOfOrder()).toBe(T4);
    });

    it("does not move a bill that was paid meanwhile", async () => {
      const { switchOrderTable } = await import("@/lib/actions/order/actions");
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [ORDER]);
      expect(await switchOrderTable(ORDER, T5)).toMatchObject({ success: false, error: "Only active orders can be moved" });
      expect(await tableOfOrder()).toBe(T4);
      expect(await events("order.table.switch")).toHaveLength(0);
    });
  });

  describe("menu, tables and the QR card (after the response, best effort)", () => {
    it("records categories and dishes: what changed, never the picture, and nothing when nothing changed", async () => {
      const { createMenuCategory, updateMenuCategory, deleteMenuCategory, createMenuItem, updateMenuItem, deleteMenuItem } = await import("@/lib/actions/menu/actions");
      const created = await createMenuCategory({ name: "Mains" });
      if (!created.success || !created.category) throw new Error("category");
      const categoryId = created.category.id;
      const [made] = await eventually("menu.category.create");
      expect(made).toMatchObject({ actor_id: OWNER, business_id: BIZ, target_type: "menu_category", target_label: "Mains", ip: null });
      expect(made.changes.name).toEqual({ from: null, to: "Mains" });

      expect((await updateMenuCategory(categoryId, { name: "Mains" })).success).toBe(true); // same name: no record
      expect((await updateMenuCategory(categoryId, { name: "Main courses" })).success).toBe(true);
      const renamed = await eventually("menu.category.update");
      expect(renamed).toHaveLength(1);
      expect(renamed[0].changes).toEqual({ name: { from: "Mains", to: "Main courses" } });

      const item = await createMenuItem({
        category_id: categoryId, name: "Pork momo", has_multiple_sizes: true, image_url: "/uploads/secret-photo-name.png",
        sizes: [{ size_name: "Small", price: 120 }, { size_name: "Large", price: 180 }],
      });
      if (!item.success || !item.item) throw new Error("item");
      const [dish] = await eventually("menu.item.create");
      expect(dish.changes).toEqual({ name: { from: null, to: "Pork momo" }, category: { from: null, to: "Main courses" }, sizes: { from: null, to: "Small 120, Large 180" } });
      expect(JSON.stringify(dish)).not.toContain("secret-photo-name");

      expect((await updateMenuItem(item.item.id, { is_hidden: true, sizes: [{ size_name: "Small", price: 130 }, { size_name: "Large", price: 180 }], image_url: "/uploads/other-photo.png" })).success).toBe(true);
      const [edited] = await eventually("menu.item.update");
      expect(edited.changes).toEqual({
        hidden: { from: false, to: true },
        sizes: { from: "Small 120, Large 180", to: "Small 130, Large 180" },
        image: { changed: true },
      });
      expect(JSON.stringify(edited)).not.toContain("other-photo");
      expect((await updateMenuItem(item.item.id, { name: "Pork momo" })).success).toBe(true); // same name: no record

      expect((await deleteMenuItem(item.item.id)).success).toBe(true);
      expect(await eventually("menu.item.delete")).toHaveLength(1);
      expect((await deleteMenuCategory(categoryId)).success).toBe(true);
      const [removed] = await eventually("menu.category.delete");
      expect(removed).toMatchObject({ target_label: "Main courses", detail: { items: 0 } });
      expect(await events("menu.item.update")).toHaveLength(1);
      expect(await events("menu.category.update")).toHaveLength(1);
    });

    it("does not record another restaurant's category or an invalid change", async () => {
      const { updateMenuCategory } = await import("@/lib/actions/menu/actions");
      const other = (await db.query(`INSERT INTO public.menu_categories (business_id, name) VALUES ($1, 'Teas') RETURNING id`, [BIZ_B])).rows[0].id as string;
      expect(await updateMenuCategory(other, { name: "Hijacked" })).toMatchObject({ success: false, error: "Category not found" });
      await new Promise((r) => setTimeout(r, 150));
      expect(await events("menu.category.update")).toHaveLength(0);
      expect((await db.query(`SELECT name FROM public.menu_categories WHERE id = $1`, [other])).rows[0].name).toBe("Teas");
    });

    it("records table add, rename, switch off and removal, each once", async () => {
      const { createTable, updateTable, deleteTable } = await import("@/lib/actions/table/actions");
      const created = await createTable({ table_number: "12" });
      if (!created.success || !created.table) throw new Error("table");
      const [added] = await eventually("table.create");
      expect(added).toMatchObject({ actor_id: OWNER, business_id: BIZ, target_label: "Table 12" });
      expect(added.changes.name).toEqual({ from: null, to: "Table 12" });

      expect((await updateTable(created.table.id, { table_number: "12" })).success).toBe(true); // nothing changed
      expect((await updateTable(created.table.id, { table_number: "13", is_active: false })).success).toBe(true);
      const [changed] = await eventually("table.update");
      expect(changed.changes).toEqual({ name: { from: "Table 12", to: "Table 13" }, active: { from: true, to: false } });

      expect((await deleteTable(created.table.id)).success).toBe(true);
      expect((await eventually("table.delete"))[0]).toMatchObject({ target_label: "Table 13" });
      expect(await events("table.update")).toHaveLength(1);
    });

    it("records a QR card design change as 'changed' only, and nothing when it is saved the same", async () => {
      const { saveQrCardStyle } = await import("@/lib/actions/qr-card/actions");
      expect((await saveQrCardStyle({})).success).toBe(true); // the standard look, already
      expect((await saveQrCardStyle({ background: "#112233", accent: "#ff0000" })).success).toBe(true);
      const [row] = await eventually("qr-card.style.update");
      expect(row.changes).toEqual({ changed: true });
      expect(JSON.stringify(row)).not.toContain("112233");
      expect((await saveQrCardStyle({ background: "#112233", accent: "#ff0000" })).success).toBe(true);
      await new Promise((r) => setTimeout(r, 150));
      expect(await events("qr-card.style.update")).toHaveLength(1);
    });

    it("still makes the change when the record cannot be built, and says so on the log line, never the payload", async () => {
      const { createTable } = await import("@/lib/actions/table/actions");
      asBrokenAudit();
      const spy = quiet();
      const result = await createTable({ table_number: "77" });
      await new Promise((r) => setTimeout(r, 100));
      const logged = spy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("audit_refused"));
      spy.mockRestore();
      expect(result.success).toBe(true); // routine edits are not blocked by their record
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain("table.create");
      expect(logged[0]).not.toContain("77");
      expect(await events("table.create")).toHaveLength(0);
    });
  });
});
