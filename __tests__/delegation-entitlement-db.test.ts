import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Phase 1b: the grant is checked again where the money or the table is changed. The guard has already let a waiter through
// (the mock below says so whatever the database holds, as a request that passed the guard a moment ago); the actions must
// still refuse, with nothing changed, once the grant is gone, switched off, or taken away in a transaction that is still
// open. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ = "22222222-0000-0000-0000-00000000000a";
const OWNER = "11111111-0000-0000-0000-00000000000a";
const WAITER = "11111111-0000-0000-0000-00000000000c";
const T1 = "33333333-1111-0000-0000-000000000001";
const ID = "44444444-4444-4444-8444-444444444444";
const ID2 = "55555555-5555-4555-8555-555555555555";
const ORDER = "77777777-0000-0000-0000-000000000001";
const PAYMENT = "88888888-0000-0000-0000-000000000001";

const caller = vi.hoisted(() => ({ role: "waiter", userId: "11111111-0000-0000-0000-00000000000c" }));

vi.mock("@/lib/auth/roles", async (original) => {
  const real = await original<typeof import("@/lib/auth/roles")>();
  return {
    ...real,
    // Past the guard already: whoever the test names is let through, for the permission asked.
    requirePermission: async () => ({ ok: true as const, userId: caller.userId, businessId: "22222222-0000-0000-0000-00000000000a", role: caller.role }),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: () => unknown) => fn }));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn(), subscribe: vi.fn(), broadcast: vi.fn() }));

const DENIED = "You do not have permission to do this";

suite("the grant is re-checked inside the transaction (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/actions/session/actions");
  let payments: typeof import("@/lib/actions/payment/actions");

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
    sessions = await import("@/lib/actions/session/actions");
    payments = await import("@/lib/actions/payment/actions");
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
    caller.role = "waiter";
    caller.userId = WAITER;
    process.env.DELEGATED_PERMISSIONS_ENABLED = "true";
    await db.query(
      `TRUNCATE public.payments, public.orders, public.restaurant_tables, public.business_role_permissions, public.business_information, public.user_profiles, public.users CASCADE`,
    );
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'owner@example.test', 'x'), ($2, 'waiter@example.test', 'x')`, [OWNER, WAITER]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, 'owner', '17000000', 'restaurant-owner', 'approved', false)`,
      [OWNER],
    );
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ, OWNER]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id) VALUES ($1, 'waiter', '17000000', 'waiter', 'approved', false, $2)`,
      [WAITER, BIZ],
    );
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T1')`, [T1, BIZ]);
    await db.query(`INSERT INTO public.orders (id, business_id, table_id, items, total, payment_status) VALUES ($1, $2, $3, '[]'::jsonb, 100, 'completed')`, [ORDER, BIZ, T1]);
    await db.query(
      `INSERT INTO public.payments (id, order_id, business_id, total_amount, bank_name, phone_number, journal_number, participants_json)
       VALUES ($1, $2, $3, 100, 'mBOB', '17111111', 'J-1', $4::jsonb)`,
      [PAYMENT, ORDER, BIZ, JSON.stringify([{ participant_id: "p1", person_index: 1, bank_name: "mBOB", phone_number: "17111111", journal_number: "J-1", amount: 100 }])],
    );
  });

  const grant = (permission: string) =>
    db.query(`INSERT INTO public.business_role_permissions (business_id, role, permission) VALUES ($1, 'waiter', $2)`, [BIZ, permission]);

  // Every action a grant can let through, with arguments that name nothing real: when the check passes, the action says
  // "not found" or the like; when the grant is gone it must say the permission is missing, before anything is looked at.
  const money = [
    ["recordPayment", () => payments.recordPayment({ order_id: ID, request_id: ID, quote_fingerprint: "fingerprint", payment_mode: "pay_all", split_strategy: "none", participants: [{ participant_id: "p1", person_index: 1, bank_name: "Cash", amount: 10 }] } as never)],
  ] as const;
  const answering = [
    ["answerFirstOrder", () => sessions.answerFirstOrder({ requestId: ID, decision: "decline" })],
    ["answerLargeOrder", () => sessions.answerLargeOrder({ requestId: ID, decision: "decline" })],
    ["answerResume", () => sessions.answerResume({ requestId: ID, decision: "decline" })],
    ["answerJoin", () => sessions.answerJoin({ requestId: ID, decision: "decline" })],
  ] as const;
  // Cancelling, closing, clearing and writing off are for the owner and an admin only: not delegable, so a waiter is
  // refused even when a row for them is stored by hand.
  const writeOff = [
    ["removeGuest", () => sessions.removeGuest({ sessionId: ID, guestNumber: 1 })],
    ["closeTable", () => sessions.closeTable({ tableId: T1 })],
    ["unblockPhones", () => sessions.unblockPhones({ tableId: T1 })],
    ["cancelOrder", () => sessions.cancelOrder({ sessionId: ID, expectedOrderId: null })],
    ["nobodyAtThisTable", () => sessions.nobodyAtThisTable({ tableId: T1 })],
    ["seatNextGroup", () => sessions.seatNextGroup({ sessionId: ID, expectedOrderId: null })],
    ["writeOffUnpaidTab", () => sessions.writeOffUnpaidTab({ orderId: ID, note: "walked out", expectedTotal: 10 })],
    // Correcting a payment already taken: taking payment does not include it
    ["updatePayment", () => payments.updatePayment(ID, { payment_mode: "pay_all" })],
    ["updatePaymentParticipant", () => payments.updatePaymentParticipant(ID, "p1", { bank_name: "Cash" })],
    // Combined billing: taking one payment for several tables, and correcting its payer, both re-check inside their transaction
    ["recordCombined", () => payments.recordCombined({ order_ids: [ID, ID2], request_id: "req-combined-1", quote_fingerprint: "fingerprint", participants: [{ participant_id: "p1", person_index: 1, bank_name: "Cash", amount: 10 }] } as never)],
    ["updateCombinedPayer", () => payments.updateCombinedPayer(ID, { bank_name: "Cash" })],
  ] as const;
  const cases = [
    ...money.map(([name, call]) => [name, "payment:record", call] as const),
    ...answering.map(([name, call]) => [name, "session:answer", call] as const),
  ];
  const errorOf = (r: unknown) => (r as { error?: string }).error;

  describe.each(cases)("%s (%s)", (_name, permission, call) => {
    it("is refused for a waiter whose grant is gone, whatever the guard said", async () => {
      expect(errorOf(await call())).toBe(DENIED);
    });

    it("is refused when delegation has been switched off since", async () => {
      await grant(permission);
      process.env.DELEGATED_PERMISSIONS_ENABLED = "false";
      expect(errorOf(await call())).toBe(DENIED);
    });

    it("is refused for a grant of another permission, or another restaurant's", async () => {
      await grant(permission === "payment:record" ? "session:answer" : "payment:record");
      expect(errorOf(await call())).toBe(DENIED);
      await db.query(`TRUNCATE public.business_role_permissions`);
      await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ('22222222-0000-0000-0000-00000000000b', $1, 'cafe', 'Paro', 0, 0)`, [WAITER]);
      await db.query(`INSERT INTO public.business_role_permissions (business_id, role, permission) VALUES ('22222222-0000-0000-0000-00000000000b', 'waiter', $1)`, [permission]);
      expect(errorOf(await call())).toBe(DENIED);
    });

    it("gets past the check with the grant, and fails only for the made-up thing it names", async () => {
      await grant(permission);
      const error = errorOf(await call());
      expect(error).not.toBe(DENIED);
    });

    it("never needs the grant for the owner", async () => {
      caller.role = "restaurant-owner";
      caller.userId = OWNER;
      expect(errorOf(await call())).not.toBe(DENIED);
    });

    it("waits for a revoke that is still open, then refuses", async () => {
      await grant(permission);
      await db.query("BEGIN");
      await db.query(`DELETE FROM public.business_role_permissions WHERE business_id = $1 AND role = 'waiter'`, [BIZ]);
      let settled = false;
      const running = Promise.resolve(call()).then((r) => {
        settled = true;
        return r;
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(settled, "the action must wait on the revoke's lock, not read around it").toBe(false);
      await db.query("COMMIT");
      expect(errorOf(await running)).toBe(DENIED);
    });
  });

  describe.each(writeOff)("%s (owner and admin only, never granted)", (_name, call) => {
    it("is refused for a waiter even with a stored grant for it", async () => {
      await db.query(`INSERT INTO public.business_role_permissions (business_id, role, permission) VALUES ($1, 'waiter', 'session:write-off'), ($1, 'waiter', 'payment:correct'), ($1, 'waiter', 'payment:combine'), ($1, 'waiter', 'payment:discount')`, [BIZ]);
      await grant("session:answer");
      expect(errorOf(await call())).toBe(DENIED);
    });

    it("never needs a grant for the owner", async () => {
      caller.role = "restaurant-owner";
      caller.userId = OWNER;
      expect(errorOf(await call())).not.toBe(DENIED);
    });
  });

  describe("a payment correction that is allowed", () => {
    it("changes the participant for the owner, and only that participant", async () => {
      const asOwner = () => { caller.role = "restaurant-owner"; caller.userId = OWNER; };
      asOwner();
      const done = await payments.updatePaymentParticipant(PAYMENT, "p1", { journal_number: "J-2" });
      expect(done).toMatchObject({ success: true, participant: { journal_number: "J-2" } });
      const row = (await db.query(`SELECT journal_number, participants_json FROM public.payments WHERE id = $1`, [PAYMENT])).rows[0];
      expect(row.journal_number).toBe("J-2");
      expect(row.participants_json).toMatchObject([{ participant_id: "p1", journal_number: "J-2", bank_name: "mBOB" }]);
    });

    it("keeps refusing what was refused before: a missing participant, a non-cash payment without a journal number", async () => {
      caller.role = "restaurant-owner";
      caller.userId = OWNER;
      expect(await payments.updatePaymentParticipant(PAYMENT, "nope", { bank_name: "Cash" })).toEqual({ success: false, error: "Payment participant not found" });
      expect(await payments.updatePaymentParticipant(PAYMENT, "p1", { journal_number: "" })).toEqual({ success: false, error: "Journal number is required for non-cash payment methods" });
      expect((await db.query(`SELECT journal_number FROM public.payments WHERE id = $1`, [PAYMENT])).rows[0].journal_number).toBe("J-1");
    });

    it("updates the payment's mode, and reports another restaurant's payment as not found", async () => {
      caller.role = "restaurant-owner";
      caller.userId = OWNER;
      expect(await payments.updatePayment(PAYMENT, { payment_mode: "split_bill" })).toMatchObject({ success: true, payment: { payment_mode: "split_bill", split_strategy: "none" } });
      expect(await payments.updatePayment(ID, { payment_mode: "split_bill" })).toEqual({ success: false, error: "Payment not found" });
    });

    it("leaves the payment untouched for a waiter, even one who may take payment", async () => {
      await grant("payment:record");
      expect(errorOf(await payments.updatePaymentParticipant(PAYMENT, "p1", { journal_number: "J-9" }))).toBe(DENIED);
      expect((await db.query(`SELECT journal_number FROM public.payments WHERE id = $1`, [PAYMENT])).rows[0].journal_number).toBe("J-1");
    });
  });
});
