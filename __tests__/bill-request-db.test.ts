// Asking for the bill (plan 7.4, 8.1; migration 030) against a REAL Postgres: the customer asks and takes it back, the
// owner is told through the outbox, and ordering more clears it. Same harness as session-rounds-db.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Later rounds of an open table against a REAL Postgres (migrations 013 to 018): the shared list, the
// submissions, the order lines, the large-order request, the undo and the locks are all SQL-backed, so a
// fake would prove nothing. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const CAT = "66666666-0000-0000-0000-000000000001";
const CAT_B = "66666666-0000-0000-0000-000000000002";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";
const OTHER = "44444444-1111-0000-0000-000000000009";
const OTHER_R = "55555555-1111-0000-0000-000000000009";

suite("asking for the bill (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let rounds: typeof import("@/lib/sessions/rounds");
  let billService: typeof import("@/lib/sessions/bill");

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
    sessions = await import("@/lib/sessions/service");
    basket = await import("@/lib/sessions/basket");
    first = await import("@/lib/sessions/first-order");
    rounds = await import("@/lib/sessions/rounds");
    billService = await import("@/lib/sessions/bill");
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
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ_A]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $3, 'Food'), ($2, $4, 'Other')`, [CAT, CAT_B, BIZ_A, BIZ_B]);
    await db.query(
      `INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $4, 'Pork Momo'), ($2, $4, 'Suja'), ($3, $5, 'Foreign Dish')`,
      [MOMO, TEA, OTHER, CAT, CAT_B],
    );
    await db.query(
      `INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $4, 'Regular', 100), ($2, $5, 'Cup', 40), ($3, $6, 'Regular', 70)`,
      [MOMO_R, TEA_R, OTHER_R, MOMO, TEA, OTHER],
    );
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const owner = { businessId: BIZ_A, userId: USER_A };
  let keySeq = 0;
  const key = () => `round-key-${String(++keySeq).padStart(6, "0")}`;

  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1, note?: string) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity, note });
    if (!r.ok) throw new Error(r.reason);
    return r.rowId;
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));

  // An open table: the captain's first order accepted by the owner. Everything that counts "sends per device"
  // is then aged a minute, so the spacing limit does not get in the way of a test that is not about it.
  async function openTable() {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
    if (!started.ok) throw new Error(started.reason);
    await add(started.token, MOMO, MOMO_R, 2);
    const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
    if (!sent.ok) throw new Error(sent.reason);
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId);
    const accepted = await first.decideFirstOrder({ requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card?.total ?? 0 });
    if (!accepted.ok) throw new Error(accepted.reason);
    await age();
    return { captain: started, orderId: accepted.orderId! };
  }
  const age = (seconds = 60) =>
    db.query(`UPDATE public.order_submissions SET created_at = created_at - make_interval(secs => $1)`, [seconds]);

  async function guest(captainToken: string, nickname = "Dorji") {
    const joined = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname });
    if (!joined.ok) throw new Error(joined.reason);
    const decided = await sessions.decideJoinRequest({ requestId: joined.requestId, decision: "allow", by: { kind: "captain", cookieToken: captainToken } });
    if (!decided.ok) throw new Error(decided.reason);
    return joined;
  }
  const sendRound = (token: string | undefined, rows: Array<{ id: string; version: number }>, clientRequestId = key()) =>
    rounds.sendRound({ cookieToken: token, rows, clientRequestId });
  const sendAll = async (token: string, clientRequestId = key()) => sendRound(token, await rowsOf(token), clientRequestId);

  const settings = (set: string, values: unknown[] = []) =>
    db.query(`UPDATE public.business_settings SET ${set} WHERE business_id = $${values.length + 1}`, [...values, BIZ_A]);

  // Plan 8.1: the table asks the owner for the bill; the rules about it live in migration 030.
  const bill = (token: string | undefined, withdraw = false) => billService.setBillRequest({ cookieToken: token, request: !withdraw });
  const sessionRow = async () =>
    (await db.query(`SELECT bill_requested_at, status, last_activity_at FROM public.table_sessions WHERE status <> 'closed'`)).rows[0];
  const billAnnouncements = async () =>
    (await db.query(`SELECT business_id, station, payload, dedupe_key, status FROM public.notification_outbox WHERE kind = 'bill' ORDER BY id`)).rows;

  describe("asking", () => {
    it("is recorded on the session, and the owner is announced once, with ids only and no station", async () => {
      const { captain } = await openTable();
      expect(await bill(captain.token)).toEqual({ ok: true, requested: true });
      expect((await sessionRow()).bill_requested_at).not.toBeNull();
      const rows = await billAnnouncements();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ business_id: BIZ_A, station: null, status: "pending" });
      expect(Object.keys(rows[0].payload).sort()).toEqual(["session_id", "table_id"]);
      expect(rows[0].dedupe_key).toMatch(/^bill:[0-9a-f-]+:\d+$/);
    });

    it("by a guest as well as the captain, and asking twice is one request announced once", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      expect(await bill(guestJoin.token)).toEqual({ ok: true, requested: true });
      const first = (await sessionRow()).bill_requested_at;
      expect(await bill(captain.token)).toEqual({ ok: true, requested: true });
      expect((await sessionRow()).bill_requested_at).toEqual(first);
      expect(await billAnnouncements()).toHaveLength(1);
    });

    it("counts as activity, so the table is not locked for being idle while it waits for its bill", async () => {
      const { captain } = await openTable();
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '100 minutes'`);
      await bill(captain.token);
      expect(Date.now() - new Date((await sessionRow()).last_activity_at).getTime()).toBeLessThan(60_000);
    });

    it("is allowed while ordering is paused: a table must always be able to pay", async () => {
      const { captain } = await openTable();
      await settings("ordering_paused = true");
      expect(await bill(captain.token)).toEqual({ ok: true, requested: true });
    });

    it("needs a member of an open table with something to pay for", async () => {
      expect(await bill(undefined)).toEqual({ ok: false, reason: "not_a_member" });
      expect(await bill("not-a-real-token")).toEqual({ ok: false, reason: "not_a_member" });
      const draft = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!draft.ok) throw new Error(draft.reason);
      expect(await bill(draft.token)).toEqual({ ok: false, reason: "not_open" });
      expect(await billAnnouncements()).toHaveLength(0);
    });

    it("refuses a table whose every line was cancelled", async () => {
      const { captain } = await openTable();
      await db.query(`UPDATE public.order_items SET status = 'cancelled', cancelled_at = now()`);
      expect(await bill(captain.token)).toEqual({ ok: false, reason: "nothing_to_bill" });
      expect(await billAnnouncements()).toHaveLength(0);
    });

    it("cannot be repeated over and over to ring the owner: asking again within a minute of taking it back is refused", async () => {
      const { captain } = await openTable();
      await bill(captain.token);
      expect(await bill(captain.token, true)).toEqual({ ok: true, requested: false });
      expect(await bill(captain.token)).toEqual({ ok: false, reason: "too_fast" });
      expect(await billAnnouncements()).toHaveLength(1);
      await db.query(`UPDATE public.table_session_events SET created_at = now() - interval '2 minutes' WHERE kind = 'bill_requested'`);
      expect(await bill(captain.token)).toEqual({ ok: true, requested: true });
      expect(await billAnnouncements()).toHaveLength(2); // a new request is a new announcement
    });
  });

  describe("taking it back", () => {
    it("clears the request, and taking back nothing is harmless", async () => {
      const { captain } = await openTable();
      await bill(captain.token);
      expect(await bill(captain.token, true)).toEqual({ ok: true, requested: false });
      expect((await sessionRow()).bill_requested_at).toBeNull();
      expect(await bill(captain.token, true)).toEqual({ ok: true, requested: false });
    });
  });

  describe("ordering more", () => {
    it("cancels the request, whoever orders and however the line gets there", async () => {
      const { captain } = await openTable();
      await bill(captain.token);
      await add(captain.token, TEA, TEA_R, 1);
      expect((await sendAll(captain.token)).ok).toBe(true);
      expect((await sessionRow()).bill_requested_at).toBeNull();
    });

    it("also when the owner or a waiter adds to the table's order", async () => {
      const { captain } = await openTable();
      await bill(captain.token);
      // a line that becomes pending on the table's order by any path (here straight into the table, as a waiter's edit does)
      await db.query(
        `INSERT INTO public.order_items (business_id, order_id, submission_id, menu_item_id, size_id, item_name, size_name, unit_price, quantity, status, station)
         SELECT business_id, order_id, submission_id, menu_item_id, size_id, 'Pork Momo', 'Regular', 100, 1, 'pending', station
           FROM public.order_items LIMIT 1`,
      );
      expect((await sessionRow()).bill_requested_at).toBeNull();
    });

    it("leaves another table's request alone", async () => {
      const { captain } = await openTable();
      await bill(captain.token);
      await db.query(
        `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, bill_requested_at)
         VALUES ($1, $2, 'open', 'staff_accept', now())`,
        [BIZ_A, T2],
      );
      await add(captain.token, TEA, TEA_R, 1);
      await sendAll(captain.token);
      const rows = (await db.query(`SELECT table_id, bill_requested_at FROM public.table_sessions WHERE status = 'open'`)).rows;
      expect(rows.find((r) => r.table_id === T1)?.bill_requested_at).toBeNull();
      expect(rows.find((r) => r.table_id === T2)?.bill_requested_at).not.toBeNull();
    });
  });

  describe("what the screens read", () => {
    it("shows the guest its own request, and the owner the table with the time it asked", async () => {
      const { captain } = await openTable();
      expect((await sessions.readMemberView(captain.token)) as { billRequested?: boolean }).toMatchObject({ state: "member", billRequested: false });
      await bill(captain.token);
      expect(await sessions.readMemberView(captain.token)).toMatchObject({ state: "member", billRequested: true });
      const [staff] = await sessions.readStaffSessions(BIZ_A);
      expect(staff.bill_requested_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      await bill(captain.token, true);
      expect((await sessions.readStaffSessions(BIZ_A))[0].bill_requested_at).toBeNull();
    });
  });

  describe("the owner's Tables screen", () => {
    it("lists the tables that asked, by table, with the time they asked, and drops one that took it back", async () => {
      const { captain } = await openTable();
      expect(await sessions.readBillRequests(BIZ_A)).toEqual({});
      await bill(captain.token);
      const asked = await sessions.readBillRequests(BIZ_A);
      expect(Object.keys(asked)).toEqual([T1]);
      expect(asked[T1]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      await bill(captain.token, true);
      expect(await sessions.readBillRequests(BIZ_A)).toEqual({});
    });

    it("drops a table when it orders more, and when its session has run out of time", async () => {
      const { captain } = await openTable();
      await bill(captain.token);
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '10 hours' WHERE status = 'open'`);
      expect(await sessions.readBillRequests(BIZ_A)).toEqual({});
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() WHERE status = 'open'`);
      expect(Object.keys(await sessions.readBillRequests(BIZ_A))).toEqual([T1]);
      await add(captain.token, TEA, TEA_R, 1);
      await sendAll(captain.token);
      expect(await sessions.readBillRequests(BIZ_A)).toEqual({});
    });

    it("never shows another restaurant's tables", async () => {
      const { captain } = await openTable();
      await bill(captain.token);
      expect(await sessions.readBillRequests(BIZ_B)).toEqual({});
    });
  });

  describe("how it ships", () => {
    it("can be applied again without harm", async () => {
      const { captain } = await openTable();
      await bill(captain.token);
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "030_bill_request.sql"), "utf8"));
      expect((await sessionRow()).bill_requested_at).not.toBeNull();
      expect(await billAnnouncements()).toHaveLength(1);
    });
  });
});
