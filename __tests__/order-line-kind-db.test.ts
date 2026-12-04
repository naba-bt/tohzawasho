import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The kind (food or drink) kept on each order line, for Best sellers' All / Food / Drinks (issue #152, migration 042),
// against a REAL Postgres: a new line copies its category's kind when it is placed; a later category change never
// rewrites it; the JSON-to-rows paths (convert, sync, backfill) carry a kind but never replace a stored one with a
// missing one. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

type Service = typeof import("@/lib/orders/service");

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const TABLES = [1, 2, 3, 4].map((n) => `33333333-0000-0000-0000-00000000000${n}`);
const TABLE_B = "33333333-0000-0000-0000-0000000000b1";
const CAT_FOOD = "66666666-0000-0000-0000-000000000001";
const CAT_DRINK = "66666666-0000-0000-0000-000000000002";
const CAT_B = "66666666-0000-0000-0000-0000000000b1";
const MOMO = "44444444-0000-0000-0000-000000000001";
const MOMO_R = "55555555-0000-0000-0000-000000000001";
const TEA = "44444444-0000-0000-0000-000000000003";
const TEA_R = "55555555-0000-0000-0000-000000000003";
const B_DISH = "44444444-0000-0000-0000-0000000000b1";
const MISSING = "44444444-0000-0000-0000-0000000000ff";

suite("order line kind (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: Service;
  let catalog: typeof import("@/lib/analytics/dish-catalog");
  let closePool: () => Promise<void>;

  const sqlFiles = () =>
    readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();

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
    for (const file of sqlFiles()) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
    service = await import("@/lib/orders/service");
    catalog = await import("@/lib/analytics/dish-catalog");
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
  });

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.order_items, public.order_submissions, public.payments, public.orders, public.menu_item_sizes,
                public.menu_items, public.menu_categories, public.restaurant_tables, public.business_information,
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
    for (const [i, id] of TABLES.entries()) {
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, $3)`, [id, BIZ_A, `T${i + 1}`]);
    }
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'B1')`, [TABLE_B, BIZ_B]);
    await db.query(
      `INSERT INTO public.menu_categories (id, business_id, name, kind) VALUES ($1, $3, 'Mains', 'food'), ($2, $3, 'Drinks', 'drink'), ($4, $5, 'Other', 'drink')`,
      [CAT_FOOD, CAT_DRINK, BIZ_A, CAT_B, BIZ_B],
    );
    await db.query(
      `INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $3, 'Pork Momo'), ($2, $4, 'Suja'), ($5, $6, 'Elsewhere')`,
      [MOMO, TEA, CAT_FOOD, CAT_DRINK, B_DISH, CAT_B],
    );
  });

  const snap = (id: string, size: string, price: number, name: string, quantity = 1) => ({
    menu_item_id: id,
    size_id: size,
    item_name: name,
    size_name: "Regular",
    unit_price: price,
    quantity,
  });
  const momo = (q = 1) => snap(MOMO, MOMO_R, 100, "Pork Momo", q);
  const tea = (q = 1) => snap(TEA, TEA_R, 50, "Suja", q);

  async function placed(lines = [momo(2), tea(1)], tableId = TABLES[0]) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A,
      userId: USER_A,
      tableId,
      lines,
      specialNote: null,
      gstRate: 5,
      serviceChargeRate: 10,
      clientRequestId: `req-${randomUUID()}`,
    });
    if (!result.ok) throw new Error(`place failed: ${result.error}`);
    return result.order;
  }

  const kinds = async (orderId: string) =>
    (await db.query(`SELECT menu_item_id, kind_at_order FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [orderId])).rows.map(
      (r) => [r.menu_item_id, r.kind_at_order],
    );
  const jsonKinds = async (orderId: string) =>
    ((await db.query(`SELECT items FROM public.orders WHERE id = $1`, [orderId])).rows[0].items as Array<{ menu_item_id: string; kind_at_order?: string }>).map(
      (i) => [i.menu_item_id, i.kind_at_order ?? null],
    );

  describe("a new line", () => {
    it("copies its dish's category kind onto the row and into the JSON copy the analytics read", async () => {
      const order = await placed();

      expect(await kinds(order.id)).toEqual([[MOMO, "food"], [TEA, "drink"]]);
      expect(await jsonKinds(order.id)).toEqual([[MOMO, "food"], [TEA, "drink"]]);
    });

    it("keeps the kind it was placed with when the category changes or the dish moves, and the JSON copy agrees", async () => {
      const first = await placed();

      await db.query(`UPDATE public.menu_categories SET kind = 'drink' WHERE id = $1`, [CAT_FOOD]); // Mains is now a drink category
      await db.query(`UPDATE public.menu_items SET category_id = $1 WHERE id = $2`, [CAT_FOOD, TEA]); // Suja moved under it
      const second = await placed([momo(1), tea(1)], TABLES[1]);

      expect(await kinds(first.id)).toEqual([[MOMO, "food"], [TEA, "drink"]]);
      expect(await kinds(second.id)).toEqual([[MOMO, "drink"], [TEA, "drink"]]);
      // Any later rebuild of the first order's JSON from its rows still shows what it was placed with.
      await db.query(`SELECT public.order_lines_fingerprint_rows($1)`, [first.id]);
      expect(await jsonKinds(first.id)).toEqual([[MOMO, "food"], [TEA, "drink"]]);
    });

    it("has no kind when its dish is deleted or not this restaurant's, and the order is still placed", async () => {
      const order = await placed([momo(1), snap(MISSING, "55555555-0000-0000-0000-0000000000ff", 10, "Gone"), snap(B_DISH, "55555555-0000-0000-0000-0000000000b1", 10, "Elsewhere")]);

      expect(await kinds(order.id)).toEqual([[MOMO, "food"], [MISSING, null], [B_DISH, null]]);
      expect(await jsonKinds(order.id)).toEqual([[MOMO, "food"], [MISSING, null], [B_DISH, null]]);
    });

    it("is not changed by deleting the dish afterwards", async () => {
      const order = await placed([tea(1)]);

      await db.query(`DELETE FROM public.menu_items WHERE id = $1`, [TEA]);

      expect(await kinds(order.id)).toEqual([[TEA, "drink"]]);
    });
  });

  describe("the kind column", () => {
    it("refuses anything but food, drink or nothing", async () => {
      const order = await placed([momo(1)]);

      await expect(db.query(`UPDATE public.order_items SET kind_at_order = 'beer' WHERE order_id = $1`, [order.id])).rejects.toMatchObject({ code: "23514" });
      await db.query(`UPDATE public.order_items SET kind_at_order = NULL WHERE order_id = $1`, [order.id]);
    });

    it("effective_kind and line_kind_from_json answer as described", async () => {
      const one = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0].v;

      expect(await one(`SELECT public.effective_kind($1, $2) AS v`, [BIZ_A, MOMO])).toBe("food");
      expect(await one(`SELECT public.effective_kind($1, $2) AS v`, [BIZ_A, TEA])).toBe("drink");
      expect(await one(`SELECT public.effective_kind($1, $2) AS v`, [BIZ_A, B_DISH])).toBeNull(); // another restaurant's
      expect(await one(`SELECT public.effective_kind($1, $2) AS v`, [BIZ_A, MISSING])).toBeNull();
      expect(await one(`SELECT public.line_kind_from_json('{"kind_at_order":"drink"}'::jsonb) AS v`)).toBe("drink");
      expect(await one(`SELECT public.line_kind_from_json('{"kind_at_order":"beer"}'::jsonb) AS v`)).toBeNull();
      expect(await one(`SELECT public.line_kind_from_json('{}'::jsonb) AS v`)).toBeNull();
    });

    it("can be applied again without changing anything", async () => {
      const order = await placed();
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "042_order_line_kind.sql"), "utf8"));

      expect(await kinds(order.id)).toEqual([[MOMO, "food"], [TEA, "drink"]]);
    });
  });

  describe("orders written as JSON by the previous app version", () => {
    const jsonLine = (over: Record<string, unknown>) => ({
      menu_item_id: MOMO,
      size_id: MOMO_R,
      item_name: "Pork Momo",
      size_name: "Regular",
      unit_price: 100,
      quantity: 1,
      subtotal: 100,
      status: "pending",
      ...over,
    });
    async function legacyOrder(tableId: string, items: unknown[]) {
      const id = randomUUID();
      const subtotal = (items as Array<{ unit_price: number; quantity: number }>).reduce((s, i) => s + i.unit_price * i.quantity, 0);
      await db.query(
        `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
         VALUES ($1, $2, $3, $4::jsonb, $5, 5, 10, $6, 'pending')`,
        [id, BIZ_A, tableId, JSON.stringify(items), subtotal, subtotal * 1.15],
      );
      return id;
    }

    it("convert and backfill give a line the kind its JSON carries, and no kind when it carries none", async () => {
      const viaConvert = await legacyOrder(TABLES[0], [
        jsonLine({ line_id: "line-1", kind_at_order: "food" }),
        jsonLine({ line_id: "line-2", menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", kind_at_order: "drink" }),
        jsonLine({ line_id: "line-3", kind_at_order: "beer" }), // not a kind
        jsonLine({ line_id: "line-4", menu_item_id: TEA, size_id: TEA_R, item_name: "Suja" }), // an older line: no kind
      ]);
      await db.query(`SELECT public.convert_order_from_json($1)`, [viaConvert]);
      expect(await kinds(viaConvert)).toEqual([[MOMO, "food"], [TEA, "drink"], [MOMO, null], [TEA, null]]);

      const viaBackfill = await legacyOrder(TABLES[1], [jsonLine({ line_id: "line-5", kind_at_order: "drink" }), jsonLine({ line_id: "line-6" })]);
      await db.query(`SELECT * FROM public.backfill_order_items()`);
      expect(await kinds(viaBackfill)).toEqual([[MOMO, "drink"], [MOMO, null]]);
    });

    it("a sync never replaces a stored kind with a missing one, even when the previous version rewrote the JSON", async () => {
      const order = await placed([momo(1), tea(1)]);
      const lines = (await db.query(`SELECT id, menu_item_id FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [order.id])).rows;

      // The previous app version changes a quantity and writes the JSON without the kind.
      const rewritten = (await db.query(`SELECT items FROM public.orders WHERE id = $1`, [order.id])).rows[0].items.map(
        (line: Record<string, unknown>) => {
          const { kind_at_order: _dropped, ...rest } = line;
          void _dropped;
          return rest.menu_item_id === MOMO ? { ...rest, quantity: 5, subtotal: 500 } : rest;
        },
      );
      await db.query(`UPDATE public.orders SET items = $2::jsonb WHERE id = $1`, [order.id, JSON.stringify(rewritten)]);
      const changed = await db.query(`SELECT public.sync_order_from_json($1) AS changed`, [order.id]);

      expect(changed.rows[0].changed).toBe(true);
      const rows = (await db.query(`SELECT id, quantity, kind_at_order FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [order.id])).rows;
      expect(rows.map((r) => [r.id, Number(r.quantity), r.kind_at_order])).toEqual([
        [lines[0].id, 5, "food"],
        [lines[1].id, 1, "drink"],
      ]);
    });

    it("a sync gives a line the previous version added no kind, or the kind its JSON carries", async () => {
      const order = await placed([momo(1)]);
      const items = (await db.query(`SELECT items FROM public.orders WHERE id = $1`, [order.id])).rows[0].items as unknown[];
      const added = [...items, jsonLine({ line_id: "from-old-app", menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", unit_price: 50, subtotal: 50 })];
      await db.query(`UPDATE public.orders SET items = $2::jsonb WHERE id = $1`, [order.id, JSON.stringify(added)]);
      await db.query(`SELECT public.sync_order_from_json($1)`, [order.id]);

      expect(await kinds(order.id)).toEqual([[MOMO, "food"], [TEA, null]]);

      // A line that carries a kind (a newer version's JSON) keeps it.
      const withKind = [
        ...added,
        jsonLine({ line_id: "from-new-app", menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", quantity: 2, unit_price: 50, subtotal: 100, kind_at_order: "drink" }),
      ];
      await db.query(`UPDATE public.orders SET items = $2::jsonb WHERE id = $1`, [order.id, JSON.stringify(withKind)]);
      await db.query(`SELECT public.sync_order_from_json($1)`, [order.id]);
      expect(await kinds(order.id)).toEqual([[MOMO, "food"], [TEA, null], [TEA, "drink"]]);
    });
  });

  describe("since when Food and Drinks are recorded", () => {
    it("is null until a line has a kind, then the placing time of the first one, for that restaurant only", async () => {
      expect(await catalog.readKindSince(BIZ_A)).toBeNull();

      // A line with no kind does not start it, however early it was placed.
      const unknown = await placed([snap(MISSING, "55555555-0000-0000-0000-0000000000ff", 10, "Gone")], TABLES[0]);
      await db.query(`UPDATE public.order_items SET placed_at = '2026-11-01T04:00:00Z' WHERE order_id = $1`, [unknown.id]);
      expect(await catalog.readKindSince(BIZ_A)).toBeNull();

      const first = await placed([momo(1)], TABLES[1]);
      await db.query(`UPDATE public.order_items SET placed_at = '2026-12-01T04:00:00Z' WHERE order_id = $1`, [first.id]);
      await placed([tea(1)], TABLES[2]); // placed now, later than the first

      expect(await catalog.readKindSince(BIZ_A)).toBe("2026-12-01T04:00:00.000Z");
      expect(await catalog.readKindSince(BIZ_B)).toBeNull();
    });
  });
});
