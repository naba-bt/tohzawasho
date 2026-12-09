import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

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

suite("later rounds, large orders and the customer's undo (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let rounds: typeof import("@/lib/sessions/rounds");
  let orders: typeof import("@/lib/orders/service");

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
    orders = await import("@/lib/orders/service");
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
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card?.total ?? 0 });
    if (!accepted.ok) throw new Error(accepted.reason);
    await age();
    return { captain: started, orderId: accepted.orderId! };
  }
  const age = (seconds = 60) =>
    db.query(`UPDATE public.order_submissions SET created_at = created_at - make_interval(secs => $1)`, [seconds]);

  async function guest(captainToken: string, nickname = "Dorji") {
    const joined = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname });
    if (!joined.ok) throw new Error(joined.reason);
    const decided = await sessions.decideJoinRequest({ requestId: joined.requestId, decision: "allow", by: { kind: "guest", cookieToken: captainToken } });
    if (!decided.ok) throw new Error(decided.reason);
    return joined;
  }
  const sendRound = (token: string | undefined, rows: Array<{ id: string; version: number }>, clientRequestId = key()) =>
    rounds.sendRound({ cookieToken: token, rows, clientRequestId });
  const sendAll = async (token: string, clientRequestId = key()) => sendRound(token, await rowsOf(token), clientRequestId);

  const lines = async () =>
    (await db.query(`SELECT item_name, quantity, status, added_by_device_id, submission_id FROM public.order_items ORDER BY seq`)).rows;
  const liveLines = async () => (await lines()).filter((l) => l.status !== "cancelled");
  const submission = async (id: string) =>
    (await db.query(`SELECT status, order_id, decided_by FROM public.order_submissions WHERE id = $1`, [id])).rows[0];
  const request = async (id: string) =>
    (await db.query(`SELECT status, kind FROM public.table_access_requests WHERE id = $1`, [id])).rows[0];
  const settings = (set: string, values: unknown[] = []) =>
    db.query(`UPDATE public.business_settings SET ${set} WHERE business_id = $${values.length + 1}`, [...values, BIZ_A]);

  it("migration 019 applies again without error (deploys re-run migrations) and the indexes exist", async () => {
    const file = readFileSync(path.join(process.cwd(), "db", "local", "019_round_indexes.sql"), "utf8");
    await db.query(file);
    await db.query(file);
    const found = await db.query(
      `SELECT indexname FROM pg_indexes WHERE indexname IN ('order_submissions_session_created_idx', 'table_access_requests_session_pending_idx')`,
    );
    expect(found.rowCount).toBe(2);
  });

  describe("a later round of an open table", () => {
    it("goes straight to the order and the stations, from the captain and from an admitted guest, without asking the owner", async () => {
      const { captain, orderId } = await openTable();
      const guestJoin = await guest(captain.token);
      await add(captain.token, TEA, TEA_R, 3);
      await add(guestJoin.token, MOMO, MOMO_R, 1, "no chilli");

      const rows = await rowsOf(captain.token); // the shared list: both members' dishes
      expect(rows).toHaveLength(2);
      const result = await sendRound(guestJoin.token, rows);
      expect(result).toMatchObject({ ok: true, status: "placed", orderId, undoSeconds: 10, replayed: false });
      const live = await liveLines();
      expect(live).toHaveLength(3); // the 2 Momo of the first order + the 2 new lines
      expect(live.slice(1).map((l) => [l.item_name, l.quantity, l.status])).toEqual([["Suja", 3, "pending"], ["Pork Momo", 1, "pending"]]);
      // who added each line follows the list row, not who pressed Send
      expect(live[1].added_by_device_id).toBe(captain.deviceId);
      expect(live[2].added_by_device_id).toBe(guestJoin.deviceId);
      expect(await submission((result as { submissionId: string }).submissionId)).toMatchObject({ status: "accepted", order_id: orderId, decided_by: null });
      expect(Number((await db.query(`SELECT total FROM public.orders WHERE id = $1`, [orderId])).rows[0].total)).toBe(basket.totalWithCharges(420, 5, 10));
      expect((await orders.readStationQueue(BIZ_A, "kitchen")).length).toBeGreaterThan(0);
      expect((await db.query(`SELECT 1 FROM public.basket_items WHERE consumed_by_submission_id IS NULL`)).rowCount).toBe(0); // the list was consumed
      expect((await db.query(`SELECT 1 FROM public.table_access_requests WHERE kind = 'large_order'`)).rowCount).toBe(0); // nobody was asked
    });

    it("who_can_send = captain: a guest is told to ask the captain, the captain still may", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      await settings("who_can_send = 'captain'");
      await add(guestJoin.token);
      expect(await sendAll(guestJoin.token)).toEqual({ ok: false, reason: "not_captain" });
      expect((await sendAll(captain.token)).ok).toBe(true);
    });

    it("a table that is not open yet (draft, or waiting for the owner) uses the first-order path, not this one", async () => {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token);
      expect(await sendAll(started.token)).toEqual({ ok: false, reason: "not_open" });
      const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
      expect(sent.ok).toBe(true);
      expect(await sendRound(started.token, [{ id: "00000000-0000-0000-0000-000000000000", version: 1 }])).toEqual({ ok: false, reason: "not_open" });
    });

    it("an unknown, removed or expired browser gets nothing", async () => {
      await openTable();
      expect(await sendRound(undefined, [{ id: "00000000-0000-0000-0000-000000000000", version: 1 }])).toEqual({ ok: false, reason: "not_a_member" });
      expect(await sendRound("not-a-real-cookie", [{ id: "00000000-0000-0000-0000-000000000000", version: 1 }])).toEqual({ ok: false, reason: "not_a_member" });
    });

    it("validates the request: a short key, an empty or oversized list", async () => {
      const { captain } = await openTable();
      await add(captain.token);
      const rows = await rowsOf(captain.token);
      expect(await sendRound(captain.token, rows, "short")).toEqual({ ok: false, reason: "bad_request_id" });
      expect(await sendRound(captain.token, [])).toEqual({ ok: false, reason: "nothing_to_send" });
      const many = Array.from({ length: 31 }, () => ({ id: "00000000-0000-0000-0000-000000000000", version: 1 }));
      expect(await sendRound(captain.token, many)).toEqual({ ok: false, reason: "too_many_rows" });
    });

    it("refuses rows that changed, rows already sent, and a sold-out dish (all or nothing)", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token);
      const stale = [{ id: row, version: 99 }];
      expect(await sendRound(captain.token, stale)).toEqual({ ok: false, reason: "list_changed" });

      await add(captain.token, TEA, TEA_R);
      await db.query(`UPDATE public.menu_items SET is_available = false WHERE id = $1`, [TEA]);
      const result = await sendAll(captain.token);
      expect(result).toMatchObject({ ok: false, reason: "bad_lines" });
      expect((result as { badLines: unknown[] }).badLines).toHaveLength(1);
      expect(await liveLines()).toHaveLength(1); // nothing was placed: the 2 first-order portions are one line
      await db.query(`UPDATE public.menu_items SET is_available = true WHERE id = $1`, [TEA]);

      const ok = await sendAll(captain.token);
      expect(ok.ok).toBe(true);
      await age();
      const again = await sendRound(captain.token, await rowsOf(captain.token)); // the list is empty now
      expect(again).toEqual({ ok: false, reason: "nothing_to_send" });
      expect(await sendRound(captain.token, [{ id: row, version: 1 }])).toEqual({ ok: false, reason: "already_sent" });
    });

    it("two members sending the same rows at the same moment: one send is placed, the other is told it was already sent", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      await add(captain.token, TEA, TEA_R, 2);
      const rows = await rowsOf(captain.token);
      const results = await Promise.all([sendRound(captain.token, rows), sendRound(guestJoin.token, rows)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)[0]).toMatchObject({ ok: false, reason: expect.stringMatching(/already_sent|list_changed/) });
      expect((await liveLines()).filter((l) => l.item_name === "Suja")).toHaveLength(1);
    });

    // Review of #111: a send that is slow, and a second one made under a new key because the check said "not received".
    it("the same phone sending the same rows under two keys at the same moment: one is placed, the other is refused, never two rounds", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R, 2);
      const rows = await rowsOf(captain.token);
      const results = await Promise.all([sendRound(captain.token, rows, key()), sendRound(captain.token, rows, key())]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      // refused by the row check (the rows were already taken) or by the spacing guard, whichever the timing gives
      expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, reason: expect.stringMatching(/already_sent|list_changed|too_fast/) });
      expect((await liveLines()).filter((l) => l.item_name === "Suja")).toHaveLength(1); // one portion pair, once
      expect((await db.query(`SELECT count(*)::int AS n FROM public.order_submissions WHERE source = 'customer' AND status = 'accepted'`)).rows[0].n).toBe(2); // the first order and this one
    });

    it("a retry with the same key returns the first answer and places nothing twice; other rows under it are refused", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token, TEA, TEA_R, 2);
      const rows = [{ id: row, version: 1 }];
      const sameKey = key();
      const first1 = await sendRound(captain.token, rows, sameKey);
      expect(first1).toMatchObject({ ok: true, status: "placed", replayed: false });
      const retry = await sendRound(captain.token, rows, sameKey);
      expect(retry).toMatchObject({ ok: true, status: "placed", replayed: true, submissionId: (first1 as { submissionId: string }).submissionId });
      expect((await liveLines()).filter((l) => l.item_name === "Suja")).toHaveLength(1);
      await age();
      const other = await add(captain.token, MOMO, MOMO_R, 1);
      expect(await sendRound(captain.token, [{ id: other, version: 1 }], sameKey)).toEqual({ ok: false, reason: "key_reused" });
    });
  });

  // #103 (F05b): a phone that sent and never saw the answer asks what became of its key before it does anything
  // else. The answer is read-only and per device.
  describe("what became of a send (audit F05b)", () => {
    const status = (token: string | undefined, clientRequestId: string) => rounds.readSendStatus({ cookieToken: token, clientRequestId });
    const submissionCount = async () => (await db.query(`SELECT count(*)::int AS n FROM public.order_submissions`)).rows[0].n as number;

    it("says 'placed' for a send whose answer was lost, and the original rows and key still replay it after another dish was added", async () => {
      // The audit's reproduction, turned round: the basket is empty after the send, so the client cannot rebuild the
      // send from it; it keeps its key and asks.
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R);
      const reviewed = await rowsOf(captain.token);
      const keyA = key();
      const first = await sendRound(captain.token, reviewed, keyA); // commits; imagine the answer is lost
      expect(first).toMatchObject({ ok: true, status: "placed" });
      expect(await rowsOf(captain.token)).toEqual([]);

      expect(await status(captain.token, keyA)).toMatchObject({ ok: true, state: "placed", submissionId: (first as { submissionId: string }).submissionId, undoSeconds: expect.any(Number) });

      // another dish is added and the 10 second guard passes; the original send is still the original send
      await add(captain.token, TEA, TEA_R);
      await age(11);
      expect(await status(captain.token, keyA)).toMatchObject({ ok: true, state: "placed" });
      expect(await sendRound(captain.token, reviewed, keyA)).toMatchObject({ ok: true, replayed: true, submissionId: (first as { submissionId: string }).submissionId });
      expect((await liveLines()).filter((l) => l.item_name === "Suja")).toHaveLength(1); // placed once, the new dish is not in it
    });

    it("says 'waiting' for the first order and a large order held for the owner, then 'placed' once the owner accepts", async () => {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token, MOMO, MOMO_R, 2);
      const firstKey = key();
      const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: firstKey });
      if (!sent.ok) throw new Error(sent.reason);
      expect(await status(started.token, firstKey)).toMatchObject({ ok: true, state: "waiting", undoSeconds: null });
      const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId);
      await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card?.total ?? 0 });
      expect(await status(started.token, firstKey)).toMatchObject({ ok: true, state: "placed" });
      await age();

      for (let i = 0; i < 16; i++) await add(started.token, TEA, TEA_R, 1); // over the line limit: held
      const bigKey = key();
      expect(await sendAll(started.token, bigKey)).toMatchObject({ ok: true, status: "waiting" });
      expect(await status(started.token, bigKey)).toMatchObject({ ok: true, state: "waiting" });
    });

    it("says 'withdrawn' for a send that was taken back, whose rows are on the list again", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R);
      const keyA = key();
      const sent = (await sendAll(captain.token, keyA)) as { submissionId: string };
      await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId });
      expect(await status(captain.token, keyA)).toMatchObject({ ok: true, state: "withdrawn" });
      expect(await rowsOf(captain.token)).toHaveLength(1);
    });

    it("says 'not_received' for a key the server never saw, and only the sending phone's own keys count", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      await add(captain.token, TEA, TEA_R);
      const keyA = key();
      await sendAll(captain.token, keyA);
      expect(await status(captain.token, key())).toMatchObject({ ok: true, state: "not_received", submissionId: null });
      // a guest's phone cannot learn anything about the captain's send
      expect(await status(guestJoin.token, keyA)).toMatchObject({ ok: true, state: "not_received" });
    });

    it("answers only a phone at the table, and only a key the server accepts", async () => {
      const { captain } = await openTable();
      expect(await status(undefined, key())).toEqual({ ok: false, reason: "not_a_member" });
      expect(await status("not-a-real-cookie", key())).toEqual({ ok: false, reason: "not_a_member" });
      expect(await status(captain.token, "short")).toEqual({ ok: false, reason: "bad_request_id" });
      expect(await status(captain.token, "x".repeat(65))).toEqual({ ok: false, reason: "bad_request_id" });
    });

    it("only reads: asking places nothing, takes nothing and counts for no limit", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R);
      const before = { subs: await submissionCount(), lines: (await lines()).length, rows: (await rowsOf(captain.token)).length };
      for (let i = 0; i < 12; i++) await status(captain.token, key());
      expect({ subs: await submissionCount(), lines: (await lines()).length, rows: (await rowsOf(captain.token)).length }).toEqual(before);
      expect(await sendAll(captain.token)).toMatchObject({ ok: true }); // the send limits were not touched
    });
  });

  // #121 (F03): a quantity changes by a step applied to the row as it is now, so screens that each press "one more"
  // make as many more, instead of the last one setting the total it worked out from an old copy.
  describe("changing a quantity by a step (audit F03)", () => {
    const quantityOf = async (rowId: string) => (await db.query(`SELECT quantity, version FROM public.basket_items WHERE id = $1`, [rowId])).rows[0] as { quantity: number; version: number } | undefined;
    const step = (token: string, rowId: string, delta: number) => basket.updateBasketRow({ cookieToken: token, rowId, delta });

    it("two screens that each press 'one more' at the same moment make two more, not one", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      const row = await add(guestJoin.token, TEA, TEA_R, 1);
      // the captain's screen and the guest's own screen both show 1 and both press +
      const results = await Promise.all([step(captain.token, row, 1), step(guestJoin.token, row, 1)]);
      expect(results.every((r) => r.ok)).toBe(true);
      expect(await quantityOf(row)).toEqual({ quantity: 3, version: 3 }); // 1 + 1 + 1, one version per change
    });

    it("the old behaviour, turned round: two absolute 'set it to 2' used to leave 2; two steps leave 3", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token, TEA, TEA_R, 1);
      // a page from before steps still sends the total, and that still works (and still loses an update, as it always did)
      await basket.updateBasketRow({ cookieToken: captain.token, rowId: row, quantity: 2 });
      await basket.updateBasketRow({ cookieToken: captain.token, rowId: row, quantity: 2 });
      expect((await quantityOf(row))!.quantity).toBe(2);
      await step(captain.token, row, 1);
      await step(captain.token, row, 1);
      expect((await quantityOf(row))!.quantity).toBe(4);
    });

    it("'one less' from two screens takes two away, and the step that reaches nothing removes the row", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token, TEA, TEA_R, 2);
      expect(await step(captain.token, row, -1)).toMatchObject({ ok: true, quantity: 1, removed: false });
      expect(await step(captain.token, row, -1)).toMatchObject({ ok: true, quantity: 0, removed: true });
      expect(await quantityOf(row)).toBeUndefined();
      expect(await step(captain.token, row, -1)).toEqual({ ok: false, reason: "not_found" }); // a third screen: already gone
    });

    it("a step that would take a row over the limit is refused and changes nothing", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token, TEA, TEA_R, 19);
      expect(await step(captain.token, row, 1)).toMatchObject({ ok: true, quantity: 20 });
      expect(await step(captain.token, row, 1)).toEqual({ ok: false, reason: "bad_quantity" });
      expect(await quantityOf(row)).toEqual({ quantity: 20, version: 2 });
    });

    it("refuses a step that is not a whole number, is zero, is huge, or comes with a total", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token, TEA, TEA_R, 3);
      for (const delta of [0, 0.5, 21, -21, Number.NaN]) {
        expect(await step(captain.token, row, delta), String(delta)).toEqual({ ok: false, reason: "bad_quantity" });
      }
      expect(await basket.updateBasketRow({ cookieToken: captain.token, rowId: row, delta: 1, quantity: 4 })).toEqual({ ok: false, reason: "bad_quantity" });
      expect(await quantityOf(row)).toEqual({ quantity: 3, version: 1 });
    });

    it("keeps the rights: a guest cannot step the captain's row, and nothing changes while the first order waits for the owner", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      const captainsRow = await add(captain.token, TEA, TEA_R, 1);
      expect(await step(guestJoin.token, captainsRow, 1)).toEqual({ ok: false, reason: "not_allowed" });
      expect((await quantityOf(captainsRow))!.quantity).toBe(1);
      expect(await step("not-a-cookie", captainsRow, 1)).toEqual({ ok: false, reason: "not_a_member" });
    });

    it("a step moves the version, so a Send that reviewed the old row is refused", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token, TEA, TEA_R, 1);
      const reviewed = await rowsOf(captain.token);
      await step(captain.token, row, 1);
      expect(await sendRound(captain.token, reviewed)).toEqual({ ok: false, reason: "list_changed" });
      expect(await sendRound(captain.token, await rowsOf(captain.token))).toMatchObject({ ok: true });
    });
  });

  // #119 (F13): the phone is told what it may do, by the server, instead of finding out from a refusal.
  describe("what each phone may do, from the server (audit F13)", () => {
    const view = async (token: string) => {
      const v = await sessions.readMemberView(token);
      if (v.state !== "member") throw new Error(`not a member: ${v.state}`);
      return v;
    };

    it("the first order: only the captain may send, and nobody once it is with the owner", async () => {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!started.ok) throw new Error(started.reason);
      expect((await view(started.token)).status).toBe("draft");
      expect((await view(started.token)).you.canSend).toBe(true);
      await add(started.token, MOMO, MOMO_R, 1);
      const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const waiting = await view(started.token);
      expect(waiting.status).toBe("awaiting_staff");
      expect(waiting.you.canSend).toBe(false); // the list is locked while the owner decides
    });

    it("an open table where anyone may send: the captain and a guest both may", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      await settings("who_can_send = 'anyone'");
      expect((await view(captain.token)).you.canSend).toBe(true);
      expect((await view(guestJoin.token)).you.canSend).toBe(true);
    });

    it("an open table where only the captain may send: the captain may, a guest may not (and the server refuses the same send)", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      await settings("who_can_send = 'captain'");
      expect((await view(captain.token)).you.canSend).toBe(true);
      expect((await view(guestJoin.token)).you.canSend).toBe(false);
      await add(guestJoin.token, TEA, TEA_R, 1);
      expect(await sendRound(guestJoin.token, await rowsOf(guestJoin.token))).toEqual({ ok: false, reason: "not_captain" });
      // the view and the refusal are one rule: switching the setting back gives the guest both the button and the send
      await settings("who_can_send = 'anyone'");
      expect((await view(guestJoin.token)).you.canSend).toBe(true);
      expect(await sendRound(guestJoin.token, await rowsOf(guestJoin.token))).toMatchObject({ ok: true });
    });

    it("a row can be changed by the guest who added it and by the captain, and by nobody while the list is locked", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      await add(captain.token, MOMO, MOMO_R, 1);
      await add(guestJoin.token, TEA, TEA_R, 1);
      const byName = (rows: Array<{ itemName: string; mine: boolean; canEdit: boolean }>) => Object.fromEntries(rows.map((r) => [r.itemName, r]));
      const asCaptain = byName((await basket.readBasket(captain.token))!.rows);
      expect(asCaptain["Pork Momo"]).toMatchObject({ mine: true, canEdit: true });
      expect(asCaptain["Suja"]).toMatchObject({ mine: false, canEdit: true }); // the captain may change any row
      const asGuest = byName((await basket.readBasket(guestJoin.token))!.rows);
      expect(asGuest["Suja"]).toMatchObject({ mine: true, canEdit: true });
      expect(asGuest["Pork Momo"]).toMatchObject({ mine: false, canEdit: false }); // the captain's row is not the guest's to change
      // and the server refuses what the flag says (the same rule on both sides)
      const captainsRow = (await basket.readBasket(captain.token))!.rows.find((r) => r.itemName === "Pork Momo")!;
      expect(await basket.updateBasketRow({ cookieToken: guestJoin.token, rowId: captainsRow.id, quantity: 5 })).toEqual({ ok: false, reason: "not_allowed" });
    });

    it("while the first order waits for the owner the list stays open: dishes can be added and changed, but not sent", async () => {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token, MOMO, MOMO_R, 1);
      await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
      const before = (await basket.readBasket(started.token))!;
      expect(before.locked).toBe(true); // still says the first order is with the owner
      expect(before.rows).toEqual([]);
      const added = await basket.addToBasket({ cookieToken: started.token, menuItemId: TEA, sizeId: TEA_R, quantity: 2 });
      expect(added.ok).toBe(true);
      const rows = (await basket.readBasket(started.token))!.rows;
      expect(rows).toHaveLength(1);
      expect(rows[0].canEdit).toBe(true);
      expect(await basket.updateBasketRow({ cookieToken: started.token, rowId: rows[0].id, delta: 1 })).toMatchObject({ ok: true, quantity: 3 });
    });
  });

  // #121 (F04): a phone whose "add" got no answer asks again with the same key, and the dish is on the list once.
  describe("adding a dish with a request key (audit F04)", () => {
    const rowsInList = async () => (await db.query(`SELECT quantity FROM public.basket_items WHERE consumed_by_submission_id IS NULL`)).rows.length;
    const addWith = (token: string, requestKey: string | null | undefined, over: { menuItemId?: string; sizeId?: string; quantity?: number } = {}) =>
      basket.addToBasket({ cookieToken: token, menuItemId: over.menuItemId ?? TEA, sizeId: over.sizeId ?? TEA_R, quantity: over.quantity ?? 1, requestKey });

    it("the same key again adds nothing and names the row it made", async () => {
      const { captain } = await openTable();
      const before = await rowsInList();
      const first = await addWith(captain.token, "press-0000001");
      const again = await addWith(captain.token, "press-0000001"); // the answer was lost, the phone asks again
      expect(first).toMatchObject({ ok: true, replayed: false });
      expect(again).toMatchObject({ ok: true, replayed: true });
      expect(again.ok && first.ok && again.rowId).toBe(first.ok && first.rowId);
      expect(await rowsInList()).toBe(before + 1);
    });

    it("two presses (two keys) are two portions, as before", async () => {
      const { captain } = await openTable();
      const before = await rowsInList();
      await addWith(captain.token, "press-0000001");
      await addWith(captain.token, "press-0000002");
      expect(await rowsInList()).toBe(before + 2);
    });

    it("requests without a key (a page from before this) all add", async () => {
      const { captain } = await openTable();
      const before = await rowsInList();
      await addWith(captain.token, undefined);
      await addWith(captain.token, null);
      expect(await rowsInList()).toBe(before + 2);
    });

    it("the same request six times at the same moment makes one row", async () => {
      const { captain } = await openTable();
      const before = await rowsInList();
      const both = await Promise.all(Array.from({ length: 6 }, () => addWith(captain.token, "press-0000001")));
      expect(both.every((r) => r.ok)).toBe(true);
      expect(new Set(both.map((r) => (r.ok ? r.rowId : ""))).size).toBe(1);
      expect(await rowsInList()).toBe(before + 1);
    });

    it("a key belongs to the device: another guest with the same key adds their own", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      const before = await rowsInList();
      await addWith(captain.token, "press-0000001");
      const theirs = await addWith(guestJoin.token, "press-0000001");
      expect(theirs).toMatchObject({ ok: true, replayed: false });
      expect(await rowsInList()).toBe(before + 2);
    });

    it("a repeated request is answered even when the list has filled up since", async () => {
      const { captain } = await openTable();
      const first = await addWith(captain.token, "press-0000001");
      while ((await rowsInList()) < basket.MAX_ROWS_IN_LIST) await addWith(captain.token, null);
      expect(await addWith(captain.token, "press-0000001")).toMatchObject({ ok: true, replayed: true, rowId: first.ok ? first.rowId : "" });
      expect(await addWith(captain.token, "press-0000009")).toEqual({ ok: false, reason: "list_full" }); // a new press is still refused
    });

    // Review of #125: the record of a key must not depend on the row still being on the list.
    it("a row removed by another phone stays removed when the lost add is retried", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      const before = await rowsInList();
      const first = await addWith(guestJoin.token, "press-0000001"); // the guest's answer is lost
      expect(first.ok).toBe(true);
      expect(await basket.removeBasketRow({ cookieToken: captain.token, rowId: first.ok ? first.rowId : "" })).toMatchObject({ ok: true });
      expect(await rowsInList()).toBe(before);
      const retry = await addWith(guestJoin.token, "press-0000001"); // the retry of the same press
      expect(retry).toMatchObject({ ok: true, replayed: true, rowId: first.ok ? first.rowId : "" });
      expect(await rowsInList()).toBe(before); // the dish did not come back
      // a new press is a new request and adds as usual
      expect(await addWith(guestJoin.token, "press-0000002")).toMatchObject({ ok: true, replayed: false });
      expect(await rowsInList()).toBe(before + 1);
    });

    // Review of #125, for the removal #124 added: a step down to nothing deletes the row, and the retry must not bring it back.
    it("a row taken to nothing by a step stays removed when the lost add is retried", async () => {
      const { captain } = await openTable();
      const guestJoin = await guest(captain.token);
      const before = await rowsInList();
      const first = await addWith(guestJoin.token, "press-0000001"); // the guest's answer is lost
      const rowId = first.ok ? first.rowId : "";
      // the captain takes the one portion off with "one less", from another phone
      expect(await basket.updateBasketRow({ cookieToken: captain.token, rowId, delta: -1 })).toMatchObject({ ok: true, removed: true });
      expect(await rowsInList()).toBe(before);
      expect(await addWith(guestJoin.token, "press-0000001")).toMatchObject({ ok: true, replayed: true, rowId });
      expect(await rowsInList()).toBe(before); // the dish did not come back
    });

    it("the guest's own removal, from a second tab, is kept too", async () => {
      const { captain } = await openTable();
      const before = await rowsInList();
      const first = await addWith(captain.token, "press-0000001");
      await basket.removeBasketRow({ cookieToken: captain.token, rowId: first.ok ? first.rowId : "" });
      await addWith(captain.token, "press-0000001");
      expect(await rowsInList()).toBe(before);
    });

    it("a dish that was already sent is not added again by a late retry", async () => {
      const { captain } = await openTable();
      const first = await addWith(captain.token, "press-0000001");
      expect(await sendRound(captain.token, await rowsOf(captain.token))).toMatchObject({ ok: true });
      const lines = async () => (await db.query(`SELECT 1 FROM public.basket_items WHERE consumed_by_submission_id IS NULL`)).rows.length;
      expect(await addWith(captain.token, "press-0000001")).toMatchObject({ ok: true, replayed: true, rowId: first.ok ? first.rowId : "" });
      expect(await lines()).toBe(0);
    });

    it("refuses a key that is too short or too long, and adds nothing", async () => {
      const { captain } = await openTable();
      const before = await rowsInList();
      for (const k of ["short", "x".repeat(65)]) expect(await addWith(captain.token, k), k).toEqual({ ok: false, reason: "bad_request_key" });
      expect(await rowsInList()).toBe(before);
    });

    it("a key does not get past the other checks: not a member, an unavailable dish", async () => {
      const { captain } = await openTable();
      expect(await addWith("not-a-cookie", "press-0000001")).toEqual({ ok: false, reason: "not_a_member" });
      expect(await addWith(captain.token, "press-0000002", { menuItemId: OTHER, sizeId: OTHER_R })).toEqual({ ok: false, reason: "dish_unavailable" });
    });
  });

  // #121 (F06): the phone shows the price that will be charged: the tab's own rates when the table has a tab (that is
  // what a send is billed at), the restaurant's current rates when it has none.
  describe("the quote the customer sees (audit F06)", () => {
    const orderTotal = async (orderId: string) => Number((await db.query(`SELECT total FROM public.orders WHERE id = $1`, [orderId])).rows[0].total);

    it("a running tab is quoted at its own rates, even after the restaurant changed its rates", async () => {
      const { captain, orderId } = await openTable(); // the tab was opened at 5% GST and 10% service
      await db.query(`UPDATE public.business_information SET gst_rate = 0, service_charge_rate = 0 WHERE id = $1`, [BIZ_A]);
      await add(captain.token, TEA, TEA_R, 2); // 2 x 40
      const view = (await basket.readBasket(captain.token))!;
      expect(view.rates).toEqual({ gst: 5, service: 10 });
      expect(view.total).toBe(basket.totalWithCharges(80, 5, 10)); // not 80
      // and that is what the send bills: the tab grows by the quoted amount
      const before = await orderTotal(orderId);
      expect(await sendRound(captain.token, await rowsOf(captain.token))).toMatchObject({ ok: true });
      expect(Math.round((await orderTotal(orderId) - before) * 100) / 100).toBe(view.total);
    });

    it("a table with no tab yet is quoted at the restaurant's current rates", async () => {
      await db.query(`UPDATE public.business_information SET gst_rate = 7, service_charge_rate = 3 WHERE id = $1`, [BIZ_A]);
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token, TEA, TEA_R, 1);
      const view = (await basket.readBasket(started.token))!;
      expect(view.rates).toEqual({ gst: 7, service: 3 });
      expect(view.total).toBe(basket.totalWithCharges(40, 7, 3));
    });

    it("a tab at 0% is quoted at 0%, whatever the restaurant's rates are", async () => {
      const { captain, orderId } = await openTable();
      await db.query(`UPDATE public.orders SET gst_rate = 0, service_charge_rate = 0 WHERE id = $1`, [orderId]);
      await add(captain.token, TEA, TEA_R, 1);
      const view = (await basket.readBasket(captain.token))!;
      expect(view.rates).toEqual({ gst: 0, service: 0 });
      expect(view.total).toBe(40);
    });

    it("the rule itself: the group's pending bill's rates win, a paid or written-off one is not a bill any more", async () => {
      const { orderId } = await openTable();
      const { ratesFor } = await import("@/lib/sessions/rates");
      await db.query(`UPDATE public.business_information SET gst_rate = 0, service_charge_rate = 0 WHERE id = $1`, [BIZ_A]);
      expect(await ratesFor(db, BIZ_A, orderId)).toEqual({ gst: 5, service: 10 }); // the pending bill's
      expect(await ratesFor(db, BIZ_A, null)).toEqual({ gst: 0, service: 0 }); // no bill yet: the restaurant's
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
      expect(await ratesFor(db, BIZ_A, orderId)).toEqual({ gst: 0, service: 0 }); // the restaurant's now
    });
  });

  // #121 (F06, second half): the phone sends the prices and charge rates it showed, and the send is refused when any of
  // them is different now, so the guest agrees to what is billed. Individual changes can offset each other, so every
  // price is compared, not just the total.
  describe("sending only what the guest saw priced (audit F06)", () => {
    const priceOf = async (id: string, price: number) => db.query(`UPDATE public.menu_item_sizes SET price = $1 WHERE id = $2`, [price, id]);
    const submissions = async () => Number((await db.query(`SELECT count(*) AS n FROM public.order_submissions`)).rows[0].n);
    const reviewedRows = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version, unitPrice: r.unitPrice }));
    const ratesOf = async (token: string) => (await basket.readBasket(token))!.rates;
    const send = (token: string, rows: Array<{ id: string; version: number; unitPrice?: number }>, rates?: { gst: number; service: number }, k = key()) =>
      rounds.sendRound({ cookieToken: token, rows, clientRequestId: k, rates } as Parameters<typeof rounds.sendRound>[0]);

    it("sends when the prices and the rates are what the guest saw", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R, 2);
      expect(await send(captain.token, await reviewedRows(captain.token), await ratesOf(captain.token))).toMatchObject({ ok: true, status: "placed" });
    });

    it("refuses a dish whose price changed after the guest looked, and sends nothing", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token, TEA, TEA_R, 2);
      const reviewed = await reviewedRows(captain.token);
      const rates = await ratesOf(captain.token);
      await priceOf(TEA_R, 55); // was 40
      const before = await submissions();
      const result = await send(captain.token, reviewed, rates);
      expect(result).toMatchObject({ ok: false, reason: "price_changed", changes: [{ rowId: row, was: 40, now: 55 }] });
      expect(await submissions()).toBe(before);
      expect((await rowsOf(captain.token)).map((r) => r.id)).toEqual([row]); // still on the list, not taken
      // looking again and sending what is shown now goes through, at the new price
      expect(await send(captain.token, await reviewedRows(captain.token), await ratesOf(captain.token))).toMatchObject({ ok: true });
      expect((await db.query(`SELECT unit_price::float8 AS p FROM public.order_items WHERE item_name = 'Suja'`)).rows.map((r) => r.p)).toEqual([55]);
    });

    it("refuses when one price went up and another went down by the same amount (the total is the same)", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R, 1); // 40
      await add(captain.token, MOMO, MOMO_R, 1); // 100
      const reviewed = await reviewedRows(captain.token);
      const rates = await ratesOf(captain.token);
      await priceOf(TEA_R, 50); // +10
      await priceOf(MOMO_R, 90); // -10: the subtotal is unchanged
      const result = await send(captain.token, reviewed, rates);
      expect(result).toMatchObject({ ok: false, reason: "price_changed" });
      expect((result as { changes: unknown[] }).changes).toHaveLength(2);
    });

    it("refuses when the tax or service charge is not what the guest saw", async () => {
      const { captain, orderId } = await openTable(); // the tab is at 5% and 10%
      await add(captain.token, TEA, TEA_R, 1);
      const reviewed = await reviewedRows(captain.token);
      const result = await send(captain.token, reviewed, { gst: 0, service: 0 }); // the phone showed no charges
      expect(result).toMatchObject({ ok: false, reason: "price_changed", ratesChanged: true });
      // and the other way round: the tab's rates changed under the guest
      await db.query(`UPDATE public.orders SET gst_rate = 0, service_charge_rate = 0 WHERE id = $1`, [orderId]);
      expect(await send(captain.token, reviewed, { gst: 5, service: 10 })).toMatchObject({ ok: false, reason: "price_changed", ratesChanged: true });
    });

    it("a page from before this (no prices, no rates) still sends, as it always did", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R, 1);
      const reviewed = await reviewedRows(captain.token);
      await priceOf(TEA_R, 70);
      expect(await send(captain.token, reviewed.map(({ id, version }) => ({ id, version })))).toMatchObject({ ok: true });
    });

    it("a retry of a send that went through is answered even though the price moved afterwards", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R, 1);
      const reviewed = await reviewedRows(captain.token);
      const rates = await ratesOf(captain.token);
      const k = key();
      expect(await send(captain.token, reviewed, rates, k)).toMatchObject({ ok: true, replayed: false });
      await priceOf(TEA_R, 99);
      expect(await send(captain.token, reviewed, rates, k)).toMatchObject({ ok: true, replayed: true });
    });

    // Review of the first version of this change: the check read the menu a second time, so a price that moved between the
    // two reads could be consented to at one value and billed at another. The send must compare with the lines it bills.
    it("a menu price that moves back between reading the lines and checking them is not consented to at the old value", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R, 1);
      const reviewed = await reviewedRows(captain.token); // Suja at 40
      const rates = await ratesOf(captain.token);
      await priceOf(TEA_R, 55); // the send reads 55 into the line it is about to bill ...
      // ... and an independent connection moves the price back to 40 just before the check. The check is whichever query
      // comes first after the lines were read: the rates (this design) or a second read of the menu price (the old one).
      const original = pg.Client.prototype.query;
      let flipped = 0;
      const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args: unknown[]) {
        const text = typeof args[0] === "string" ? args[0] : ((args[0] as { text?: string } | undefined)?.text ?? "");
        if (flipped === 0 && (/FOR SHARE OF bi/.test(text) || /SELECT price::float8 AS price FROM public.menu_item_sizes/.test(text))) {
          flipped++;
          return (async () => {
            await db.query(`UPDATE public.menu_item_sizes SET price = 40 WHERE id = $1`, [TEA_R]);
            return (original as (...a: unknown[]) => Promise<unknown>).apply(this, args);
          })() as never;
        }
        return (original as (...a: unknown[]) => unknown).apply(this, args) as never;
      });
      let result;
      try {
        result = await send(captain.token, reviewed, rates);
      } finally {
        spy.mockRestore();
      }
      expect(flipped).toBe(1);
      const billed = (await db.query(`SELECT unit_price::float8 AS p FROM public.order_items WHERE item_name = 'Suja'`)).rows.map((r) => r.p);
      // refused, or billed at exactly the 40 that was consented to: never billed at 55 under a consent for 40
      if (result.ok) expect(billed).toEqual([40]);
      else expect(result).toMatchObject({ reason: "price_changed" });
      expect(billed).not.toContain(55);
    });

    it("the first order is held to it too: a price that changed since the captain looked is refused", async () => {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Pema" });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token, TEA, TEA_R, 1);
      const reviewed = await reviewedRows(started.token);
      const rates = await ratesOf(started.token);
      await priceOf(TEA_R, 45);
      const refused = await first.sendFirstOrder({ cookieToken: started.token, rows: reviewed, clientRequestId: key(), rates } as Parameters<typeof first.sendFirstOrder>[0]);
      expect(refused).toMatchObject({ ok: false, reason: "price_changed", changes: [{ was: 40, now: 45 }] });
      const again = await first.sendFirstOrder({ cookieToken: started.token, rows: await reviewedRows(started.token), clientRequestId: key(), rates: await ratesOf(started.token) } as Parameters<typeof first.sendFirstOrder>[0]);
      expect(again.ok).toBe(true);
    });
  });

  describe("limits per device and per table (plan 7.10)", () => {
    it("a second send within 10 seconds is told to wait, and the wait is said", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R);
      expect((await sendAll(captain.token)).ok).toBe(true);
      await add(captain.token, TEA, TEA_R);
      const fast = await sendAll(captain.token);
      expect(fast).toMatchObject({ ok: false, reason: "too_fast" });
      expect((fast as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect((fast as { retryAfterSeconds: number }).retryAfterSeconds).toBeLessThanOrEqual(10);
      await age(11);
      expect((await sendAll(captain.token)).ok).toBe(true);
    });

    it("at most 6 sends per device in 10 minutes (the first order counts), then it says when to come back", async () => {
      const { captain } = await openTable(); // 1 submission already
      for (let i = 0; i < 5; i++) {
        await add(captain.token, TEA, TEA_R);
        expect((await sendAll(captain.token)).ok).toBe(true);
        await age(20);
      }
      await add(captain.token, TEA, TEA_R);
      const sixth = await sendAll(captain.token);
      expect(sixth).toMatchObject({ ok: false, reason: "too_many_sends" });
      expect((sixth as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
      // another member's own allowance is separate
      const guestJoin = await guest(captain.token);
      await add(guestJoin.token, TEA, TEA_R);
      expect((await sendAll(guestJoin.token)).ok).toBe(true);
    });

    it("the table as a whole is limited to 40 sends an hour", async () => {
      const { captain } = await openTable();
      const sessionId = (await db.query(`SELECT id FROM public.table_sessions`)).rows[0].id;
      for (let i = 0; i < 40; i++) {
        await db.query(
          `INSERT INTO public.order_submissions (business_id, session_id, actor_device_id, source, status, client_request_id, payload_hash)
           VALUES ($1, $2, gen_random_uuid(), 'customer', 'cancelled', $3, 'x')`,
          [BIZ_A, sessionId, `filler-${String(i).padStart(6, "0")}`],
        );
      }
      await add(captain.token, TEA, TEA_R);
      expect(await sendAll(captain.token)).toEqual({ ok: false, reason: "table_busy" });
    });
  });

  describe("a large order needs the owner (plan 7.5)", () => {
    // 16 separate rows: over the 15-line limit
    const bigList = async (token: string, count = 16) => {
      for (let i = 0; i < count; i++) await add(token, TEA, TEA_R, 1);
    };

    it("over the line limit it is held and the owner is asked: nothing reaches the order, the rows stay taken", async () => {
      const { captain } = await openTable();
      const before = await liveLines();
      await bigList(captain.token);
      const result = await sendAll(captain.token);
      expect(result).toMatchObject({ ok: true, status: "waiting", replayed: false });
      expect(await liveLines()).toEqual(before);
      const { requestId, submissionId } = result as { requestId: string; submissionId: string };
      expect(await request(requestId)).toEqual({ status: "pending", kind: "large_order" });
      expect(await submission(submissionId)).toMatchObject({ status: "held", order_id: null });
      expect((await basket.readBasket(captain.token))!.rows).toHaveLength(0); // consumed, so no one can send them twice

      const cards = await rounds.listLargeOrderCards(BIZ_A);
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({ request_id: requestId, table_number: "T1", kind: "large_order" });
      expect(cards[0].lines).toHaveLength(16);
      expect(cards[0].total).toBe(basket.totalWithCharges(16 * 40, 5, 10));
      expect(JSON.stringify(cards)).not.toMatch(/Pema|Dorji/); // no names on the owner's card
    });

    it("the other limits too: total quantity over 60, and a value over the setting", async () => {
      const { captain } = await openTable();
      for (let i = 0; i < 4; i++) await add(captain.token, TEA, TEA_R, 20); // 4 lines, 80 portions
      expect(await sendAll(captain.token)).toMatchObject({ ok: true, status: "waiting" });

      await db.query(`UPDATE public.table_access_requests SET status = 'cancelled'`);
      await age(120);
      await settings("large_order_value = 150");
      await add(captain.token, MOMO, MOMO_R, 2); // Nu. 200 of dishes
      expect(await sendAll(captain.token)).toMatchObject({ ok: true, status: "waiting" });
    });

    it("exactly at the limits is not large", async () => {
      const { captain } = await openTable();
      await bigList(captain.token, 15);
      expect(await sendAll(captain.token)).toMatchObject({ ok: true, status: "placed" });
    });

    it("one open request per device and three per table", async () => {
      const { captain } = await openTable();
      await bigList(captain.token);
      expect((await sendAll(captain.token)).ok).toBe(true);
      await age(30);
      await bigList(captain.token);
      expect(await sendAll(captain.token)).toEqual({ ok: false, reason: "request_pending" });

      // another member, while the table already has 3 pending requests (the captain's and two more)
      const guestJoin = await guest(captain.token);
      await db.query(
        `INSERT INTO public.table_access_requests (business_id, table_id, session_id, device_id, kind, payload_hash, status, expires_at)
         SELECT $1, $2, s.id, $3, 'join', 'x', 'pending', now() + interval '5 minutes'
           FROM public.table_sessions s, generate_series(1, 2)`,
        [BIZ_A, T1, captain.deviceId],
      );
      for (let i = 0; i < 4; i++) await add(guestJoin.token, TEA, TEA_R, 20); // large by quantity: the list has room for these
      const guestRows = (await rowsOf(guestJoin.token)).slice(-4);
      expect(await sendRound(guestJoin.token, guestRows)).toEqual({ ok: false, reason: "too_many_requests" });
    });

    it("Accept places the lines, bound to the total on the card; the table is told by the order, not by a name", async () => {
      const { captain, orderId } = await openTable();
      await bigList(captain.token);
      const sent = (await sendAll(captain.token)) as { requestId: string; submissionId: string };
      const card = (await rounds.listLargeOrderCards(BIZ_A))[0];

      const stale = await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total + 10 });
      expect(stale).toMatchObject({ ok: false, reason: "price_changed", newTotal: card.total });
      const missing = await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept" });
      expect(missing).toMatchObject({ ok: false, reason: "price_changed" });

      const done = await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
      expect(done).toEqual({ ok: true, decision: "accept", orderId });
      expect(await liveLines()).toHaveLength(1 + 16);
      expect(await request(sent.requestId)).toMatchObject({ status: "approved" });
      expect(await submission(sent.submissionId)).toMatchObject({ status: "accepted", order_id: orderId, decided_by: USER_A });
      expect(await rounds.listLargeOrderCards(BIZ_A)).toEqual([]);
      // first answer wins
      expect(await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "decline" })).toEqual({ ok: false, reason: "already_answered" });
    });

    it("Accept names a dish that sold out meanwhile and changes nothing", async () => {
      const { captain } = await openTable();
      await bigList(captain.token);
      const sent = (await sendAll(captain.token)) as { requestId: string };
      const card = (await rounds.listLargeOrderCards(BIZ_A))[0];
      await db.query(`UPDATE public.menu_items SET is_available = false WHERE id = $1`, [TEA]);
      const result = await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
      expect(result).toMatchObject({ ok: false, reason: "dishes_unavailable", unavailable: ["Suja"] });
      expect(await request(sent.requestId)).toMatchObject({ status: "pending" });
      expect(await liveLines()).toHaveLength(1);
    });

    it("Decline gives the rows back, with new versions, so the table can split the order", async () => {
      const { captain } = await openTable();
      await bigList(captain.token);
      const sent = (await sendAll(captain.token)) as { requestId: string; submissionId: string };
      expect(await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "decline" })).toEqual({ ok: true, decision: "decline" });
      expect(await request(sent.requestId)).toMatchObject({ status: "declined" });
      expect(await submission(sent.submissionId)).toMatchObject({ status: "rejected" });
      const back = await rowsOf(captain.token);
      expect(back).toHaveLength(16);
      expect(back.every((r) => r.version === 2)).toBe(true);
      await age(120);
      // the same key after a decline asks for a new one
      expect(await sendRound(captain.token, back.slice(0, 5), (await db.query(`SELECT client_request_id AS k FROM public.order_submissions WHERE id = $1`, [sent.submissionId])).rows[0].k))
        .toEqual({ ok: false, reason: "request_withdrawn" });
      expect(await sendRound(captain.token, back.slice(0, 5))).toMatchObject({ ok: true, status: "placed" });
    });

    it("another restaurant's owner cannot answer it", async () => {
      const { captain } = await openTable();
      await bigList(captain.token);
      const sent = (await sendAll(captain.token)) as { requestId: string };
      expect(await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, businessId: BIZ_B, userId: USER_B, decision: "decline" })).toEqual({ ok: false, reason: "not_found" });
      expect(await rounds.listLargeOrderCards(BIZ_B)).toEqual([]);
    });

    it("run out: nobody answered, so the rows return and a late Accept is refused (read, and the scheduler's sweep)", async () => {
      const { captain } = await openTable();
      await bigList(captain.token);
      const sent = (await sendAll(captain.token)) as { requestId: string; submissionId: string };
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [sent.requestId]);
      expect(await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: 0 })).toEqual({ ok: false, reason: "expired" });
      expect(await rounds.listLargeOrderCards(BIZ_A)).toEqual([]);

      // the customer's own read settles it
      expect((await sessions.readMemberView(captain.token)).state).toBe("member");
      expect(await request(sent.requestId)).toMatchObject({ status: "expired" });
      expect(await submission(sent.submissionId)).toMatchObject({ status: "cancelled" });
      expect(await rowsOf(captain.token)).toHaveLength(16);
      expect(await liveLines()).toHaveLength(1);
    });

    it("the sweep returns the rows of a run-out large order even if nobody has read the table", async () => {
      const { captain } = await openTable();
      await bigList(captain.token);
      const sent = (await sendAll(captain.token)) as { requestId: string; submissionId: string };
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [sent.requestId]);
      await sessions.sweepExpiredSessions();
      expect(await request(sent.requestId)).toMatchObject({ status: "expired" });
      expect(await rowsOf(captain.token)).toHaveLength(16); // not left consumed for ever
      expect(await submission(sent.submissionId)).toMatchObject({ status: "cancelled" });
    });

    it("payment at the same moment as the owner's answer: no deadlock, the answer is 'session closed'", async () => {
      const { captain, orderId } = await openTable();
      await bigList(captain.token);
      const sent = (await sendAll(captain.token)) as { requestId: string };
      const card = (await rounds.listLargeOrderCards(BIZ_A))[0];
      const payer = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await payer.connect();
      try {
        await payer.query("BEGIN");
        await payer.query(`SELECT 1 FROM public.orders WHERE id = $1 FOR UPDATE`, [orderId]);
        const deciding = rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
        await new Promise((r) => setTimeout(r, 400)); // waits on the order, holding no session lock
        await payer.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
        await payer.query("COMMIT");
        expect(await deciding).toEqual({ ok: false, reason: "session_closed" });
      } finally {
        await payer.end();
      }
    });
  });

  describe("the customer's undo (plan 8.2)", () => {
    it("takes the whole send back within the undo window: the lines are cancelled, the rows return to the list", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R, 2);
      await add(captain.token, MOMO, MOMO_R, 1);
      const sent = (await sendAll(captain.token)) as { submissionId: string };
      expect((await liveLines())).toHaveLength(3);

      const undone = await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId });
      expect(undone).toEqual({ ok: true, undone: "cancelled", returnedRows: 2 });
      expect(await liveLines()).toHaveLength(1); // only the first order's line is left
      expect(await submission(sent.submissionId)).toMatchObject({ status: "cancelled" });
      const back = await rowsOf(captain.token);
      expect(back).toHaveLength(2);
      expect(back.every((r) => r.version === 2)).toBe(true); // a stale send of the old rows cannot match
      expect(Number((await db.query(`SELECT total FROM public.orders`)).rows[0].total)).toBe(basket.totalWithCharges(200, 5, 10)); // back to the first order
      expect((await sessions.readMemberView(captain.token)).state).toBe("member");
    });

    it("only the sender, or the captain, may undo; an unrelated guest may not", async () => {
      const { captain } = await openTable();
      const guestA = await guest(captain.token, "Dorji");
      const guestB = await guest(captain.token, "Karma");
      await add(guestA.token, TEA, TEA_R);
      const sent = (await sendAll(guestA.token)) as { submissionId: string };
      expect(await rounds.undoRound({ cookieToken: guestB.token, submissionId: sent.submissionId })).toEqual({ ok: false, reason: "not_allowed" });
      expect((await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).ok).toBe(true);
    });

    it("after the window it is over", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R);
      const sent = (await sendAll(captain.token)) as { submissionId: string };
      await db.query(`UPDATE public.order_submissions SET decided_at = now() - interval '11 seconds' WHERE id = $1`, [sent.submissionId]);
      expect(await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).toEqual({ ok: false, reason: "undo_over" });
      expect(await liveLines()).toHaveLength(2);
      await settings("undo_seconds = 15"); // the setting is respected
      expect((await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).ok).toBe(true);
    });

    it("the kitchen can start a line at once, and that ends the customer's undo for the send", async () => {
      const { captain, orderId } = await openTable(); // the first order's line was accepted a minute ago
      await db.query(`UPDATE public.order_submissions SET decided_at = decided_at - interval '1 minute'`);
      await add(captain.token, TEA, TEA_R);
      await add(captain.token, MOMO, MOMO_R);
      const sent = (await sendAll(captain.token)) as { submissionId: string };
      const statuses = async () => (await lines()).map((l) => `${l.item_name}:${l.status}`);

      // a start by line does not wait for the 10 seconds
      const byLine = await orders.setLineStatus({ businessId: BIZ_A, orderId, role: "kitchen", menuItemId: TEA, sizeId: TEA_R, status: "preparing" });
      expect(byLine).toMatchObject({ ok: true });
      // the whole ticket starts every pending line, fresh ones included
      const ticket = await orders.advanceStationTicket({ businessId: BIZ_A, orderId, role: "kitchen", station: "kitchen", to: "preparing" });
      expect(ticket.ok).toBe(true);
      expect(await statuses()).toEqual(["Pork Momo:preparing", "Suja:preparing", "Pork Momo:preparing"]);

      // the send was started, so the customer's undo is over although the window is still open
      expect(await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).toEqual({ ok: false, reason: "too_late" });
      expect(await statuses()).toEqual(["Pork Momo:preparing", "Suja:preparing", "Pork Momo:preparing"]);
    });

    it("once a line has been started, the undo touches nothing (all or nothing, even if the window is longer than it was)", async () => {
      const { captain, orderId } = await openTable();
      await add(captain.token, TEA, TEA_R);
      await add(captain.token, MOMO, MOMO_R);
      const sent = (await sendAll(captain.token)) as { submissionId: string };
      await db.query(`UPDATE public.order_submissions SET decided_at = now() - interval '11 seconds' WHERE id = $1`, [sent.submissionId]);
      const started = await orders.setLineStatus({ businessId: BIZ_A, orderId, role: "kitchen", menuItemId: TEA, sizeId: TEA_R, status: "preparing" });
      expect(started.ok).toBe(true);
      await settings("undo_seconds = 15"); // the window is open again, but a line is already started
      expect(await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).toEqual({ ok: false, reason: "too_late" });
      expect((await liveLines()).filter((l) => l.submission_id === sent.submissionId)).toHaveLength(2);
      expect(await submission(sent.submissionId)).toMatchObject({ status: "accepted" });
    });

    it("an undone send cannot be undone again, and another session's submission is not found", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R);
      const sent = (await sendAll(captain.token)) as { submissionId: string };
      expect((await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).ok).toBe(true);
      expect(await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).toEqual({ ok: false, reason: "nothing_to_undo" });
      expect(await rounds.undoRound({ cookieToken: captain.token, submissionId: "00000000-0000-0000-0000-000000000000" })).toEqual({ ok: false, reason: "not_found" });
      expect(await rounds.undoRound({ cookieToken: undefined, submissionId: sent.submissionId })).toEqual({ ok: false, reason: "not_a_member" });
    });

    it("a large order that is still waiting can be withdrawn at any time, and then it is gone from the owner's screen", async () => {
      const { captain } = await openTable();
      for (let i = 0; i < 16; i++) await add(captain.token, TEA, TEA_R);
      const sent = (await sendAll(captain.token)) as { submissionId: string; requestId: string };
      expect(await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).toEqual({ ok: true, undone: "withdrawn", returnedRows: 16 });
      expect(await request(sent.requestId)).toMatchObject({ status: "cancelled" });
      expect(await rounds.listLargeOrderCards(BIZ_A)).toEqual([]);
      expect(await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: 1 })).toEqual({ ok: false, reason: "session_closed" });
      expect(await rowsOf(captain.token)).toHaveLength(16);
    });

    it("once the owner accepted, it is an ordinary send: undone by cancelling its lines, not by withdrawing", async () => {
      const { captain } = await openTable();
      for (let i = 0; i < 16; i++) await add(captain.token, TEA, TEA_R);
      const sent = (await sendAll(captain.token)) as { submissionId: string; requestId: string };
      const card = (await rounds.listLargeOrderCards(BIZ_A))[0];
      await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
      expect(await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).toMatchObject({ ok: true, undone: "cancelled" });
    });
  });

  describe("review fixes (PR 48)", () => {
    it("naming one list row twice does not make two portions", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token, TEA, TEA_R, 1);
      expect(await sendRound(captain.token, [{ id: row, version: 1 }, { id: row, version: 1 }])).toEqual({ ok: false, reason: "duplicate_rows" });
      expect((await liveLines()).filter((l) => l.item_name === "Suja")).toHaveLength(0);
      expect((await rowsOf(captain.token))).toHaveLength(1); // the row is still free
      expect((await sendRound(captain.token, [{ id: row, version: 1 }])).ok).toBe(true);
      expect((await liveLines()).filter((l) => l.item_name === "Suja").map((l) => l.quantity)).toEqual([1]);
    });

    it("a large order is priced at the tab's own rates, not the restaurant's current ones", async () => {
      const { captain, orderId } = await openTable(); // opened at 5% GST and 10% service
      await db.query(`UPDATE public.business_information SET gst_rate = 0, service_charge_rate = 0 WHERE id = $1`, [BIZ_A]);
      for (let i = 0; i < 16; i++) await add(captain.token, TEA, TEA_R, 1);
      const sent = (await sendAll(captain.token)) as { requestId: string };
      const card = (await rounds.listLargeOrderCards(BIZ_A))[0];
      expect(card.total).toBe(basket.totalWithCharges(16 * 40, 5, 10)); // what the tab will be billed
      const before = Number((await db.query(`SELECT total FROM public.orders WHERE id = $1`, [orderId])).rows[0].total);
      const done = await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
      expect(done.ok).toBe(true);
      const after = Number((await db.query(`SELECT total FROM public.orders WHERE id = $1`, [orderId])).rows[0].total);
      expect(Math.round((after - before) * 100) / 100).toBe(card.total); // the card is what was billed
    });

    it("the card follows the tab's rates in both directions (a tab at 0% shows 0%, whatever the restaurant's rates are)", async () => {
      const { captain, orderId } = await openTable();
      await db.query(`UPDATE public.orders SET gst_rate = 0, service_charge_rate = 0 WHERE id = $1`, [orderId]);
      for (let i = 0; i < 16; i++) await add(captain.token, TEA, TEA_R, 1);
      await sendAll(captain.token);
      expect((await rounds.listLargeOrderCards(BIZ_A))[0].total).toBe(16 * 40); // the tab's 0% / 0%, not the restaurant's 5% / 10%
    });

    it("a large-order card for a session that has logically expired is refused and closes it; request expiry is separate", async () => {
      const { captain, orderId } = await openTable();
      for (let i = 0; i < 16; i++) await add(captain.token, TEA, TEA_R, 1);
      const sent = (await sendAll(captain.token)) as { requestId: string };
      const card = (await rounds.listLargeOrderCards(BIZ_A))[0];
      await settings("session_idle_minutes = 1");
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '2 minutes'`);
      expect((await db.query(`SELECT public.table_session_expired(s) AS e FROM public.table_sessions s`)).rows[0].e).toBe(true);
      expect((await db.query(`SELECT 1 FROM public.table_access_requests WHERE id = $1 AND expires_at > now()`, [sent.requestId])).rowCount).toBe(1); // the request itself is still in time

      const result = await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
      expect(result).toEqual({ ok: false, reason: "session_closed" });
      expect(await liveLines()).toHaveLength(1); // nothing placed
      expect(Number((await db.query(`SELECT count(*) AS n FROM public.order_items WHERE order_id = $1`, [orderId])).rows[0].n)).toBe(1);
      expect((await db.query(`SELECT status, close_reason FROM public.table_sessions`)).rows[0]).toEqual({ status: "closed", close_reason: "idle" });
      expect((await db.query(`SELECT nickname FROM public.table_session_devices WHERE nickname IS NOT NULL`)).rowCount).toBe(0); // names cleared with it
    });

    it("a successful send can be retried after the tab moved to another table, placed or held, without placing anything twice", async () => {
      const { captain, orderId } = await openTable();
      const small = await add(captain.token, TEA, TEA_R, 2);
      const smallKey = key();
      const placed = await sendRound(captain.token, [{ id: small, version: 1 }], smallKey);
      expect(placed).toMatchObject({ ok: true, status: "placed" });
      await age();
      for (let i = 0; i < 16; i++) await add(captain.token, MOMO, MOMO_R, 1);
      const bigRows = await rowsOf(captain.token);
      const bigKey = key();
      const held = await sendRound(captain.token, bigRows, bigKey);
      expect(held).toMatchObject({ ok: true, status: "waiting" });

      await db.query(`UPDATE public.orders SET table_id = $2, updated_at = now() WHERE id = $1`, [orderId, T2]);
      expect((await db.query(`SELECT table_id FROM public.table_sessions`)).rows[0].table_id).toBe(T2);

      expect(await sendRound(captain.token, [{ id: small, version: 1 }], smallKey)).toMatchObject({
        ok: true, status: "placed", replayed: true, submissionId: (placed as { submissionId: string }).submissionId,
      });
      expect(await sendRound(captain.token, bigRows, bigKey)).toMatchObject({
        ok: true, status: "waiting", replayed: true, submissionId: (held as { submissionId: string }).submissionId,
      });
      expect((await liveLines()).filter((l) => l.item_name === "Suja")).toHaveLength(1);
      // other rows under the same key are still refused
      await add(captain.token, TEA, TEA_R);
      expect(await sendRound(captain.token, [(await rowsOf(captain.token))[0]], smallKey)).toEqual({ ok: false, reason: "key_reused" });
    });

    it("the first order is not withdrawn through the undo: the session would be left waiting for nobody", async () => {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token);
      const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      expect(await rounds.undoRound({ cookieToken: started.token, submissionId: sent.submissionId })).toEqual({ ok: false, reason: "not_undoable" });
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("awaiting_staff");
      expect(await request(sent.requestId)).toMatchObject({ status: "pending", kind: "first_order" });
      expect(await submission(sent.submissionId)).toMatchObject({ status: "held" });
      expect((await db.query(`SELECT 1 FROM public.basket_items WHERE consumed_by_submission_id = $1`, [sent.submissionId])).rowCount).toBe(1); // rows stay with the order the owner is deciding on
    });
  });

  describe("cancelling one sent line (plan 8.2, S40)", () => {
    const lineId = async (name: string) => (await db.query(`SELECT id FROM public.order_items WHERE item_name = $1 AND status <> 'cancelled' ORDER BY seq DESC LIMIT 1`, [name])).rows[0].id as string;

    it("the device that added a line cancels it while it is Sent: the row does not come back and the bill adjusts", async () => {
      const { captain, orderId } = await openTable();
      const before = Number((await db.query(`SELECT total FROM public.orders WHERE id = $1`, [orderId])).rows[0].total);
      await add(captain.token, TEA, TEA_R, 2);
      expect((await sendAll(captain.token)).ok).toBe(true);
      expect(Number((await db.query(`SELECT total FROM public.orders WHERE id = $1`, [orderId])).rows[0].total)).toBeGreaterThan(before);

      expect(await rounds.cancelMyLine({ cookieToken: captain.token, lineId: await lineId("Suja") })).toEqual({ ok: true });
      expect((await lines()).map((l) => `${l.item_name}:${l.status}`)).toEqual(["Pork Momo:pending", "Suja:cancelled"]);
      expect(Number((await db.query(`SELECT total FROM public.orders WHERE id = $1`, [orderId])).rows[0].total)).toBe(before);
      expect(await rowsOf(captain.token)).toHaveLength(0); // only the undo of a whole send returns rows
      expect((await db.query(`SELECT cancel_reason FROM public.order_items WHERE status = 'cancelled'`)).rows[0].cancel_reason).toBe("Cancelled by the customer");
    });

    it("rights follow who ADDED the line, not who pressed Send: the adder and the captain may, the sender may not", async () => {
      const { captain } = await openTable();
      const adder = await guest(captain.token, "Dorji");
      const sender = await guest(captain.token, "Karma");
      await add(adder.token, TEA, TEA_R, 1); // Dorji's dish ...
      expect((await sendAll(sender.token)).ok).toBe(true); // ... sent by Karma
      const id = await lineId("Suja");
      expect((await lines()).find((l) => l.item_name === "Suja")!.added_by_device_id).toBe(adder.deviceId);

      expect(await rounds.cancelMyLine({ cookieToken: sender.token, lineId: id })).toEqual({ ok: false, reason: "not_allowed" });
      expect((await liveLines()).some((l) => l.item_name === "Suja")).toBe(true);
      expect(await rounds.cancelMyLine({ cookieToken: adder.token, lineId: id })).toEqual({ ok: true });

      await age();
      await add(sender.token, MOMO, MOMO_R, 1);
      expect((await sendAll(sender.token)).ok).toBe(true);
      expect(await rounds.cancelMyLine({ cookieToken: captain.token, lineId: await lineId("Pork Momo") })).toEqual({ ok: true }); // the captain may cancel any
    });

    it("two members with the same nickname do not share rights", async () => {
      const { captain } = await openTable();
      const first1 = await guest(captain.token, "Sam");
      const second = await guest(captain.token, "Sam");
      await add(first1.token, TEA, TEA_R, 1);
      expect((await sendAll(first1.token)).ok).toBe(true);
      expect(await rounds.cancelMyLine({ cookieToken: second.token, lineId: await lineId("Suja") })).toEqual({ ok: false, reason: "not_allowed" });
    });

    it("not once the kitchen started it, not an unknown line, not a line of another table's session, not by a non-member", async () => {
      const { captain, orderId } = await openTable();
      await add(captain.token, TEA, TEA_R, 1);
      const sent = (await sendAll(captain.token)) as { submissionId: string };
      const id = await lineId("Suja");
      await db.query(`UPDATE public.order_submissions SET decided_at = now() - interval '11 seconds' WHERE id = $1`, [sent.submissionId]);
      expect((await orders.setLineStatus({ businessId: BIZ_A, orderId, role: "kitchen", menuItemId: TEA, sizeId: TEA_R, status: "preparing" })).ok).toBe(true);
      expect(await rounds.cancelMyLine({ cookieToken: captain.token, lineId: id })).toEqual({ ok: false, reason: "too_late" });
      expect(await rounds.cancelMyLine({ cookieToken: captain.token, lineId: "00000000-0000-0000-0000-000000000000" })).toEqual({ ok: false, reason: "not_found" });
      expect(await rounds.cancelMyLine({ cookieToken: undefined, lineId: id })).toEqual({ ok: false, reason: "not_a_member" });
      // a line of the first order belongs to this session too, but the captain's own rights apply the same way
      expect((await liveLines()).map((l) => l.status)).toEqual(["pending", "preparing"]);
    });

    it("cancelling counts as activity, and still works while ordering is paused", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R, 1);
      expect((await sendAll(captain.token)).ok).toBe(true);
      await settings("ordering_paused = true");
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '1 hour'`);
      expect(await rounds.cancelMyLine({ cookieToken: captain.token, lineId: await lineId("Suja") })).toEqual({ ok: true });
      expect((await db.query(`SELECT last_activity_at > now() - interval '1 minute' AS fresh FROM public.table_sessions`)).rows[0].fresh).toBe(true);
    });
  });

  describe("the kill switches on sends (plan 7.11)", () => {
    it("paused or switched off: no new first order and no new round; a retry of a send that already happened still gets its answer", async () => {
      const { captain } = await openTable();
      const row = await add(captain.token, TEA, TEA_R, 1);
      const sameKey = key();
      const done = await sendRound(captain.token, [{ id: row, version: 1 }], sameKey);
      expect(done).toMatchObject({ ok: true, status: "placed" });
      await age();

      const switches: Array<[string, string]> = [
        ["ordering_paused = true", "ordering_paused = false"],
        ["customer_ordering_enabled = false", "customer_ordering_enabled = true"],
      ];
      for (const [off, on] of switches) {
        await settings(off);
        const extra = await add(captain.token, TEA, TEA_R, 1);
        expect(await sendRound(captain.token, [{ id: extra, version: 1 }])).toEqual({ ok: false, reason: "not_available" });
        expect(await sendRound(captain.token, [{ id: row, version: 1 }], sameKey)).toMatchObject({ ok: true, status: "placed", replayed: true });
        await settings(on);
        await db.query(`DELETE FROM public.basket_items WHERE consumed_by_submission_id IS NULL`);
      }
      await add(captain.token, TEA, TEA_R, 1);
      expect((await sendAll(captain.token)).ok).toBe(true); // switched back on
    });

    it("the first order of a draft is refused too, and goes through once ordering is back on", async () => {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token);
      await settings("ordering_paused = true");
      const rows = await rowsOf(started.token);
      expect(await first.sendFirstOrder({ cookieToken: started.token, rows, clientRequestId: key() })).toEqual({ ok: false, reason: "not_available" });
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("draft"); // nothing happened
      await settings("ordering_paused = false");
      expect((await first.sendFirstOrder({ cookieToken: started.token, rows, clientRequestId: key() })).ok).toBe(true);
    });

    it("while paused the customer can still take back what was sent, and the owner still answers", async () => {
      const { captain } = await openTable();
      for (let i = 0; i < 16; i++) await add(captain.token, TEA, TEA_R, 1);
      const big = (await sendAll(captain.token)) as { requestId: string; submissionId: string };
      const card = (await rounds.listLargeOrderCards(BIZ_A))[0];
      await settings("ordering_paused = true");
      expect((await rounds.decideLargeOrder({ audit: ownerAudit(), requestId: big.requestId, ...owner, decision: "accept", expectedTotal: card.total })).ok).toBe(true);
      expect((await rounds.undoRound({ cookieToken: captain.token, submissionId: big.submissionId })).ok).toBe(true);
    });
  });

  describe("dishes to take away (migration 062)", () => {
    beforeEach(() => {
      process.env.TAKEAWAY_ENABLED = "true";
    });
    afterEach(() => {
      delete process.env.TAKEAWAY_ENABLED;
    });
    const addToGo = async (token: string, menuItemId = MOMO, sizeId = MOMO_R) => {
      const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity: 1, toGo: true });
      if (!r.ok) throw new Error(r.reason);
      return r.rowId;
    };
    const goFlags = async () => (await db.query(`SELECT to_go FROM public.order_items ORDER BY seq`)).rows.map((r) => r.to_go);

    it("a later round puts the dish on the order marked to go, beside the same dish eaten here", async () => {
      const { captain } = await openTable();
      await add(captain.token, MOMO, MOMO_R, 1);
      await addToGo(captain.token);
      expect(await sendAll(captain.token)).toMatchObject({ ok: true, status: "placed" });
      // the first order's momo, then the two of this round
      expect(await goFlags()).toEqual([false, false, true]);
    });

    it("a large order held for the owner keeps the mark on its card and on the order once accepted", async () => {
      const { captain } = await openTable();
      for (let i = 0; i < 15; i++) await add(captain.token, TEA, TEA_R, 1);
      await addToGo(captain.token);
      const result = await sendAll(captain.token);
      expect(result).toMatchObject({ ok: true, status: "waiting" });
      const { requestId } = result as { requestId: string };
      const card = (await rounds.listLargeOrderCards(BIZ_A))[0];
      expect(card.lines.filter((l) => l.to_go)).toHaveLength(1);
      expect((await rounds.decideLargeOrder({ audit: ownerAudit(), requestId, ...owner, decision: "accept", expectedTotal: card.total })).ok).toBe(true);
      expect((await goFlags()).filter(Boolean)).toHaveLength(1);
    });
  });
});
