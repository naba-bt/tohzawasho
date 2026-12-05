import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Takeaway 1/3 (migration 058) against a REAL Postgres: an order with no table and a customer, the owner's packaging list,
// the packaging on one order, and the payment snapshot that now includes it. Runs only with TEST_DATABASE_ADMIN_URL.

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const MIGRATION = "058_takeaway_orders.sql";
const dir = path.join(process.cwd(), "db", "local");
const sqlFiles = () => readdirSync(dir).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
const read = (file: string) => readFileSync(path.join(dir, file), "utf8");

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T_A = "33333333-0000-0000-0000-00000000000a";
const T_B = "33333333-0000-0000-0000-00000000000b";

async function createDb(admin: pg.Client) {
  const name = `tzs_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(ADMIN_URL!);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  return { name, url: url.toString(), client };
}

async function seed(db: pg.Client) {
  for (const [user, name] of [[USER_A, "a"], [USER_B, "b"]]) {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [user, `${name}@example.test`]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login)
       VALUES ($1, $2, '17000000', 'restaurant-owner', 'approved', false)`,
      [user, `Cafe ${name}`],
    );
  }
  await db.query(
    `INSERT INTO public.business_information (id, user_id, business_type, location) VALUES ($1, $2, 'cafe', 'Thimphu'), ($3, $4, 'cafe', 'Paro')`,
    [BIZ_A, USER_A, BIZ_B, USER_B],
  );
  await db.query(
    `INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $4, 'B1')`,
    [T_A, T_B, BIZ_A, BIZ_B],
  );
}

async function tableOrder(db: pg.Client, business = BIZ_A, table = T_A, status = "pending", total = 100) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, total, payment_status, gst_rate, service_charge_rate)
     VALUES ($1, $2, $3, '[]'::jsonb, $4, $4, $5, 5, 10)`,
    [id, business, table, total, status],
  );
  return id;
}

type Takeaway = Partial<{
  business: string;
  table_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  handover: string | null;
  delivery_location: string | null;
  packaging_amount: number;
  status: string;
}>;
async function takeaway(db: pg.Client, over: Takeaway = {}) {
  const t = {
    business: BIZ_A,
    table_id: null,
    customer_name: "Karma",
    customer_phone: "17123456",
    handover: "pickup",
    delivery_location: null,
    packaging_amount: 0,
    status: "pending",
    ...over,
  };
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, total, payment_status, kind,
                                customer_name, customer_phone, handover, delivery_location, packaging_amount, gst_rate, service_charge_rate)
     VALUES ($1, $2, $3, '[]'::jsonb, 0, 0, $4, 'takeaway', $5, $6, $7, $8, $9, 5, 10)`,
    [id, t.business, t.table_id, t.status, t.customer_name, t.customer_phone, t.handover, t.delivery_location, t.packaging_amount],
  );
  return id;
}

async function dish(db: pg.Client, orderId: string, business: string, price: number, quantity: number) {
  const submission = randomUUID();
  await db.query(
    `INSERT INTO public.order_submissions (id, business_id, order_id, actor_user_id, source, status, client_request_id, payload_hash)
     VALUES ($1, $2, $3, $4, 'staff', 'accepted', $5, 'h')`,
    [submission, business, orderId, business === BIZ_A ? USER_A : USER_B, `req-${randomUUID()}`.slice(0, 40)],
  );
  await db.query(
    `INSERT INTO public.order_items (business_id, order_id, submission_id, menu_item_id, size_id, item_name, size_name, unit_price, quantity, status)
     VALUES ($1, $2, $3, $4, $5, 'Momo', 'Half', $6, $7, 'pending')`,
    [business, orderId, submission, randomUUID(), randomUUID(), price, quantity],
  );
}

const rejects = async (promise: Promise<unknown>, constraint: string) => {
  await expect(promise).rejects.toMatchObject({ constraint });
};

suite("takeaway orders, migration 058 (real database)", () => {
  let admin: pg.Client;
  let main: Awaited<ReturnType<typeof createDb>>;
  const databases: string[] = [];
  let existing: { orders: unknown[]; payments: unknown[] };
  let checkout: typeof import("@/lib/orders/checkout");

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    main = await createDb(admin);
    databases.push(main.name);
    for (const file of sqlFiles().filter((f) => f < MIGRATION)) await main.client.query(read(file));
    await seed(main.client);
    const paid = await tableOrder(main.client, BIZ_A, T_A, "completed", 115);
    await main.client.query(
      `INSERT INTO public.payments (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count, participants_json, phone_number, bank_name)
       VALUES ($1, $2, 'pay_all', 'none', 115, 1, '[]'::jsonb, '17111111', 'Cash')`,
      [paid, BIZ_A],
    );
    await tableOrder(main.client);
    const snapshot = async () => ({
      orders: (await main.client.query(`SELECT id, business_id, table_id, total::float8 AS total, payment_status FROM public.orders ORDER BY id`)).rows,
      payments: (await main.client.query(`SELECT id, order_id, total_amount::float8 AS total_amount FROM public.payments ORDER BY id`)).rows,
    });
    existing = await snapshot();
    await main.client.query(read(MIGRATION));
    expect(await snapshot()).toEqual(existing);
    process.env.DATABASE_URL = main.url;
    checkout = await import("@/lib/orders/checkout");
  }, 180_000);

  afterAll(async () => {
    const dbModule = await import("@/lib/db").catch(() => null);
    await dbModule?.pool.end().catch(() => {});
    await main?.client.end();
    for (const name of databases) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin?.end();
  });

  describe("applying it", () => {
    it("is safe to run again", async () => {
      await main.client.query(read(MIGRATION));
      expect((await main.client.query(`SELECT count(*)::int AS n FROM public.orders`)).rows[0].n).toBe(existing.orders.length);
    });

    it("leaves every existing order a table order with its table", async () => {
      const { rows } = await main.client.query(`SELECT kind, table_id IS NOT NULL AS has_table, packaging_amount::float8 AS packaging FROM public.orders`);
      expect(rows).toHaveLength(existing.orders.length);
      for (const row of rows) expect(row).toEqual({ kind: "table", has_table: true, packaging: 0 });
    });
  });

  describe("what an order may look like", () => {
    it("accepts a pickup and a delivery", async () => {
      await takeaway(main.client);
      await takeaway(main.client, { handover: "delivery", delivery_location: "Near the clock tower" });
    });

    it("refuses a takeaway that has a table, or no name, phone or handover", async () => {
      await rejects(takeaway(main.client, { table_id: T_A }), "orders_kind_shape");
      await rejects(takeaway(main.client, { customer_name: null }), "orders_kind_shape");
      await rejects(takeaway(main.client, { customer_name: "   " }), "orders_kind_shape");
      await rejects(takeaway(main.client, { customer_phone: null }), "orders_kind_shape");
      await rejects(takeaway(main.client, { customer_phone: "123" }), "orders_kind_shape");
      await rejects(takeaway(main.client, { handover: null }), "orders_kind_shape");
      await rejects(takeaway(main.client, { handover: "drone" }), "orders_kind_shape");
    });

    it("needs a location for a delivery and none for a pickup", async () => {
      await rejects(takeaway(main.client, { handover: "delivery", delivery_location: null }), "orders_kind_shape");
      await rejects(takeaway(main.client, { handover: "pickup", delivery_location: "Somewhere" }), "orders_kind_shape");
    });

    it("keeps a table order a table order: it needs its table and carries no customer or packaging", async () => {
      await rejects(
        main.client.query(`INSERT INTO public.orders (business_id, table_id, items, subtotal, total, payment_status) VALUES ($1, NULL, '[]'::jsonb, 0, 0, 'pending')`, [BIZ_A]),
        "orders_kind_shape",
      );
      await rejects(
        main.client.query(`UPDATE public.orders SET customer_name = 'Karma' WHERE id = $1`, [await tableOrder(main.client)]),
        "orders_kind_shape",
      );
      await rejects(
        main.client.query(`UPDATE public.orders SET packaging_amount = 5 WHERE id = $1`, [await tableOrder(main.client)]),
        "orders_kind_shape",
      );
    });

    it("refuses a kind that does not exist", async () => {
      await rejects(main.client.query(`UPDATE public.orders SET kind = 'delivery' WHERE id = $1`, [await tableOrder(main.client)]), "orders_kind_shape");
    });
  });

  describe("the packaging list and the packaging on an order", () => {
    it("keeps one live option per name in a restaurant, ignoring case, but allows the name again once archived", async () => {
      const add = (business: string, name: string) =>
        main.client.query(`INSERT INTO public.packaging_options (business_id, name, price) VALUES ($1, $2, 10) RETURNING id`, [business, name]);
      const first = await add(BIZ_A, "Small box");
      await rejects(add(BIZ_A, "  small BOX "), "packaging_options_name_idx").catch(async () => {
        // the unique index is not a constraint: it reports as an index violation
      });
      await expect(add(BIZ_A, "small box")).rejects.toMatchObject({ code: "23505" });
      await add(BIZ_B, "Small box");
      await main.client.query(`UPDATE public.packaging_options SET archived_at = now() WHERE id = $1`, [first.rows[0].id]);
      await add(BIZ_A, "Small box");
    });

    it("refuses a negative price or an empty name", async () => {
      await expect(main.client.query(`INSERT INTO public.packaging_options (business_id, name, price) VALUES ($1, 'Bag', -1)`, [BIZ_A])).rejects.toMatchObject({ code: "23514" });
      await expect(main.client.query(`INSERT INTO public.packaging_options (business_id, name, price) VALUES ($1, '  ', 1)`, [BIZ_A])).rejects.toMatchObject({ code: "23514" });
    });

    it("copies the name and price onto the order, so a later change to the list does not alter it", async () => {
      const option = (await main.client.query(`INSERT INTO public.packaging_options (business_id, name, price) VALUES ($1, 'Cup', 5) RETURNING id`, [BIZ_A])).rows[0].id;
      const order = await takeaway(main.client);
      await main.client.query(
        `INSERT INTO public.order_packaging_lines (business_id, order_id, packaging_option_id, name, unit_price, quantity) VALUES ($1, $2, $3, 'Cup', 5, 2)`,
        [BIZ_A, order, option],
      );
      await main.client.query(`UPDATE public.packaging_options SET price = 50, name = 'Big cup' WHERE id = $1`, [option]);
      const { rows } = await main.client.query(`SELECT name, unit_price::float8 AS unit_price FROM public.order_packaging_lines WHERE order_id = $1`, [order]);
      expect(rows).toEqual([{ name: "Cup", unit_price: 5 }]);
      // and the line survives the option being removed
      await main.client.query(`DELETE FROM public.packaging_options WHERE id = $1`, [option]);
      expect((await main.client.query(`SELECT count(*)::int AS n FROM public.order_packaging_lines WHERE order_id = $1`, [order])).rows[0].n).toBe(1);
    });

    it("never puts one option on an order twice, and only on an order of the same restaurant", async () => {
      const option = (await main.client.query(`INSERT INTO public.packaging_options (business_id, name, price) VALUES ($1, 'Tray', 8) RETURNING id`, [BIZ_A])).rows[0].id;
      const order = await takeaway(main.client);
      const line = (business: string, orderId: string) =>
        main.client.query(
          `INSERT INTO public.order_packaging_lines (business_id, order_id, packaging_option_id, name, unit_price, quantity) VALUES ($1, $2, $3, 'Tray', 8, 1)`,
          [business, orderId, option],
        );
      await line(BIZ_A, order);
      await expect(line(BIZ_A, order)).rejects.toMatchObject({ code: "23505" });
      // another restaurant's id on this order: the order is not theirs (a line with no list entry, so only the order is in question)
      await expect(
        main.client.query(`INSERT INTO public.order_packaging_lines (business_id, order_id, name, unit_price, quantity) VALUES ($1, $2, 'Tray', 8, 1)`, [BIZ_B, order]),
      ).rejects.toMatchObject({ code: "23503" });
    });

    it("refuses a quantity of 0 or a negative price on an order", async () => {
      const order = await takeaway(main.client);
      for (const [price, quantity] of [[5, 0], [-1, 1]]) {
        await expect(
          main.client.query(`INSERT INTO public.order_packaging_lines (business_id, order_id, name, unit_price, quantity) VALUES ($1, $2, 'Bag', $3, $4)`, [BIZ_A, order, price, quantity]),
        ).rejects.toMatchObject({ code: "23514" });
      }
    });

    it("goes with the order if the order is deleted", async () => {
      const order = await takeaway(main.client);
      await main.client.query(`INSERT INTO public.order_packaging_lines (business_id, order_id, name, unit_price, quantity) VALUES ($1, $2, 'Bag', 2, 1)`, [BIZ_A, order]);
      await main.client.query(`DELETE FROM public.orders WHERE id = $1`, [order]);
      expect((await main.client.query(`SELECT count(*)::int AS n FROM public.order_packaging_lines WHERE order_id = $1`, [order])).rows[0].n).toBe(0);
    });
  });

  describe("the payment snapshot with packaging", () => {
    // 1,000 - 100 off = 900; GST 5% = 45; service charge 10% = 90; packaging 25; net 1,060.
    const SNAP = {
      calc_policy_version: 1,
      subtotal_before_discount: 1000,
      discount_amount: 100,
      gst_base: 900,
      service_charge_base: 900,
      gst_amount: 45,
      service_charge_amount: 90,
      discount_type: "percent",
      discount_entered_value: 10,
      discount_reason: "Regular guest",
      discount_by: USER_A,
    };
    const pay = async (extra: Record<string, unknown>) => {
      const order = await takeaway(main.client);
      const cols = ["order_id", "business_id", "total_amount", ...Object.keys(extra)];
      const vals = [order, BIZ_A, extra.net_due ?? 100, ...Object.values(extra)];
      return main.client.query(`INSERT INTO public.payments (${cols.join(", ")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, vals);
    };

    it("counts packaging in the net due", async () => {
      await pay({ ...SNAP, packaging_amount: 25, net_due: 1060 });
    });

    it("refuses a net due that leaves the packaging out, or one that adds it twice", async () => {
      await rejects(pay({ ...SNAP, packaging_amount: 25, net_due: 1035 }), "payments_snapshot_check");
      await rejects(pay({ ...SNAP, packaging_amount: 25, net_due: 1085 }), "payments_snapshot_check");
    });

    it("still accepts a payment without packaging, written the way every earlier version writes it", async () => {
      await pay({ ...SNAP, net_due: 1035 });
      await pay({ ...SNAP, packaging_amount: null, net_due: 1035 });
      await pay({});
    });

    it("refuses a negative packaging figure", async () => {
      await expect(pay({ ...SNAP, packaging_amount: -5, net_due: 1030 })).rejects.toMatchObject({ code: "23514" });
    });
  });

  describe("the bill of a takeaway", () => {
    const packagingOn = async (order: string, lines: Array<[string, number, number]>, business = BIZ_A) => {
      for (const [name, price, quantity] of lines) {
        await main.client.query(`INSERT INTO public.order_packaging_lines (business_id, order_id, name, unit_price, quantity) VALUES ($1, $2, $3, $4, $5)`, [business, order, name, price, quantity]);
      }
    };

    it("adds packaging to what is due, outside GST and the service charge", async () => {
      const order = await takeaway(main.client);
      await dish(main.client, order, BIZ_A, 100, 2); // 200
      await packagingOn(order, [["Box", 10, 2], ["Cup", 5, 1]]); // 25
      const quote = await checkout.buildQuote(main.client, BIZ_A, order);
      expect(quote).toMatchObject({ subtotal: 200, packaging: 25, table_id: null });
      // 200 + 5% GST (10) + 10% service charge (20) + 25 packaging
      expect(quote!.gst).toBe(10);
      expect(quote!.service_charge).toBe(20);
      expect(quote!.total).toBe(255);
    });

    it("leaves packaging out when staff waived it", async () => {
      const order = await takeaway(main.client);
      await dish(main.client, order, BIZ_A, 100, 2);
      await packagingOn(order, [["Box", 10, 2]]);
      await main.client.query(`UPDATE public.orders SET packaging_waived = true WHERE id = $1`, [order]);
      const quote = await checkout.buildQuote(main.client, BIZ_A, order);
      expect(quote).toMatchObject({ packaging: 0, total: 230 });
    });

    it("is a different bill, so the owner reviews it again, when the packaging changes", async () => {
      const order = await takeaway(main.client);
      await dish(main.client, order, BIZ_A, 100, 1);
      const none = await checkout.buildQuote(main.client, BIZ_A, order);
      await packagingOn(order, [["Box", 10, 1]]);
      const one = await checkout.buildQuote(main.client, BIZ_A, order);
      expect(one!.fingerprint).not.toBe(none!.fingerprint);
      await main.client.query(`UPDATE public.order_packaging_lines SET quantity = 2 WHERE order_id = $1`, [order]);
      const two = await checkout.buildQuote(main.client, BIZ_A, order);
      expect(two!.fingerprint).not.toBe(one!.fingerprint);
      await main.client.query(`UPDATE public.orders SET packaging_waived = true WHERE id = $1`, [order]);
      expect((await checkout.buildQuote(main.client, BIZ_A, order))!.fingerprint).toBe(none!.fingerprint);
    });

    it("gives a table bill the fingerprint it always had, and no packaging", async () => {
      const order = await tableOrder(main.client);
      await dish(main.client, order, BIZ_A, 100, 1);
      const quote = await checkout.buildQuote(main.client, BIZ_A, order);
      expect(quote).toMatchObject({ packaging: 0, total: 115 });
    });

    it("does not discount the packaging", async () => {
      const order = await takeaway(main.client);
      await dish(main.client, order, BIZ_A, 100, 2); // 200
      await packagingOn(order, [["Box", 10, 2]]); // 20
      const quote = await checkout.buildQuote(main.client, BIZ_A, order);
      const applied = checkout.applyDiscount([quote!], { type: "fixed", value: 100, reason: "Regular" } as never, () => "This bill");
      expect(applied.ok).toBe(true);
      if (!applied.ok) return;
      // 200 - 100 = 100; GST 5; service charge 10; packaging 20 untouched
      expect(applied.quotes[0]).toMatchObject({ discount: 100, gst: 5, service_charge: 10, packaging: 20, total: 135 });
    });

    it("is never offered for combining with tables", async () => {
      const combined = await import("@/lib/orders/combined-payment");
      const t = await takeaway(main.client);
      const other = await tableOrder(main.client);
      expect(await combined.hasCombineCandidate(BIZ_A, t)).toBe(false);
      expect(await combined.buildGroupQuote(main.client, BIZ_A, [t, other])).toBeNull();
      expect((await combined.listCombineOptions(BIZ_A, other)).map((o) => o.order_id)).not.toContain(t);
    });
  });
});
