import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Billing 2/5 (issue #156) against a REAL Postgres, on seeded records of both kinds: payments with no snapshot (all
// the old ones), a payment with a snapshot, and tables paid together (a payment group). Revenue, history, the group
// receipt's rows, the edit guards and the single-table retry check must all read them right. One restaurant paid before
// migration 043 and went through every migration since, like the restaurants on the server. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const state = vi.hoisted(() => ({ userId: "" }));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  // Run the function directly: the caching itself is not under test here.
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn() }));
// The signed-in owner: the data underneath is the real adapter on the real database.
vi.mock("@/lib/auth/roles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/roles")>()),
  requireRole: vi.fn(async () => ({ ok: true, businessId: "22222222-0000-0000-0000-00000000000a", userId: state.userId, role: "restaurant-owner" })),
}));
vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/supabase/server")>();
  return {
    ...real,
    createSupabaseServerClient: async () => Object.assign(await real.createSupabaseServerClient(), { auth: { getUser: async () => ({ data: { user: { id: state.userId } } }) } }),
  };
});

const dir = path.join(process.cwd(), "db", "local");
const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const TABLES = [1, 2, 3, 4].map((n) => `33333333-0000-0000-0000-00000000000${n}`);
const TABLE_B = "33333333-0000-0000-0000-0000000000b1";
// The restaurant that was there before the billing work.
const BIZ_OLD = "22222222-0000-0000-0000-00000000000c";
const USER_OLD = "11111111-0000-0000-0000-00000000000c";
const TABLE_OLD = "33333333-0000-0000-0000-0000000000c1";

suite("billing readers (real database)", () => {
  let admin: pg.Client;
  let db: pg.Client;
  let dbName = "";
  let closePool: () => Promise<void>;
  let transactions: typeof import("@/lib/orders/transactions");
  let groupReceipt: typeof import("@/lib/billing/group-receipt");
  let paymentService: typeof import("@/lib/orders/payment");
  let paymentActions: typeof import("@/lib/actions/payment/actions");
  let analytics: typeof import("@/lib/actions/analytics/actions");

  const ids = { groupA: "", groupB: "", g1Row1: "", g1Row2: "", old1: "", snap: "", old2: "", g1Order1: "", before043: "" };

  async function owner(user: string, name: string) {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [user, `${name}@example.test`]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, $2, '17000000', 'restaurant-owner', 'approved', false)`,
      [user, `Cafe ${name}`],
    );
  }

  async function order(business: string, table: string, subtotal: number, total: number) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
       VALUES ($1, $2, $3, '[]'::jsonb, $4, 5, 10, $5, 'completed')`,
      [id, business, table, subtotal, total],
    );
    return id;
  }

  async function pay(
    orderId: string,
    business: string,
    at: string,
    total: number,
    payer: { bank: string; journal: string | null; phone: string },
    extra: Record<string, unknown> = {},
  ) {
    const participants = [{ participant_id: `p-${randomUUID()}`, person_index: 1, bank_name: payer.bank, journal_number: payer.journal, phone_number: payer.phone, amount: total }];
    const cols = ["order_id", "business_id", "created_at", "total_amount", "participants_json", "participant_count", "phone_number", "journal_number", "bank_name", ...Object.keys(extra)];
    const vals = [orderId, business, at, total, JSON.stringify(participants), 1, payer.phone, payer.journal, payer.bank, ...Object.values(extra)];
    const { rows } = await db.query(`INSERT INTO public.payments (${cols.join(", ")}) VALUES (${vals.map((_, i) => `$${i + 1}${i === 4 ? "::jsonb" : ""}`).join(", ")}) RETURNING id`, vals);
    return rows[0].id as string;
  }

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
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    const apply = async (list: string[]) => {
      for (const file of list) await db.query(readFileSync(path.join(dir, file), "utf8"));
    };
    await apply(files.filter((f) => f < "043"));
    await owner(USER_OLD, "old");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location) VALUES ($1, $2, 'cafe', 'Haa')`, [BIZ_OLD, USER_OLD]);
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'O1')`, [TABLE_OLD, BIZ_OLD]);
    ids.before043 = await pay(await order(BIZ_OLD, TABLE_OLD, 200, 230), BIZ_OLD, "2026-11-01T04:00:00Z", 230, { bank: "Cash", journal: null, phone: "17555555" });
    await apply(files.filter((f) => f >= "043"));

    await owner(USER_A, "a");
    await owner(USER_B, "b");
    state.userId = USER_A;
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location) VALUES ($1, $2, 'cafe', 'Thimphu'), ($3, $4, 'cafe', 'Paro')`, [BIZ_A, USER_A, BIZ_B, USER_B]);
    for (const [i, id] of TABLES.entries()) {
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, $3)`, [id, BIZ_A, `T${i + 1}`]);
    }
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'B1')`, [TABLE_B, BIZ_B]);

    // 1 Dec 2026 (Bhutan is UTC+6): an old payment, a payment with a snapshot, and two tables paid together. 2 Dec: an old payment.
    const cash = { bank: "Cash", journal: null, phone: "17111111" };
    ids.old1 = await pay(await order(BIZ_A, TABLES[0], 100, 115), BIZ_A, "2026-12-01T04:00:00Z", 115, cash);
    // 1,000 less 100 off: GST 45 and service charge 90 on 900. The order's own total is the bill BEFORE the discount (1,150).
    ids.snap = await pay(await order(BIZ_A, TABLES[1], 1000, 1150), BIZ_A, "2026-12-01T05:00:00Z", 1035, { bank: "BNB mPay", journal: "J-SNAP", phone: "17333333" }, {
      calc_policy_version: 1, subtotal_before_discount: 1000, discount_amount: 100, gst_base: 900, service_charge_base: 900, gst_amount: 45, service_charge_amount: 90, net_due: 1035,
      discount_type: "percent", discount_entered_value: 10, discount_reason: "Regular guest", discount_by: USER_A,
    });

    const groupPayer = { bank: "DK Bank", journal: "J-GRP", phone: "17222222" };
    const { rows: g } = await db.query(
      `INSERT INTO public.payment_groups (business_id, created_by, phone_number, journal_number, bank_name, participants_json, order_count,
                                         subtotal_before_discount, discount_total, gst_total, service_charge_total, total_amount, calc_policy_version, receipt_snapshot, created_at)
       VALUES ($1, $2, '17222222', 'J-GRP', 'DK Bank', $3::jsonb, 2, 300, 0, 15, 30, 345, 1, '{"version":1}'::jsonb, '2026-12-01T06:00:00Z') RETURNING id`,
      [BIZ_A, USER_A, JSON.stringify([{ participant_id: "gp1", person_index: 1, bank_name: "DK Bank", journal_number: "J-GRP", phone_number: "17222222", amount: 345 }])],
    );
    ids.groupA = g[0].id;
    ids.g1Order1 = await order(BIZ_A, TABLES[2], 200, 230);
    ids.g1Row1 = await pay(ids.g1Order1, BIZ_A, "2026-12-01T06:00:00Z", 230, groupPayer, {
      payment_group_id: ids.groupA, calc_policy_version: 1, subtotal_before_discount: 200, discount_amount: 0, gst_base: 200, service_charge_base: 200, gst_amount: 10, service_charge_amount: 20, net_due: 230,
    });
    ids.g1Row2 = await pay(await order(BIZ_A, TABLES[3], 100, 115), BIZ_A, "2026-12-01T06:00:00Z", 115, groupPayer, {
      payment_group_id: ids.groupA, calc_policy_version: 1, subtotal_before_discount: 100, discount_amount: 0, gst_base: 100, service_charge_base: 100, gst_amount: 5, service_charge_amount: 10, net_due: 115,
    });
    ids.old2 = await pay(await order(BIZ_A, TABLES[0], 50, 57.5), BIZ_A, "2026-12-02T04:00:00Z", 57.5, cash);

    // Another restaurant's combined payment, which must never show up for A.
    const { rows: gb } = await db.query(
      `INSERT INTO public.payment_groups (business_id, created_by, bank_name, order_count, subtotal_before_discount, gst_total, service_charge_total, total_amount, calc_policy_version, receipt_snapshot, created_at)
       VALUES ($1, $2, 'Cash', 2, 200, 0, 0, 200, 1, '{"version":1}'::jsonb, '2026-12-01T07:00:00Z') RETURNING id`,
      [BIZ_B, USER_B],
    );
    ids.groupB = gb[0].id;
    for (const subtotal of [100, 100]) {
      await pay(await order(BIZ_B, TABLE_B, subtotal, subtotal), BIZ_B, "2026-12-01T07:00:00Z", subtotal, { bank: "Cash", journal: null, phone: "" }, {
        payment_group_id: ids.groupB, calc_policy_version: 1, subtotal_before_discount: subtotal, discount_amount: 0, gst_base: subtotal, service_charge_base: subtotal, gst_amount: 0, service_charge_amount: 0, net_due: subtotal,
      });
    }

    transactions = await import("@/lib/orders/transactions");
    groupReceipt = await import("@/lib/billing/group-receipt");
    paymentService = await import("@/lib/orders/payment");
    paymentActions = await import("@/lib/actions/payment/actions");
    analytics = await import("@/lib/actions/analytics/actions");
    closePool = (await import("@/lib/db")).pool.end.bind((await import("@/lib/db")).pool);
  }, 180_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  });

  const page = (over: Record<string, unknown> = {}) =>
    transactions.readTransactionsPage(BIZ_A, { page: 1, pageSize: 50, sortDir: "desc", ...over });

  describe("revenue and tax reports", () => {
    const range = { start_date: "2026-12-01", end_date: "2026-12-02" };

    it("add the money received per payment row, with a snapshot's saved GST and charges, and never count a group on top of its rows", async () => {
      const { success, analytics: a } = await analytics.getRevenueAnalytics(range);

      expect(success).toBe(true);
      // 115 (old) + 1,035 (snapshot, after its discount) + 230 + 115 (the two tables paid together) + 57.5 (old)
      expect(a?.total_revenue).toBe(115 + 1035 + 230 + 115 + 57.5);
      expect(a?.total_orders).toBe(5); // each payment row once; the group is not a sixth
      // GST: old payments worked out from the order (5, 2.5), snapshots as saved (45, 10, 5): not 50 for the discounted one
      expect(a?.total_tax_collected).toBe(5 + 45 + 10 + 5 + 2.5);
      expect(a?.total_service_charge_collected).toBe(10 + 90 + 20 + 10 + 5);
      expect(a?.revenue_breakdown.subtotal).toBe(100 + 1000 + 200 + 100 + 50);
    });

    it("never include another restaurant's combined payment", async () => {
      const { analytics: a } = await analytics.getRevenueAnalytics(range);
      expect(a?.total_revenue).toBe(1552.5); // B's 200 is not in it
    });
  });

  describe("the Transactions list", () => {
    it("lists a combined payment as ONE entry, and the money received adds each payment once", async () => {
      const result = await page();

      expect(result.rows.map((r) => r.kind)).toEqual(["payment", "combined", "payment", "payment"]);
      expect(result.total).toBe(4);
      expect(result.allTotal).toBe(4);
      expect(result.received).toBe(57.5 + 345 + 1035 + 115); // the group's 345, not also its two rows
      expect(result.rows.filter((r) => r.kind === "combined").map((r) => r.id)).toEqual([ids.groupA]);
    });

    it("still lists a payment taken before migration 043, after every later migration", async () => {
      const old = (over: Record<string, unknown> = {}) =>
        transactions.readTransactionsPage(BIZ_OLD, { page: 1, pageSize: 50, sortDir: "desc", ...over });

      expect(await old()).toMatchObject({ rows: [{ kind: "payment", id: ids.before043 }], total: 1, allTotal: 1, received: 230, writtenOff: 0 });
      expect((await old({ search: "O1", bank: "Cash", date: "2026-11-01" })).total).toBe(1);
      expect((await old({ type: "takeaway" })).total).toBe(0);

      const [row] = await transactions.readPaymentsByIds(BIZ_OLD, [ids.before043]);
      expect(row).toMatchObject({ payment_group_id: null, calc_policy_version: null, net_due: null, order: { total: 230, kind: "table" } });
    });

    it("never splits a combined payment across pages: paging works on entries", async () => {
      const first = await page({ pageSize: 2, page: 1 });
      const second = await page({ pageSize: 2, page: 2 });

      expect(first.total).toBe(4);
      expect([...first.rows, ...second.rows].map((r) => r.id)).toEqual([ids.old2, ids.groupA, ids.snap, ids.old1]);
      expect(first.rows.filter((r) => r.id === ids.groupA)).toHaveLength(1);
      expect(second.rows.filter((r) => r.id === ids.groupA)).toHaveLength(0);
    });

    it("finds a combined payment by its payer's journal or phone number, or by any of its tables", async () => {
      for (const search of ["J-GRP", "17222222", "T3", "T4"]) {
        const found = await page({ search });
        expect(found.rows.map((r) => r.id), search).toEqual([ids.groupA]);
        expect(found.total).toBe(1);
      }
      // a table that was not part of it does not match
      expect((await page({ search: "T2" })).rows.map((r) => r.id)).toEqual([ids.snap]);
    });

    it("applies the bank, date and type filters to entries", async () => {
      expect((await page({ bank: "DK Bank" })).rows.map((r) => r.id)).toEqual([ids.groupA]);
      expect((await page({ bank: "Cash" })).rows.map((r) => r.id)).toEqual([ids.old2, ids.old1]);

      const firstDay = await page({ date: "2026-12-01" });
      expect(firstDay.total).toBe(3);
      expect(firstDay.rows.map((r) => r.kind)).toEqual(["combined", "payment", "payment"]);
      expect(firstDay.received).toBe(345 + 1035 + 115);

      expect((await page({ type: "payments" })).total).toBe(4); // a combined payment is a payment
      expect((await page({ type: "written_off" })).total).toBe(0);
    });

    it("tells take away payments apart: a Take away filter, the order's kind on the row, and a count in the analytics", async () => {
      const orderId = randomUUID();
      await db.query(
        `INSERT INTO public.orders (id, business_id, kind, customer_name, customer_phone, handover, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
         VALUES ($1, $2, 'takeaway', 'Pema', '17444444', 'pickup', '[]'::jsonb, 100, 5, 10, 115, 'completed')`,
        [orderId, BIZ_A],
      );
      const takeawayPayment = await pay(orderId, BIZ_A, "2026-12-03T04:00:00Z", 115, { bank: "Cash", journal: null, phone: "17444444" });
      try {
        const only = await page({ type: "takeaway" });
        expect(only.rows.map((r) => r.id)).toEqual([takeawayPayment]); // not the table payments, not the combined one
        expect(only.received).toBe(115);
        expect((await page({ type: "payments" })).total).toBe(5); // it is still a payment
        expect((await page({ type: "written_off" })).total).toBe(0);

        const rows = await transactions.readPaymentsByIds(BIZ_A, [takeawayPayment, ids.old1]); // in no particular order
        expect(rows.find((r) => r.id === takeawayPayment)?.order).toMatchObject({ kind: "takeaway" });
        expect((await transactions.readPaymentsByIds(BIZ_A, [ids.old1]))[0].order).toMatchObject({ kind: "table" });

        const { analytics: a } = await analytics.getRevenueAnalytics({ start_date: "2026-12-01", end_date: "2026-12-03" });
        expect(a?.current_period_orders).toBe(6);
        expect(a?.current_period_takeaway_orders).toBe(1);
      } finally {
        await db.query(`DELETE FROM public.payments WHERE id = $1`, [takeawayPayment]);
        await db.query(`DELETE FROM public.orders WHERE id = $1`, [orderId]);
      }
    });

    it("lists each table's share inside the combined entry, and another restaurant's group is not found", async () => {
      const [group] = await transactions.readGroupsByIds(BIZ_A, [ids.groupA]);

      expect(group).toMatchObject({ id: ids.groupA, total_amount: 345, subtotal: 300, discount: 0, gst: 15, service_charge: 30 });
      // Any payment of the group opens the receipt of the whole payment.
      expect([ids.g1Row1, ids.g1Row2]).toContain(group.receipt_payment_id);
      expect(group.tables.map((t) => [t.table_number, t.subtotal, t.discount, t.total])).toEqual([
        ["T3", 200, 0, 230],
        ["T4", 100, 0, 115],
      ]);
      expect(group.participants[0]).toMatchObject({ bank_name: "DK Bank", journal_number: "J-GRP" });

      expect(await transactions.readGroupsByIds(BIZ_A, [ids.groupB])).toEqual([]);
      expect((await transactions.readGroupsByIds(BIZ_B, [ids.groupB])).length).toBe(1);
    });

    it("still returns a payment with a snapshot as a payment, with its discount", async () => {
      const [snap] = await transactions.readPaymentsByIds(BIZ_A, [ids.snap]);
      expect(Number(snap.total_amount)).toBe(1035);
      expect(Number(snap.discount_amount)).toBe(100);
      expect(snap.payment_group_id).toBeNull();
    });
  });

  describe("the receipt of a combined payment", () => {
    it("reads every table of the group, for its own restaurant only", async () => {
      const rows = await groupReceipt.readGroupReceipt(BIZ_A, ids.groupA);

      expect(rows?.group).toMatchObject({ id: ids.groupA, total_amount: 345 });
      expect(rows?.tables.map((t) => [t.table_number, t.net_due, t.discount_amount])).toEqual([
        ["T3", 230, 0],
        ["T4", 115, 0],
      ]);
      expect(await groupReceipt.readGroupReceipt(BIZ_A, ids.groupB)).toBeNull();
      expect(await groupReceipt.readGroupReceipt(BIZ_B, ids.groupA)).toBeNull();
    });
  });

  describe("editing a combined payment's rows", () => {
    it("is refused by the server, for the payment and for a payer", async () => {
      const mode = await paymentActions.updatePayment(ids.g1Row1, { payment_mode: "split_bill" });
      expect(mode).toMatchObject({ success: false });
      expect(mode.error).toMatch(/several tables together/);

      const participantId = ((await db.query(`SELECT participants_json->0->>'participant_id' AS pid FROM public.payments WHERE id = $1`, [ids.g1Row1])).rows[0].pid) as string;
      const payer = await paymentActions.updatePaymentParticipant(ids.g1Row1, participantId, { journal_number: "CHANGED" });
      expect(payer).toMatchObject({ success: false });
      expect(payer.error).toMatch(/several tables together/);

      const stored = (await db.query(`SELECT journal_number, payment_mode, participants_json->0->>'journal_number' AS pj FROM public.payments WHERE id = $1`, [ids.g1Row1])).rows[0];
      expect(stored).toEqual({ journal_number: "J-GRP", payment_mode: "pay_all", pj: "J-GRP" });
    });

    it("still works for a payment taken for one table", async () => {
      const result = await paymentActions.updatePayment(ids.old1, { split_strategy: "equal" });
      expect(result.success).toBe(true);
    });
  });

  describe("a single-table attempt on an order that was paid in a combined payment", () => {
    it("never matches the grouped row as its own earlier payment, and records no second payment", async () => {
      const before = (await db.query(`SELECT count(*)::int AS n FROM public.payments WHERE order_id = $1`, [ids.g1Order1])).rows[0].n;

      // The very payment the group recorded for this order, sent again as a single-table payment.
      const result = await paymentService.recordOrderPayment({
        audit: { actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null },
        businessId: BIZ_A,
        actorUserId: USER_A,
        requestId: "req-grouped-retry-0001",
        quoteFingerprint: "reviewed-quote",
        orderId: ids.g1Order1,
        paymentMode: "pay_all",
        splitStrategy: "none",
        participants: [{ participant_id: "x", person_index: 1, bank_name: "DK Bank", journal_number: "J-GRP", phone_number: "17222222", amount: 230 }],
        header: { phone_number: "17222222", journal_number: "J-GRP", bank_name: "DK Bank" },
      });

      expect(result).toMatchObject({ ok: false, code: "not_pending" });
      expect(result.ok === false && result.error).toMatch(/together with other tables/);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.payments WHERE order_id = $1`, [ids.g1Order1])).rows[0].n).toBe(before);
    });
  });
});
