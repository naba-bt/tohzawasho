import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Billing 1/5 (issue #155, migration 043) against a REAL Postgres: the structures for combined billing, discounts and
// checkout request ids, added with no behaviour change. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const MIGRATION = "043_billing_schema.sql";
const dir = path.join(process.cwd(), "db", "local");
const sqlFiles = () => readdirSync(dir).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
const read = (file: string) => readFileSync(path.join(dir, file), "utf8");

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T_A = "33333333-0000-0000-0000-00000000000a";
const T_PRACTICE = "33333333-0000-0000-0000-0000000000f1";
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

// Businesses A and B, three tables (and A's practice table).
async function seedBusinesses(db: pg.Client) {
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
    `INSERT INTO public.restaurant_tables (id, business_id, table_number, is_test) VALUES ($1, $4, 'T1', false), ($2, $4, 'Practice', true), ($3, $5, 'B1', false)`,
    [T_A, T_PRACTICE, T_B, BIZ_A, BIZ_B],
  );
}

async function newOrder(db: pg.Client, business: string, table: string, status = "completed", total = 100) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, total, payment_status) VALUES ($1, $2, $3, '[]'::jsonb, $4, $4, $5)`,
    [id, business, table, total, status],
  );
  return id;
}

// The insert the PREVIOUS app version does: only the columns that existed before 043.
async function oldPayment(db: pg.Client, orderId: string, business: string, total = 100) {
  const { rows } = await db.query(
    `INSERT INTO public.payments (order_id, business_id, payment_mode, split_strategy, total_amount, participant_count, participants_json, phone_number, journal_number, bank_name)
     VALUES ($1, $2, 'pay_all', 'none', $3, 1, '[]'::jsonb, '17111111', NULL, 'Cash') RETURNING id`,
    [orderId, business, total],
  );
  return rows[0].id as string;
}

// A payment with extra (new) columns, in its own order.
async function payment(db: pg.Client, extra: Record<string, unknown> = {}, business = BIZ_A, table = T_A) {
  const orderId = await newOrder(db, business, table);
  const cols = ["order_id", "business_id", "total_amount", ...Object.keys(extra)];
  const vals = [orderId, business, extra.net_due ?? 100, ...Object.values(extra)];
  const { rows } = await db.query(
    `INSERT INTO public.payments (${cols.join(", ")}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    vals,
  );
  return { id: rows[0].id as string, orderId };
}

const group = async (db: pg.Client, over: Record<string, unknown> = {}) => {
  const g = {
    business_id: BIZ_A,
    created_by: USER_A,
    order_count: 2,
    subtotal_before_discount: 200,
    discount_total: 0,
    gst_total: 10,
    service_charge_total: 20,
    total_amount: 230,
    calc_policy_version: 1,
    receipt_snapshot: JSON.stringify({ version: 1 }),
    bank_name: "Cash",
    ...over,
  };
  const keys = Object.keys(g);
  const { rows } = await db.query(
    `INSERT INTO public.payment_groups (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    Object.values(g),
  );
  return rows[0].id as string;
};

// A snapshot that holds together: 1,000 - 100 off = 900; GST 5% = 45; service charge 10% = 90; net 1,035.
const SNAP = {
  calc_policy_version: 1,
  subtotal_before_discount: 1000,
  discount_amount: 100,
  gst_base: 900,
  service_charge_base: 900,
  gst_amount: 45,
  service_charge_amount: 90,
  net_due: 1035,
  discount_type: "percent",
  discount_entered_value: 10,
  discount_reason: "Regular guest",
  discount_by: USER_A,
};

const request = async (db: pg.Client, over: Record<string, unknown>) => {
  const r = { business_id: BIZ_A, request_id: `req-${randomUUID()}`, actor_user_id: USER_A, ...over };
  const keys = Object.keys(r);
  return db.query(`INSERT INTO public.checkout_requests (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(r));
};

suite("billing schema, migration 043 (real database)", () => {
  let admin: pg.Client;
  let main: Awaited<ReturnType<typeof createDb>>;
  let before: { payments: unknown[]; orders: number };
  let afterFirst: { payments: unknown[]; orders: number };
  let existingPayment: string;
  const databases: string[] = [];

  const snapshotOfData = async (db: pg.Client) => ({
    payments: (await db.query(`SELECT id, order_id, business_id, total_amount::float8 AS total_amount, bank_name FROM public.payments ORDER BY id`)).rows,
    orders: (await db.query(`SELECT count(*)::int AS n FROM public.orders`)).rows[0].n as number,
  });

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    main = await createDb(admin);
    databases.push(main.name);
    // The schema as it is on the server today, with orders and payments already in it.
    for (const file of sqlFiles().filter((f) => f < MIGRATION)) await main.client.query(read(file));
    await seedBusinesses(main.client);
    const paid = await newOrder(main.client, BIZ_A, T_A);
    existingPayment = await oldPayment(main.client, paid, BIZ_A, 100);
    const paidB = await newOrder(main.client, BIZ_B, T_B);
    await oldPayment(main.client, paidB, BIZ_B, 100);
    await newOrder(main.client, BIZ_A, T_A, "pending");
    before = await snapshotOfData(main.client);

    await main.client.query(read(MIGRATION));
    afterFirst = await snapshotOfData(main.client);
    // The dev server's pool and the database adapter read DATABASE_URL when first imported: point them at this database.
    process.env.DATABASE_URL = main.url;
  }, 180_000);

  afterAll(async () => {
    const dbModule = await import("@/lib/db").catch(() => null);
    await dbModule?.pool.end().catch(() => {});
    await main?.client.end();
    for (const name of databases) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin?.end();
  });

  describe("applying it", () => {
    it("changes no existing data, and a second run changes nothing either", async () => {
      expect(afterFirst).toEqual(before);
      const constraints = async () =>
        (await main.client.query(`SELECT conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY conname`)).rows.map((r) => r.conname);
      const names = await constraints();

      await main.client.query(read(MIGRATION));

      expect(await snapshotOfData(main.client)).toEqual(before);
      expect(await constraints()).toEqual(names);
    });

    it("leaves the new columns empty on existing payments, and the existing keys in place", async () => {
      const { rows } = await main.client.query(`SELECT * FROM public.payments WHERE id = $1`, [existingPayment]);
      expect(rows[0]).toMatchObject({ payment_group_id: null, calc_policy_version: null, net_due: null, discount_by: null });

      const keys = (await main.client.query(
        `SELECT conname, cardinality(conkey) AS columns, convalidated FROM pg_constraint WHERE conrelid = 'public.payments'::regclass AND contype = 'f' ORDER BY conname`,
      )).rows;
      // The single-column key to orders is still there, and the new ones are composite and checked.
      expect(keys.find((k) => k.conname === "payments_order_id_fkey")).toMatchObject({ columns: 1 });
      expect(keys.find((k) => k.conname === "payments_order_business_fk")).toMatchObject({ columns: 2, convalidated: true });
      expect(keys.find((k) => k.conname === "payments_group_business_fk")).toMatchObject({ columns: 2 });
      // Nothing points from orders back to payments.
      const back = await main.client.query(`SELECT 1 FROM pg_constraint WHERE conrelid = 'public.orders'::regclass AND confrelid = 'public.payments'::regclass`);
      expect(back.rowCount).toBe(0);
    });
  });

  describe("the previous app version", () => {
    it("still pays an order with the columns it knows, and still reads payments through the database adapter", async () => {
      const orderId = await newOrder(main.client, BIZ_A, T_A);
      const id = await oldPayment(main.client, orderId, BIZ_A, 250);

      const { supabaseAdmin } = await import("@/lib/supabase/server");
      const viaOrders = await supabaseAdmin
        .from("orders")
        .select("total, payments!inner(created_at)")
        .eq("business_id", BIZ_A)
        .eq("payment_status", "completed");
      expect(viaOrders.error).toBeNull();
      expect((viaOrders.data ?? []).length).toBeGreaterThanOrEqual(2);

      const viaPayments = await supabaseAdmin.from("payments").select("total_amount, order:orders(total)").eq("id", id).single();
      expect(viaPayments.error).toBeNull();
      expect(viaPayments.data).toMatchObject({ order: { total: 100 } });
      expect(Number((viaPayments.data as { total_amount: number }).total_amount)).toBe(250);
    });

    it("the Transactions page still lists payments", async () => {
      const { readTransactionsPage } = await import("@/lib/orders/transactions");
      const page = await readTransactionsPage(BIZ_A, { page: 1, pageSize: 50, sortDir: "desc" });
      expect(page.total).toBeGreaterThanOrEqual(2);
      expect(page.received).toBeGreaterThan(0);
    });

    it("practice orders still cannot be paid", async () => {
      const practice = await newOrder(main.client, BIZ_A, T_PRACTICE, "pending");
      await expect(oldPayment(main.client, practice, BIZ_A)).rejects.toThrow(/practice order cannot be paid/);
    });
  });

  describe("links across two restaurants", () => {
    it("a payment cannot belong to another restaurant's order", async () => {
      const orderOfB = await newOrder(main.client, BIZ_B, T_B);
      await expect(oldPayment(main.client, orderOfB, BIZ_A)).rejects.toMatchObject({ code: "23503", constraint: "payments_order_business_fk" });
    });

    it("a payment cannot join another restaurant's group", async () => {
      const groupOfB = await group(main.client, { business_id: BIZ_B, created_by: USER_B });
      await expect(payment(main.client, { payment_group_id: groupOfB })).rejects.toMatchObject({ code: "23503", constraint: "payments_group_business_fk" });
      // Its own restaurant's group is fine.
      const own = await group(main.client);
      await payment(main.client, { payment_group_id: own });
    });

    it("a checkout request cannot point at another restaurant's payment or group", async () => {
      const paymentOfB = await payment(main.client, {}, BIZ_B, T_B);
      await expect(request(main.client, { state: "completed", checkout_type: "single", request_fingerprint: "f", payment_id: paymentOfB.id })).rejects.toMatchObject({
        code: "23503",
        constraint: "checkout_requests_payment_fk",
      });
      const groupOfB = await group(main.client, { business_id: BIZ_B, created_by: USER_B });
      await expect(request(main.client, { state: "completed", checkout_type: "combined", request_fingerprint: "f", payment_group_id: groupOfB })).rejects.toMatchObject({
        code: "23503",
        constraint: "checkout_requests_group_fk",
      });
    });
  });

  describe("checkout requests", () => {
    it("rejects the same request id twice in one restaurant, and accepts it in another", async () => {
      await request(main.client, { request_id: "same-request-1", state: "cancelled" });
      await expect(request(main.client, { request_id: "same-request-1", state: "cancelled" })).rejects.toMatchObject({ code: "23505" });
      await request(main.client, { request_id: "same-request-1", state: "cancelled", business_id: BIZ_B, actor_user_id: USER_B });
    });

    it("a completed single request links to exactly one payment, and a payment has at most one request", async () => {
      const p = await payment(main.client);
      await request(main.client, { state: "completed", checkout_type: "single", request_fingerprint: "fp", payment_id: p.id });
      await expect(request(main.client, { state: "completed", checkout_type: "single", request_fingerprint: "fp", payment_id: p.id })).rejects.toMatchObject({ code: "23505" });
    });

    it("a completed combined request links to exactly one group, and a group has at most one request", async () => {
      const g = await group(main.client);
      await request(main.client, { state: "completed", checkout_type: "combined", request_fingerprint: "fp", payment_group_id: g });
      await expect(request(main.client, { state: "completed", checkout_type: "combined", request_fingerprint: "fp", payment_group_id: g })).rejects.toMatchObject({ code: "23505" });
    });

    it("refuses a completed request that is missing something, links to both or to the wrong kind", async () => {
      const p = await payment(main.client);
      const g = await group(main.client);
      const bad = async (over: Record<string, unknown>) => expect(request(main.client, over)).rejects.toMatchObject({ code: "23514" });

      await bad({ state: "completed", checkout_type: "single", request_fingerprint: "fp" }); // no payment
      await bad({ state: "completed", checkout_type: "single", request_fingerprint: "fp", payment_id: p.id, payment_group_id: g }); // both
      await bad({ state: "completed", checkout_type: "single", request_fingerprint: "fp", payment_group_id: g }); // group for a single
      await bad({ state: "completed", checkout_type: "combined", request_fingerprint: "fp", payment_id: p.id }); // payment for a combined
      await bad({ state: "completed", request_fingerprint: "fp", payment_id: p.id }); // no type
      await bad({ state: "completed", checkout_type: "single", payment_id: p.id }); // no fingerprint
    });

    it("a cancelled request links to neither, and may have no type or fingerprint", async () => {
      await request(main.client, { state: "cancelled" });
      await request(main.client, { state: "cancelled", checkout_type: "combined", request_fingerprint: "fp" });
      const p = await payment(main.client);
      await expect(request(main.client, { state: "cancelled", payment_id: p.id })).rejects.toMatchObject({ code: "23514" });
    });

    it("has no pending state, and a request id of 8 to 64 characters", async () => {
      await expect(request(main.client, { state: "pending" })).rejects.toMatchObject({ code: "23514" });
      await expect(request(main.client, { state: "cancelled", request_id: "short" })).rejects.toMatchObject({ code: "23514" });
      await expect(request(main.client, { state: "cancelled", request_id: "x".repeat(65) })).rejects.toMatchObject({ code: "23514" });
    });

    it("is final: a row is never changed or deleted, and a payment or group it points at cannot be deleted", async () => {
      const p = await payment(main.client);
      await request(main.client, { request_id: "final-request-1", state: "completed", checkout_type: "single", request_fingerprint: "fp", payment_id: p.id });
      await request(main.client, { request_id: "final-request-2", state: "cancelled" });

      await expect(main.client.query(`UPDATE public.checkout_requests SET state = 'completed' WHERE request_id = 'final-request-2'`)).rejects.toThrow(/final/);
      await expect(main.client.query(`DELETE FROM public.checkout_requests WHERE request_id = 'final-request-1'`)).rejects.toThrow(/final/);
      await expect(main.client.query(`DELETE FROM public.payments WHERE id = $1`, [p.id])).rejects.toMatchObject({ code: "23503" });

      const g = await group(main.client);
      await request(main.client, { state: "completed", checkout_type: "combined", request_fingerprint: "fp", payment_group_id: g });
      await expect(main.client.query(`DELETE FROM public.payment_groups WHERE id = $1`, [g])).rejects.toMatchObject({ code: "23503" });
    });
  });

  describe("the payment snapshot", () => {
    it("takes a snapshot that holds together, with or without a discount", async () => {
      await payment(main.client, SNAP);
      // No discount: the discount fields stay empty and the share is 0.
      await payment(main.client, {
        calc_policy_version: 1,
        subtotal_before_discount: 100,
        discount_amount: 0,
        gst_base: 100,
        service_charge_base: 100,
        gst_amount: 5,
        service_charge_amount: 10,
        net_due: 115,
      });
    });

    it("is all or nothing", async () => {
      await expect(payment(main.client, { gst_amount: 5 })).rejects.toMatchObject({ code: "23514" });
      // Seven of the eight present, the net due missing.
      await expect(payment(main.client, { ...SNAP, net_due: null })).rejects.toMatchObject({ code: "23514" });
    });

    it("refuses figures that do not add up or do not match the money received", async () => {
      const bad = (over: Record<string, unknown>) => expect(payment(main.client, { ...SNAP, ...over })).rejects.toMatchObject({ code: "23514" });
      await bad({ net_due: 1036 }); // not the discounted subtotal plus both charges
      await bad({ discount_amount: 1001, discount_type: "fixed", discount_entered_value: 1001 }); // more than the subtotal
      await bad({ gst_amount: -45, net_due: 945 }); // negative charge
      await bad({ calc_policy_version: 0 });

      // net_due must also be what was received: total_amount comes from net_due in this helper, so set them apart.
      const orderId = await newOrder(main.client, BIZ_A, T_A);
      await expect(
        main.client.query(
          `INSERT INTO public.payments (order_id, business_id, total_amount, calc_policy_version, subtotal_before_discount, discount_amount, gst_base, service_charge_base, gst_amount, service_charge_amount, net_due)
           VALUES ($1, $2, 999, 1, 100, 0, 100, 100, 5, 10, 115)`,
          [orderId, BIZ_A],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("a discount always comes with its type, value, reason and owner", async () => {
      const bad = (over: Record<string, unknown>) => expect(payment(main.client, { ...SNAP, ...over })).rejects.toMatchObject({ code: "23514" });
      await bad({ discount_type: null });
      await bad({ discount_reason: null });
      await bad({ discount_by: null });
      await bad({ discount_entered_value: null });
      await bad({ discount_reason: "no" }); // too short
      await bad({ discount_reason: "x".repeat(201) }); // too long
      await bad({ discount_type: "free" });
      await bad({ discount_entered_value: 0 });
      await bad({ discount_entered_value: 101 }); // over 100 percent
    });

    it("an amount taken off needs a discount type, and a discount needs a snapshot", async () => {
      await expect(
        payment(main.client, { ...SNAP, discount_type: null, discount_entered_value: null, discount_reason: null, discount_by: null }),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        payment(main.client, { discount_type: "fixed", discount_entered_value: 50, discount_reason: "Birthday", discount_by: USER_A }),
      ).rejects.toMatchObject({ code: "23514" });
    });
  });

  describe("payment groups", () => {
    it("holds a combined payment's totals, and keeps one payment row per order", async () => {
      const g = await group(main.client, { discount_total: 20, subtotal_before_discount: 200, gst_total: 9, service_charge_total: 18, total_amount: 207 });
      const a = await payment(main.client, { payment_group_id: g });
      const b = await payment(main.client, { payment_group_id: g });
      const rows = await main.client.query(`SELECT id FROM public.payments WHERE payment_group_id = $1`, [g]);
      expect(rows.rows.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
      // Still one payment per order.
      await expect(main.client.query(`INSERT INTO public.payments (order_id, business_id, total_amount) VALUES ($1, $2, 1)`, [a.orderId, BIZ_A])).rejects.toMatchObject({ code: "23505" });
    });

    it("refuses totals that do not add up, a single table, no money and a receipt that is not an object", async () => {
      const bad = (over: Record<string, unknown>) => expect(group(main.client, over)).rejects.toMatchObject({ code: "23514" });
      await bad({ total_amount: 231 });
      await bad({ order_count: 1 });
      await bad({ discount_total: 201, total_amount: 29 }); // more than the subtotal
      await bad({ subtotal_before_discount: 0, discount_total: 0, gst_total: 0, service_charge_total: 0, total_amount: 0 });
      await bad({ receipt_snapshot: JSON.stringify([1]) });
      await bad({ bank_name: "Cheque" });
      await bad({ calc_policy_version: 0 });
    });
  });
});

suite("billing schema over existing data that disagrees, migration 043 (real database)", () => {
  let admin: pg.Client;
  let db: Awaited<ReturnType<typeof createDb>>;
  const notices: string[] = [];

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    db = await createDb(admin);
    for (const file of sqlFiles().filter((f) => f < MIGRATION)) await db.client.query(read(file));
    await seedBusinesses(db.client);
    // Older code never checked it: a payment saved under another restaurant's id than its order's.
    const order = await newOrder(db.client, BIZ_A, T_A);
    await oldPayment(db.client, order, BIZ_B);
    db.client.on("notice", (n) => notices.push(n.message ?? ""));
  }, 180_000);

  afterAll(async () => {
    await db?.client.end();
    if (db) await admin.query(`DROP DATABASE IF EXISTS ${db.name} WITH (FORCE)`).catch(() => {});
    await admin?.end();
  });

  it("applies, warns, leaves the key unvalidated and rewrites nothing, but still checks every new row", async () => {
    await db.client.query(read(MIGRATION));

    expect(notices.join("\n")).toMatch(/payments_order_business_fk left NOT VALID: 1 payment/);
    const key = (await db.client.query(`SELECT convalidated FROM pg_constraint WHERE conname = 'payments_order_business_fk'`)).rows[0];
    expect(key.convalidated).toBe(false);
    const stored = (await db.client.query(`SELECT business_id FROM public.payments`)).rows;
    expect(stored).toEqual([{ business_id: BIZ_B }]);

    const another = await newOrder(db.client, BIZ_A, T_A);
    await expect(oldPayment(db.client, another, BIZ_B)).rejects.toMatchObject({ code: "23503", constraint: "payments_order_business_fk" });
  });

  it("runs again without failing, and validates the key once the row is put right", async () => {
    await db.client.query(read(MIGRATION));
    expect((await db.client.query(`SELECT convalidated FROM pg_constraint WHERE conname = 'payments_order_business_fk'`)).rows[0].convalidated).toBe(false);

    await db.client.query(`UPDATE public.payments SET business_id = $1`, [BIZ_A]);
    await db.client.query(read(MIGRATION));
    expect((await db.client.query(`SELECT convalidated FROM pg_constraint WHERE conname = 'payments_order_business_fk'`)).rows[0].convalidated).toBe(true);
  });
});
