import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// The shared list and the first order against a REAL Postgres (migrations 013 to 017): the list's
// versions, the held submission, the close trigger and the order lines are all SQL, so a fake would
// prove nothing. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const CAT = "66666666-0000-0000-0000-000000000001";
const CAT_B = "66666666-0000-0000-0000-000000000002";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const MOMO_L = "55555555-1111-0000-0000-000000000011";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";
const OTHER = "44444444-1111-0000-0000-000000000009";
const OTHER_R = "55555555-1111-0000-0000-000000000009";

suite("shared list and first order (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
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
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T1')`, [T1, BIZ_A]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $3, 'Food'), ($2, $4, 'Other')`, [CAT, CAT_B, BIZ_A, BIZ_B]);
    await db.query(
      `INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $4, 'Pork Momo'), ($2, $4, 'Suja'), ($3, $5, 'Foreign Dish')`,
      [MOMO, TEA, OTHER, CAT, CAT_B],
    );
    await db.query(
      `INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES
         ($1, $4, 'Regular', 100), ($2, $5, 'Cup', 40), ($3, $6, 'Regular', 70), ($7, $4, 'Large', 150)`,
      [MOMO_R, TEA_R, OTHER_R, MOMO, TEA, OTHER, MOMO_L],
    );
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const owner = { businessId: BIZ_A, userId: USER_A };
  const captainStarts = async (nickname = "Pema") => {
    const r = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname });
    if (!r.ok) throw new Error(r.reason);
    return r;
  };
  async function guestJoins(captainToken: string, nickname = "Dorji") {
    const j = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname });
    if (!j.ok) throw new Error(j.reason);
    const d = await sessions.decideJoinRequest({ requestId: j.requestId, decision: "allow", by: { kind: "guest", cookieToken: captainToken } });
    if (!d.ok) throw new Error(d.reason);
    return j;
  }
  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1, note?: string) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity, note });
    if (!r.ok) throw new Error(r.reason);
    return r.rowId;
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));
  const send = (token: string | undefined, rows: Array<{ id: string; version: number }>, key = "req-key-0001") =>
    first.sendFirstOrder({ cookieToken: token, rows, clientRequestId: key });
  async function sentFirstOrder() {
    const captain = await captainStarts();
    await add(captain.token, MOMO, MOMO_R, 2);
    await add(captain.token, TEA, TEA_R, 1);
    const r = await send(captain.token, await rowsOf(captain.token));
    if (!r.ok) throw new Error(r.reason);
    return { captain, request: r };
  }
  // What the owner's Accept sends back: the total on the card in front of them.
  const accept = async (requestId: string, extra: { unpaidTab?: "continue" | "write_off" } = {}) => {
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === requestId);
    return first.decideFirstOrder({ audit: ownerAudit(), requestId, ...owner, decision: "accept", expectedTotal: card?.total ?? 0, ...extra });
  };
  const count = async (table: string) => (await db.query(`SELECT 1 FROM public.${table}`)).rowCount;

  describe("the shared list", () => {
    it("is for admitted members of a live table only", async () => {
      expect(await basket.addToBasket({ cookieToken: undefined, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 })).toEqual({ ok: false, reason: "not_a_member" });
      const captain = await captainStarts();
      const visitor = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Dorji" });
      if (!visitor.ok) throw new Error("setup");
      expect(await basket.addToBasket({ cookieToken: visitor.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 })).toEqual({ ok: false, reason: "not_a_member" });
      expect(await basket.readBasket(visitor.token)).toBeNull();
      expect((await basket.addToBasket({ cookieToken: captain.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 })).ok).toBe(true);
    });

    it("checks quantity, note, the dish, its size and the restaurant", async () => {
      const { token } = await captainStarts();
      const tryAdd = (over: Partial<Parameters<typeof basket.addToBasket>[0]>) =>
        basket.addToBasket({ cookieToken: token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1, ...over });
      expect(await tryAdd({ quantity: 0 })).toEqual({ ok: false, reason: "bad_quantity" });
      expect(await tryAdd({ quantity: 21 })).toEqual({ ok: false, reason: "bad_quantity" });
      expect(await tryAdd({ quantity: 1.5 })).toEqual({ ok: false, reason: "bad_quantity" });
      expect(await tryAdd({ note: "x".repeat(201) })).toEqual({ ok: false, reason: "note_too_long" });
      expect(await tryAdd({ menuItemId: OTHER, sizeId: OTHER_R })).toEqual({ ok: false, reason: "dish_unavailable" }); // another restaurant's dish
      expect(await tryAdd({ sizeId: TEA_R })).toEqual({ ok: false, reason: "dish_unavailable" }); // a size of another dish
      await db.query(`UPDATE public.menu_items SET is_available = false WHERE id = $1`, [TEA]);
      expect(await tryAdd({ menuItemId: TEA, sizeId: TEA_R })).toEqual({ ok: false, reason: "dish_unavailable" }); // sold out
      await db.query(`UPDATE public.menu_items SET is_available = true, is_hidden = true WHERE id = $1`, [TEA]);
      expect(await tryAdd({ menuItemId: TEA, sizeId: TEA_R })).toEqual({ ok: false, reason: "dish_unavailable" }); // hidden by the owner
      await db.query(`UPDATE public.menu_items SET is_hidden = false WHERE id = $1`, [TEA]);
      await db.query(`UPDATE public.menu_categories SET is_active = false WHERE id = $1`, [CAT]);
      expect(await tryAdd({})).toEqual({ ok: false, reason: "dish_unavailable" }); // hidden category
    });

    it("keeps two portions of one dish as two rows and holds at most 30", async () => {
      const { token } = await captainStarts();
      await add(token);
      await add(token);
      expect((await basket.readBasket(token))!.rows).toHaveLength(2);
      for (let i = 0; i < 28; i++) await add(token);
      expect(await basket.addToBasket({ cookieToken: token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 })).toEqual({ ok: false, reason: "list_full" });
    });

    it("shows names only to people at the table, the total from today's menu, and who added what", async () => {
      const captain = await captainStarts("Pema");
      const dorji = await guestJoins(captain.token, "Dorji");
      await add(captain.token, MOMO, MOMO_R, 2); // 200
      await add(dorji.token, TEA, TEA_R, 1); // 40
      const view = (await basket.readBasket(dorji.token))!;
      expect(view.rows.map((r) => [r.itemName, r.addedBy.nickname, r.addedBy.guestNumber, r.mine])).toEqual([
        ["Pork Momo", "Pema", 1, false],
        ["Suja", "Dorji", 2, true],
      ]);
      expect(view.subtotal).toBe(240);
      expect(view.total).toBeCloseTo(240 * 1.15, 5); // 5% tax and 10% service
      await db.query(`UPDATE public.menu_item_sizes SET price = 120 WHERE id = $1`, [MOMO_R]);
      expect((await basket.readBasket(captain.token))!.subtotal).toBe(280);
    });

    it("lets a member change or remove their own rows and the captain any row; a version moves on every change", async () => {
      const captain = await captainStarts();
      const dorji = await guestJoins(captain.token, "Dorji");
      const karma = await guestJoins(captain.token, "Karma");
      const dorjiRow = await add(dorji.token);
      const before = (await basket.readBasket(captain.token))!.rows[0].version;

      expect(await basket.updateBasketRow({ cookieToken: karma.token, rowId: dorjiRow, quantity: 5 })).toEqual({ ok: false, reason: "not_allowed" });
      expect(await basket.removeBasketRow({ cookieToken: karma.token, rowId: dorjiRow })).toEqual({ ok: false, reason: "not_allowed" });
      const changed = await basket.updateBasketRow({ cookieToken: dorji.token, rowId: dorjiRow, quantity: 3, note: "no onions" });
      expect(changed).toEqual({ ok: true, version: before + 1, quantity: 3, removed: false });
      const byCaptain = await basket.updateBasketRow({ cookieToken: captain.token, rowId: dorjiRow, quantity: 4 });
      expect(byCaptain).toEqual({ ok: true, version: before + 2, quantity: 4, removed: false });
      const row = (await basket.readBasket(captain.token))!.rows[0];
      expect([row.quantity, row.note]).toEqual([4, "no onions"]);
      expect(await basket.removeBasketRow({ cookieToken: captain.token, rowId: dorjiRow })).toEqual({ ok: true });
      expect((await basket.readBasket(captain.token))!.rows).toHaveLength(0);
    });
  });

  describe("sending the first order", () => {
    it("anyone at the table may send it (plan next-party 3.9, D20), and it needs a list", async () => {
      const captain = await captainStarts();
      const dorji = await guestJoins(captain.token);
      const row = await add(captain.token);
      // Dorji sends it, Pema's dish included: the table is never stuck waiting for the person who started it
      const byGuest = await send(dorji.token, [{ id: row, version: 1 }]);
      expect(byGuest.ok).toBe(true);
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("awaiting_staff");
      expect(await send(captain.token, [])).toEqual({ ok: false, reason: "nothing_to_send" });
      expect(await send(captain.token, [{ id: row, version: 1 }], "short")).toEqual({ ok: false, reason: "bad_request_id" });
      expect(await send(undefined, [{ id: row, version: 1 }])).toEqual({ ok: false, reason: "not_a_member" });
    });

    it("holds the order for the owner: the list is consumed and locked, and nothing reaches staff or the stations", async () => {
      const { captain, request } = await sentFirstOrder();
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("awaiting_staff");
      expect((await db.query(`SELECT status, order_id, source FROM public.order_submissions`)).rows).toEqual([{ status: "held", order_id: null, source: "customer" }]);
      expect((await db.query(`SELECT kind, status FROM public.table_access_requests WHERE id = $1`, [request.requestId])).rows[0]).toEqual({ kind: "first_order", status: "pending" });
      expect(await count("orders")).toBe(0);
      expect(await count("order_items")).toBe(0);
      expect(await orders.readStationQueue(BIZ_A, "kitchen")).toEqual([]);
      expect(await sessions.readStaffSessions(BIZ_A)).toEqual([expect.objectContaining({ status: "awaiting_staff" })]);

      const view = (await basket.readBasket(captain.token))!;
      expect(view).toMatchObject({ locked: true, rows: [] });
      // the list stays open (the held order is apart from it): a dish added now waits for the owner's answer to be sent
      expect((await basket.addToBasket({ cookieToken: captain.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 })).ok).toBe(true);
      // a friend can still ask to join while the order waits
      expect((await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Karma" })).ok).toBe(true);
    });

    it("refuses stale, partly sent and unavailable lists, and saves nothing", async () => {
      const captain = await captainStarts();
      const a = await add(captain.token, MOMO, MOMO_R, 1);
      const b = await add(captain.token, TEA, TEA_R, 1);
      await basket.updateBasketRow({ cookieToken: captain.token, rowId: a, quantity: 2 }); // version 2
      expect(await send(captain.token, [{ id: a, version: 1 }, { id: b, version: 1 }])).toEqual({ ok: false, reason: "list_changed" });
      expect(await send(captain.token, [{ id: a, version: 2 }, { id: "99999999-9999-9999-9999-999999999999", version: 1 }])).toEqual({ ok: false, reason: "list_changed" });

      await db.query(`UPDATE public.menu_items SET is_available = false WHERE id = $1`, [TEA]);
      const bad = await send(captain.token, [{ id: a, version: 2 }, { id: b, version: 1 }]);
      expect(bad).toEqual({ ok: false, reason: "bad_lines", badLines: [{ rowId: b, reason: "unavailable" }] });

      expect(await count("order_submissions")).toBe(0);
      expect((await db.query(`SELECT 1 FROM public.basket_items WHERE consumed_by_submission_id IS NOT NULL`)).rowCount).toBe(0);
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("draft");
    });

    it("gives a retry of the same request the first answer, and refuses the same key for other content", async () => {
      const captain = await captainStarts();
      const a = await add(captain.token);
      const b = await add(captain.token, TEA, TEA_R);
      const firstSend = await send(captain.token, [{ id: a, version: 1 }], "same-key-001");
      const retry = await send(captain.token, [{ id: a, version: 1 }], "same-key-001");
      if (!firstSend.ok || !retry.ok) throw new Error("send");
      expect(retry).toMatchObject({ replayed: true, requestId: firstSend.requestId, submissionId: firstSend.submissionId });
      expect(await send(captain.token, [{ id: b, version: 1 }], "same-key-001")).toEqual({ ok: false, reason: "key_reused" });
      expect(await count("order_submissions")).toBe(1);
      expect(await count("table_access_requests")).toBe(1);
    });

    it("is consumed once: a second send of the same rows is told they were already sent", async () => {
      const captain = await captainStarts();
      const a = await add(captain.token);
      await db.query(`UPDATE public.basket_items SET consumed_by_submission_id = gen_random_uuid(), consumed_at = now()`);
      expect(await send(captain.token, [{ id: a, version: 1 }], "other-key-01")).toEqual({ ok: false, reason: "already_sent" });
    });

    it("shows the owner the dishes and the total and no names", async () => {
      const { request } = await sentFirstOrder();
      const cards = await first.listFirstOrderCards(BIZ_A);
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({ request_id: request.requestId, table_number: "T1", unpaid_tab_total: null });
      expect(cards[0].lines.map((l) => [l.item_name, l.quantity])).toEqual([["Pork Momo", 2], ["Suja", 1]]);
      expect(cards[0].total).toBeCloseTo(240 * 1.15, 5);
      expect(JSON.stringify(cards)).not.toMatch(/Pema/);
      expect(await first.listFirstOrderCards(BIZ_B)).toEqual([]);
    });

    it("returns to a draft when nobody answers: the list unlocks, a stale send is refused, a fresh one works", async () => {
      const { captain, request } = await sentFirstOrder();
      const oldVersions = (await db.query(`SELECT id, version FROM public.basket_items ORDER BY created_at`)).rows;
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second'`);

      const view = await sessions.readMemberView(captain.token);
      expect(view).toMatchObject({ state: "member", status: "draft" });
      const unlocked = (await basket.readBasket(captain.token))!;
      expect(unlocked.locked).toBe(false);
      expect(unlocked.rows).toHaveLength(2);
      expect(unlocked.rows.map((r) => r.version)).toEqual(oldVersions.map((r) => r.version + 1));
      expect((await db.query(`SELECT status FROM public.table_access_requests`)).rows[0].status).toBe("expired");
      expect((await db.query(`SELECT status FROM public.order_submissions`)).rows[0].status).toBe("cancelled");
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: 0 })).toEqual({ ok: false, reason: "expired" });

      expect(await send(captain.token, oldVersions.map((r) => ({ id: r.id, version: r.version })), "stale-key-01")).toEqual({ ok: false, reason: "list_changed" });
      expect((await send(captain.token, await rowsOf(captain.token), "fresh-key-01")).ok).toBe(true);
    });

    it("returns to a draft even when the sweep marked the request expired before anyone read the table", async () => {
      const { captain } = await sentFirstOrder();
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second'`);
      // the housekeeping sweep gets there first: the request is expired, the group still awaiting_staff
      await sessions.sweepExpiredSessions();
      expect((await db.query(`SELECT status FROM public.table_access_requests`)).rows[0].status).toBe("expired");
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("awaiting_staff");

      expect(await sessions.readMemberView(captain.token)).toMatchObject({ state: "member", status: "draft" });
      const unlocked = (await basket.readBasket(captain.token))!;
      expect(unlocked.locked).toBe(false);
      expect(unlocked.rows).toHaveLength(2);
      expect((await db.query(`SELECT status FROM public.order_submissions`)).rows[0].status).toBe("cancelled");
      expect((await send(captain.token, await rowsOf(captain.token), "fresh-key-02")).ok).toBe(true);
    });
  });

  describe("the owner's Accept", () => {
    it("opens the table and puts the lines in the order, with who added each and the station", async () => {
      const captain = await captainStarts("Pema");
      const dorji = await guestJoins(captain.token, "Dorji");
      await add(captain.token, MOMO, MOMO_R, 2); // 200
      await add(dorji.token, TEA, TEA_R, 1); // 40
      const sent = await send(captain.token, await rowsOf(captain.token));
      if (!sent.ok) throw new Error("send");

      const accepted = await accept(sent.requestId);
      expect(accepted).toMatchObject({ ok: true, decision: "accept" });

      const order = (await db.query(`SELECT id, payment_status, subtotal, total FROM public.orders`)).rows;
      expect(order).toHaveLength(1);
      expect(Number(order[0].subtotal)).toBe(240);
      expect(Number(order[0].total)).toBeCloseTo(240 * 1.15, 5);
      const lines = (await db.query(`SELECT item_name, status, station, added_by_device_id FROM public.order_items ORDER BY seq`)).rows;
      expect(lines.map((l) => [l.item_name, l.status, l.station])).toEqual([["Pork Momo", "pending", "kitchen"], ["Suja", "pending", "kitchen"]]);
      expect(lines.map((l) => l.added_by_device_id)).toEqual([captain.deviceId, dorji.deviceId]);
      expect((await db.query(`SELECT status, order_id FROM public.order_submissions`)).rows[0]).toMatchObject({ status: "accepted", order_id: order[0].id });
      expect((await db.query(`SELECT status FROM public.table_access_requests WHERE kind = 'first_order'`)).rows[0].status).toBe("approved");
      const session = (await db.query(`SELECT status, first_sent_at FROM public.table_sessions`)).rows[0];
      expect(session.status).toBe("open");
      expect(session.first_sent_at).not.toBeNull();

      expect((await orders.readStationQueue(BIZ_A, "kitchen"))[0].lines.map((l) => l.item_name)).toEqual(["Pork Momo", "Suja"]);
      expect((await basket.readBasket(captain.token))!.rows).toEqual([]);
      expect(await sessions.readStaffSessions(BIZ_A)).toEqual([expect.objectContaining({ status: "open", guest_numbers: [1, 2] })]);
      expect(await first.listFirstOrderCards(BIZ_A)).toEqual([]);
      // the owner's decision is in the activity log: which table and what was decided, and none of the guests' names
      const logged = (await db.query(`SELECT * FROM public.audit_log WHERE action = 'session.first-order.decide'`)).rows;
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ actor_id: USER_A, business_id: BIZ_A, target_type: "table", detail: { decision: "accepted" } });
      expect(JSON.stringify(logged[0])).not.toMatch(/Pema|Dorji/);
    });

    it("is answered once, by this restaurant's owner, and not after it expired", async () => {
      const { request } = await sentFirstOrder();
      const mark = (await db.query(`SELECT coalesce(max(id), 0)::int AS id FROM public.audit_log`)).rows[0].id as number;
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, businessId: BIZ_B, userId: USER_B, decision: "accept", expectedTotal: 0 })).toEqual({ ok: false, reason: "not_found" });
      expect((await accept(request.requestId)).ok).toBe(true);
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: 0 })).toEqual({ ok: false, reason: "already_answered" });
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "decline" })).toEqual({ ok: false, reason: "already_answered" });
      expect(await count("orders")).toBe(1);
      // one decision, one record: the refused repeats and the other restaurant's try wrote nothing
      expect((await db.query(`SELECT 1 FROM public.audit_log WHERE action = 'session.first-order.decide' AND id > $1`, [mark])).rowCount).toBe(1);
    });

    it("does not add to an unpaid tab unless the owner chooses to continue it", async () => {
      const staff = await orders.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate: 5, serviceChargeRate: 10, specialNote: null,
        clientRequestId: "staff-key-0001",
        lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 3 }],
      });
      if (!staff.ok) throw new Error("staff order");
      const { request } = await sentFirstOrder();

      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect(card.unpaid_tab_total).toBeCloseTo(120 * 1.15, 5);

      const refused = await accept(request.requestId);
      expect(refused).toMatchObject({ ok: false, reason: "unpaid_tab" });
      expect(await count("order_items")).toBe(1);
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("awaiting_staff");
      expect((await db.query(`SELECT status FROM public.table_access_requests WHERE kind = 'first_order'`)).rows[0].status).toBe("pending");

      const carried = await accept(request.requestId, { unpaidTab: "continue" });
      expect(carried).toMatchObject({ ok: true, orderId: staff.order.id });
      expect(await count("orders")).toBe(1);
      expect(await count("order_items")).toBe(3);
      expect(Number((await db.query(`SELECT subtotal FROM public.orders`)).rows[0].subtotal)).toBe(120 + 240);
    });

    const staffTabAt = async (gstRate: number, serviceChargeRate: number) => {
      const staff = await orders.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate, serviceChargeRate, specialNote: null,
        clientRequestId: "staff-key-0009",
        lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 3 }],
      });
      if (!staff.ok) throw new Error("staff order"); // a tab opened at these rates; the restaurant is now at 5% and 10%
      return staff;
    };
    const orderTotal = async () => Number((await db.query(`SELECT total FROM public.orders`)).rows[0].total);

    it("continuing a CHEAPER tab: the card shows both totals, Accept takes either, and the bill is the tab-rate one", async () => {
      const staff = await staffTabAt(0, 0);
      const { request } = await sentFirstOrder();
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      const subtotal = card.lines.reduce((sum, l) => sum + l.unit_price * l.quantity, 0);
      expect(card.total).toBe(basket.totalWithCharges(subtotal, 5, 10)); // a fresh order or a write-off
      expect(card.total_if_continued).toBe(basket.totalWithCharges(subtotal, 0, 0)); // the tab's dishes at the tab's rates
      expect(card.total_if_continued).toBeLessThan(card.total);

      // a number that is neither is refused, and told the real one
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", unpaidTab: "continue", expectedTotal: card.total + 1 }))
        .toEqual({ ok: false, reason: "price_changed", newTotal: card.total_if_continued });
      // the card's main total is still accepted (the customer is charged less than the owner saw) ...
      const before = await orderTotal();
      const done = await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", unpaidTab: "continue", expectedTotal: card.total });
      expect(done).toMatchObject({ ok: true, orderId: staff.order.id });
      // ... and what is billed is the tab-rate total, which is what the card said "if continued"
      expect(Math.round((await orderTotal() - before) * 100) / 100).toBe(card.total_if_continued);
    });

    it("continuing a CHEAPER tab with its own total works too", async () => {
      await staffTabAt(0, 0);
      const { request } = await sentFirstOrder();
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", unpaidTab: "continue", expectedTotal: card.total_if_continued! })).toMatchObject({ ok: true });
    });

    it("continuing a DEARER tab: the card's main total is refused, because the customer would be charged more than the owner saw", async () => {
      const staff = await staffTabAt(10, 20);
      const { request } = await sentFirstOrder();
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect(card.total_if_continued).toBeGreaterThan(card.total);
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", unpaidTab: "continue", expectedTotal: card.total }))
        .toEqual({ ok: false, reason: "price_changed", newTotal: card.total_if_continued });
      expect(await count("order_items")).toBe(1); // nothing was placed
      const before = await orderTotal();
      const done = await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", unpaidTab: "continue", expectedTotal: card.total_if_continued! });
      expect(done).toMatchObject({ ok: true, orderId: staff.order.id });
      expect(Math.round((await orderTotal() - before) * 100) / 100).toBe(card.total_if_continued);
    });

    it("a write-off, or no tab, is priced at the restaurant's rates and must match the card's main total exactly", async () => {
      await staffTabAt(0, 0);
      const { request } = await sentFirstOrder();
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", unpaidTab: "write_off", expectedTotal: card.total_if_continued! }))
        .toMatchObject({ ok: false, reason: "price_changed", newTotal: card.total });
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", unpaidTab: "write_off", expectedTotal: card.total })).toMatchObject({ ok: true });
    });

    it("a card without an unpaid tab has no 'if continued' total", async () => {
      await sentFirstOrder();
      expect((await first.listFirstOrderCards(BIZ_A))[0].total_if_continued).toBeNull();
    });

    it("names a dish that sold out meanwhile and changes nothing", async () => {
      const { request } = await sentFirstOrder();
      await db.query(`UPDATE public.menu_items SET is_available = false WHERE id = $1`, [TEA]);
      const result = await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: 0 });
      expect(result).toEqual({ ok: false, reason: "dishes_unavailable", unavailable: ["Suja"] });
      expect(await count("orders")).toBe(0);
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("awaiting_staff");
    });

    it("names a dish the owner hid meanwhile and changes nothing", async () => {
      const { request } = await sentFirstOrder();
      await db.query(`UPDATE public.menu_items SET is_hidden = true WHERE id = $1`, [TEA]);
      const result = await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: 0 });
      expect(result).toEqual({ ok: false, reason: "dishes_unavailable", unavailable: ["Suja"] });
      expect(await count("orders")).toBe(0);
    });
  });

  describe("review fixes", () => {
    it("does not report 'sent' for a withdrawn order: after expiry the same key is refused, a new key works", async () => {
      const captain = await captainStarts();
      await add(captain.token);
      const rows = await rowsOf(captain.token);
      const sent = await send(captain.token, rows, "withdrawn-key-1");
      expect(sent.ok).toBe(true);
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second'`);
      await sessions.readMemberView(captain.token); // the session is a draft again, the rows are back

      // the phone retries the old send with the same key: it is told the order was withdrawn, not "sent"
      expect(await send(captain.token, rows, "withdrawn-key-1")).toEqual({ ok: false, reason: "request_withdrawn" });
      const fresh = await rowsOf(captain.token);
      expect(fresh[0].version).toBe(rows[0].version + 1);
      const again = await send(captain.token, fresh, "withdrawn-key-2");
      expect(again.ok && !again.replayed).toBe(true);
    });

    // Migration 044: a table can hold several bills, so a staff order created at the same moment is no conflict. Accept
    // finds no bill at the table, starts the group's own, and the staff order is a second bill beside it.
    it("a staff order created at the same moment is a second bill, not a conflict and not a crash", async () => {
      const { request } = await sentFirstOrder();
      const card = (await first.listFirstOrderCards(BIZ_A))[0];

      const staff = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await staff.connect();
      try {
        await staff.query("BEGIN");
        await staff.query(
          `INSERT INTO public.orders (business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
           VALUES ($1, $2, '[]'::jsonb, 0, 0, 0, 77, 'pending')`,
          [BIZ_A, T1],
        );
        const answered = await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.total });
        expect(answered.ok).toBe(true);
        await staff.query("COMMIT");
      } finally {
        await staff.end();
      }
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("open");
      expect(await count("orders")).toBe(2);
      expect((await db.query(`SELECT status FROM public.table_access_requests WHERE kind = 'first_order'`)).rows[0].status).toBe("approved");
    });

    it("refuses Accept when prices moved since the card, and accepts the new total once the owner has seen it", async () => {
      const { request } = await sentFirstOrder();
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      await db.query(`UPDATE public.menu_item_sizes SET price = 120 WHERE id = $1`, [MOMO_R]);

      const stale = await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.total });
      expect(stale).toMatchObject({ ok: false, reason: "price_changed" });
      expect((stale as { newTotal: number }).newTotal).toBeCloseTo(280 * 1.15, 5);
      expect(await count("orders")).toBe(0);

      const refreshed = (await first.listFirstOrderCards(BIZ_A))[0];
      expect(refreshed.total).toBeCloseTo(280 * 1.15, 5);
      expect((await accept(request.requestId)).ok).toBe(true);
      expect(Number((await db.query(`SELECT subtotal FROM public.orders`)).rows[0].subtotal)).toBe(280);
    });

    it("an Accept with a total that is not the card's is refused", async () => {
      const { request } = await sentFirstOrder();
      const result = await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: 1 });
      expect(result).toMatchObject({ ok: false, reason: "price_changed" });
    });

    it("the owner's answers at the exact second of expiry do not deadlock with the read that settles it", async () => {
      const { captain, request } = await sentFirstOrder();
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() + interval '300 milliseconds'`);
      await new Promise((r) => setTimeout(r, 280));
      const results = await Promise.all([
        accept(request.requestId),
        sessions.readMemberView(captain.token),
        first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "decline" }),
        sessions.readMemberView(captain.token),
      ]);
      expect(results).toHaveLength(4); // all four settled: none was aborted with a deadlock error
    });
  });

  describe("the owner's Decline (plan next-party 3.5)", () => {
    it("gives the group its list back as a draft: same captain and members, rows unlocked with a new version, no phone blocked", async () => {
      const { captain, request } = await sentFirstOrder();
      const friend = await guestJoins(captain.token);
      expect((await basket.readBasket(captain.token))!).toMatchObject({ locked: true, rows: [] }); // held while the owner decides

      const declined = await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "decline" });
      expect(declined).toEqual({ ok: true, decision: "decline" });
      expect(await count("orders")).toBe(0);
      expect(await first.listFirstOrderCards(BIZ_A)).toEqual([]);

      expect((await db.query(`SELECT status, close_reason FROM public.table_sessions`)).rows).toEqual([{ status: "draft", close_reason: null }]);
      expect((await db.query(`SELECT status FROM public.table_access_requests WHERE id = $1`, [request.requestId])).rows[0].status).toBe("declined");
      expect((await db.query(`SELECT status FROM public.order_submissions WHERE id = $1`, [request.submissionId])).rows[0].status).toBe("rejected");
      expect((await db.query(`SELECT 1 FROM public.table_session_devices WHERE blocked_until IS NOT NULL`)).rowCount).toBe(0);

      const list = (await basket.readBasket(captain.token))!;
      expect(list.locked).toBe(false);
      expect(list.rows).toHaveLength(2);
      expect(list.rows.every((r) => r.version === 2)).toBe(true);

      // every phone at the table is told why, and stays at the table
      expect(await sessions.readMemberView(captain.token)).toMatchObject({ state: "member", status: "draft", you: { isCaptain: true }, lastFirstOrder: "declined" });
      expect(await sessions.readMemberView(friend.token)).toMatchObject({ state: "member", status: "draft", you: { isCaptain: false }, lastFirstOrder: "declined" });
      expect(await add(captain.token, MOMO, MOMO_L, 1)).toBeTruthy(); // and the list takes new dishes
    });

    it("an old Send of the declined rows is refused; the rows sent again are a new first order, and the note goes", async () => {
      const { captain, request } = await sentFirstOrder();
      await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "decline" });
      // the first send's key, with what it named: withdrawn, not replayed as "sent"
      const back = await rowsOf(captain.token);
      expect(await send(captain.token, back.map((r) => ({ ...r, version: 1 })), "req-key-0002")).toEqual({ ok: false, reason: "list_changed" });
      expect(await send(captain.token, back, "req-key-0001")).toEqual({ ok: false, reason: "request_withdrawn" });

      const again = await send(captain.token, back, "req-key-0003");
      expect(again.ok).toBe(true);
      expect(await sessions.readMemberView(captain.token)).toMatchObject({ status: "awaiting_staff", lastFirstOrder: null });
      expect((await first.listFirstOrderCards(BIZ_A)).map((c) => c.request_id)).toEqual([(again as { requestId: string }).requestId]);
    });

    it("a second and a third decline behave the same, and the group can still be accepted after them", async () => {
      const { captain, request } = await sentFirstOrder();
      let requestId = request.requestId;
      for (const key of ["req-key-0002", "req-key-0003"]) {
        expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId, ...owner, decision: "decline" })).toEqual({ ok: true, decision: "decline" });
        const r = await send(captain.token, await rowsOf(captain.token), key);
        if (!r.ok) throw new Error(r.reason);
        requestId = r.requestId;
      }
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId, ...owner, decision: "decline" })).toEqual({ ok: true, decision: "decline" });
      expect((await db.query(`SELECT 1 FROM public.table_session_devices WHERE blocked_until IS NOT NULL`)).rowCount).toBe(0);
      const last = await send(captain.token, await rowsOf(captain.token), "req-key-0004");
      if (!last.ok) throw new Error(last.reason);
      expect((await accept(last.requestId)).ok).toBe(true);
      expect(await sessions.readMemberView(captain.token)).toMatchObject({ status: "open" });
    });

    it("says why a draft is a draft again: declined or ran out, and nothing for a fresh draft", async () => {
      const captain = await captainStarts();
      expect(await sessions.readMemberView(captain.token)).toMatchObject({ status: "draft", lastFirstOrder: null });
      await add(captain.token);
      const r = await send(captain.token, await rowsOf(captain.token));
      if (!r.ok) throw new Error(r.reason);
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second'`);
      expect(await sessions.readMemberView(captain.token)).toMatchObject({ status: "draft", lastFirstOrder: "expired" });
    });

    it("undo_decline from an owner screen of the previous build is told it was already answered, and changes nothing", async () => {
      const { captain, request } = await sentFirstOrder();
      await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "decline" });
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "undo_decline" })).toEqual({ ok: false, reason: "already_answered" });
      expect(await sessions.readMemberView(captain.token)).toMatchObject({ status: "draft", lastFirstOrder: "declined" });
      expect(await first.listFirstOrderCards(BIZ_A)).toEqual([]);
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: 1 })).toEqual({ ok: false, reason: "already_answered" });
    });

    it("a session the previous build declined (still awaiting, request declined) closes once its undo window passed", async () => {
      const { captain, request } = await sentFirstOrder();
      // what the previous build left behind: the request declined, the session still waiting
      await db.query(`UPDATE public.table_access_requests SET status = 'declined', decided_at = now() - interval '11 seconds' WHERE id = $1`, [request.requestId]);
      expect(await sessions.readMemberView(captain.token)).toEqual({ state: "none" });
      expect((await db.query(`SELECT status, close_reason FROM public.table_sessions`)).rows[0]).toEqual({ status: "closed", close_reason: "declined" });
    });
  });

  describe("dishes to take away (migration 062)", () => {
    beforeEach(() => {
      process.env.TAKEAWAY_ENABLED = "true";
    });
    afterEach(() => {
      delete process.env.TAKEAWAY_ENABLED;
    });
    const addToGo = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1) => {
      const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity, toGo: true });
      if (!r.ok) throw new Error(r.reason);
      return r.rowId;
    };

    it("is refused while takeaway is off, and a dish eaten here is not affected", async () => {
      const { token } = await captainStarts();
      delete process.env.TAKEAWAY_ENABLED;
      expect(await basket.addToBasket({ cookieToken: token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1, toGo: true })).toEqual({ ok: false, reason: "takeaway_off" });
      expect(await count("basket_items")).toBe(0);
      expect((await basket.addToBasket({ cookieToken: token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1, toGo: false })).ok).toBe(true);
      expect((await basket.addToBasket({ cookieToken: token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 })).ok).toBe(true);
    });

    it("a dish already on the list is marked to go and unmarked, and the mark reaches the order's line", async () => {
      const captain = await captainStarts();
      const row = await add(captain.token, MOMO, MOMO_R, 1);
      const before = (await basket.readBasket(captain.token))!.rows[0];
      expect(before.toGo).toBeUndefined();

      const on = await basket.updateBasketRow({ cookieToken: captain.token, rowId: row, toGo: true });
      expect(on).toMatchObject({ ok: true, quantity: 1, removed: false });
      const marked = (await basket.readBasket(captain.token))!.rows[0];
      expect(marked.toGo).toBe(true);
      expect(marked.version).toBeGreaterThan(before.version); // a send that reviewed the old row is refused

      const off = await basket.updateBasketRow({ cookieToken: captain.token, rowId: row, toGo: false });
      expect(off).toMatchObject({ ok: true });
      expect((await basket.readBasket(captain.token))!.rows[0].toGo).toBeUndefined();

      await basket.updateBasketRow({ cookieToken: captain.token, rowId: row, toGo: true });
      const sent = await send(captain.token, await rowsOf(captain.token));
      if (!sent.ok) throw new Error(sent.reason);
      expect(await accept(sent.requestId)).toMatchObject({ ok: true });
      expect((await db.query(`SELECT quantity, to_go FROM public.order_items ORDER BY seq`)).rows).toEqual([{ quantity: 1, to_go: true }]);
    });

    it("marking a row is refused while takeaway is off, taking the mark off is not, and nothing else about the row changes", async () => {
      const { token } = await captainStarts();
      const row = await addToGo(token, MOMO, MOMO_R, 2);
      delete process.env.TAKEAWAY_ENABLED;
      const eaten = await add(token, MOMO, MOMO_R, 1);
      const version = (await basket.readBasket(token))!.rows.find((r) => r.id === eaten)!.version;
      expect(await basket.updateBasketRow({ cookieToken: token, rowId: eaten, toGo: true })).toEqual({ ok: false, reason: "takeaway_off" });
      const unchanged = (await basket.readBasket(token))!.rows.find((r) => r.id === eaten)!;
      expect([unchanged.toGo, unchanged.version]).toEqual([undefined, version]);
      expect(await basket.updateBasketRow({ cookieToken: token, rowId: row, toGo: false })).toMatchObject({ ok: true, quantity: 2 });
      expect((await basket.readBasket(token))!.rows.find((r) => r.id === row)!.toGo).toBeUndefined();
    });

    it("only the guest who added a row, or the captain, can mark it", async () => {
      const captain = await captainStarts();
      const row = await add(captain.token, MOMO, MOMO_R, 1);
      const other = await guestJoins(captain.token, "Karma");
      expect(await basket.updateBasketRow({ cookieToken: other.token, rowId: row, toGo: true })).toEqual({ ok: false, reason: "not_allowed" });
    });

    it("moves some pieces of a row to go: they join the same dish on that side, so the list never shows two identical rows", async () => {
      const { token } = await captainStarts();
      const row = await add(token, MOMO, MOMO_R, 3);
      const shape = async () => (await basket.readBasket(token))!.rows.map((r) => [r.quantity, r.toGo]);
      const versionBefore = (await basket.readBasket(token))!.rows[0].version;

      // one piece of three: the row keeps two, a row of its own takes the one, right after it
      expect(await basket.moveRowPieces({ cookieToken: token, rowId: row, toGo: true, pieces: 1 })).toMatchObject({ ok: true });
      expect(await shape()).toEqual([[2, undefined], [1, true]]);
      expect((await basket.readBasket(token))!.rows[0].version).toBeGreaterThan(versionBefore); // a send that reviewed the old row is refused

      // another piece joins the one already going
      await basket.moveRowPieces({ cookieToken: token, rowId: row, toGo: true, pieces: 1 });
      expect(await shape()).toEqual([[1, undefined], [2, true]]);

      // the last piece joins too, and the row it left is gone
      await basket.moveRowPieces({ cookieToken: token, rowId: row, toGo: true, pieces: 1 });
      expect(await shape()).toEqual([[3, true]]);

      // all of a row moving with nothing to join just changes its mark
      const going = (await basket.readBasket(token))!.rows[0].id;
      await basket.moveRowPieces({ cookieToken: token, rowId: going, toGo: false, pieces: 3 });
      expect(await shape()).toEqual([[3, undefined]]);
      expect((await basket.readBasket(token))!.rows[0].id).toBe(going);
      expect(await count("basket_items")).toBe(1);
    });

    it("moving pieces is refused for more than the row has, for a guest who is not allowed, and to go while takeaway is off", async () => {
      const captain = await captainStarts();
      const row = await add(captain.token, MOMO, MOMO_R, 2);
      expect(await basket.moveRowPieces({ cookieToken: captain.token, rowId: row, toGo: true, pieces: 3 })).toEqual({ ok: false, reason: "bad_quantity" });
      expect(await basket.moveRowPieces({ cookieToken: captain.token, rowId: row, toGo: true, pieces: 0 })).toEqual({ ok: false, reason: "bad_quantity" });
      const other = await guestJoins(captain.token, "Karma");
      expect(await basket.moveRowPieces({ cookieToken: other.token, rowId: row, toGo: true, pieces: 1 })).toEqual({ ok: false, reason: "not_allowed" });
      await basket.moveRowPieces({ cookieToken: captain.token, rowId: row, toGo: true, pieces: 1 });
      delete process.env.TAKEAWAY_ENABLED;
      expect(await basket.moveRowPieces({ cookieToken: captain.token, rowId: row, toGo: true, pieces: 1 })).toEqual({ ok: false, reason: "takeaway_off" });
      // taking pieces off the takeaway row is always allowed
      const going = (await basket.readBasket(captain.token))!.rows.find((r) => r.toGo)!.id;
      expect(await basket.moveRowPieces({ cookieToken: captain.token, rowId: going, toGo: false, pieces: 1 })).toMatchObject({ ok: true });
      expect((await basket.readBasket(captain.token))!.rows.map((r) => [r.quantity, r.toGo])).toEqual([[2, undefined]]);
    });

    it("is a row of its own on the shared list, marked, beside the same dish eaten here", async () => {
      const { token } = await captainStarts();
      await add(token, MOMO, MOMO_R, 1);
      await addToGo(token, MOMO, MOMO_R, 2);
      const rows = (await basket.readBasket(token))!.rows;
      expect(rows.map((r) => [r.quantity, r.toGo])).toEqual([[1, undefined], [2, true]]);
    });

    it("reaches the owner's card, the order's line, the station and the guest's own view", async () => {
      const captain = await captainStarts();
      await add(captain.token, MOMO, MOMO_R, 1);
      await addToGo(captain.token, MOMO, MOMO_R, 1);
      const sent = await send(captain.token, await rowsOf(captain.token));
      if (!sent.ok) throw new Error(sent.reason);
      const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
      expect(card.lines.map((l) => l.to_go)).toEqual([undefined, true]);
      // waiting for the owner, the guest already sees which dish is to go
      const tableOrder = await import("@/lib/sessions/table-order");
      expect((await tableOrder.readTableOrder(captain.token))!.rounds[0].lines.map((l) => l.toGo)).toEqual([undefined, true]);

      expect(await accept(sent.requestId)).toMatchObject({ ok: true });
      expect((await db.query(`SELECT quantity, to_go FROM public.order_items ORDER BY seq`)).rows).toEqual([{ quantity: 1, to_go: false }, { quantity: 1, to_go: true }]);
      expect((await orders.readStationQueue(BIZ_A, "kitchen"))[0].lines.map((l) => l.to_go)).toEqual([undefined, true]);
      expect((await tableOrder.readTableOrder(captain.token))!.rounds[0].lines.map((l) => l.toGo)).toEqual([undefined, true]);
    });

    it("keeps the mark when the owner declines and the dish goes back to the list", async () => {
      const captain = await captainStarts();
      await addToGo(captain.token);
      const sent = await send(captain.token, await rowsOf(captain.token));
      if (!sent.ok) throw new Error(sent.reason);
      await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "decline" });
      expect((await basket.readBasket(captain.token))!.rows.map((r) => r.toGo)).toEqual([true]);
    });
  });
});
