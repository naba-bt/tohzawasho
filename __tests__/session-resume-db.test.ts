import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// Resuming a table after the idle lock against a REAL Postgres (migrations 013 to 019): the closed
// session, the tab, the request and the new session are all SQL-backed, so a fake would prove nothing.
// Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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

suite("resume after the idle lock, and giving a name again (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let rounds: typeof import("@/lib/sessions/rounds");
  let resume: typeof import("@/lib/sessions/resume");
  let orders: typeof import("@/lib/orders/service");
  let tabs: typeof import("@/lib/sessions/tab");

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
    resume = await import("@/lib/sessions/resume");
    orders = await import("@/lib/orders/service");
    tabs = await import("@/lib/sessions/tab");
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
  const key = () => `resume-key-${String(++keySeq).padStart(6, "0")}`;
  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity });
    if (!r.ok) throw new Error(r.reason);
    return r.rowId;
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));

  async function openTable() {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
    if (!started.ok) throw new Error(started.reason);
    await add(started.token, MOMO, MOMO_R, 2);
    const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
    if (!sent.ok) throw new Error(sent.reason);
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId);
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card?.total ?? 0 });
    if (!accepted.ok) throw new Error(accepted.reason);
    return { captain: started, orderId: accepted.orderId! };
  }
  async function guest(captainToken: string, nickname = "Dorji") {
    const joined = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname });
    if (!joined.ok) throw new Error(joined.reason);
    const decided = await sessions.decideJoinRequest({ requestId: joined.requestId, decision: "allow", by: { kind: "guest", cookieToken: captainToken } });
    if (!decided.ok) throw new Error(decided.reason);
    return joined;
  }
  // 2 idle hours: the scheduler (or any read) closes the session as 'idle'
  async function idleLock(hoursAgo = 3) {
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - make_interval(hours => $1)`, [hoursAgo]);
    await sessions.sweepExpiredSessions();
  }
  const sessionRows = async () => (await db.query(`SELECT id, status, close_reason, captain_device_id FROM public.table_sessions ORDER BY created_at`)).rows;
  const orderRow = async (id: string) => (await db.query(`SELECT payment_status, total FROM public.orders WHERE id = $1`, [id])).rows[0];
  const requestRow = async (id: string) => (await db.query(`SELECT status, kind FROM public.table_access_requests WHERE id = $1`, [id])).rows[0];
  const namesLeft = async () => (await db.query(`SELECT 1 FROM public.table_session_devices WHERE nickname IS NOT NULL`)).rowCount;
  const ask = async (token: string, nickname = "Pema") => {
    const r = await resume.requestResume({ cookieToken: token, nickname });
    if (!r.ok) throw new Error(r.reason);
    return r;
  };
  const requestName = async (id: string) => (await db.query(`SELECT nickname FROM public.table_access_requests WHERE id = $1`, [id])).rows[0].nickname;
  const tabTotal = async () => Number((await db.query(`SELECT total FROM public.orders WHERE payment_status = 'pending'`)).rows[0].total);

  describe("asking to resume", () => {
    it("the offer names its table, and a phone on another table's menu cannot ask to reopen it", async () => {
      const { captain } = await openTable();
      await idleLock();
      const tableId = (await db.query<{ table_id: string }>(`SELECT table_id FROM public.table_sessions`)).rows[0].table_id;
      expect(await resume.readResumeOffer(captain.token)).toEqual({ state: "can_resume", tableId });
      const elsewhere = "66666666-0000-0000-0000-00000000ffff";
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema", tableId: elsewhere })).toEqual({ ok: false, reason: "wrong_table" });
      expect((await db.query(`SELECT 1 FROM public.table_access_requests WHERE kind = 'resume'`)).rowCount).toBe(0);
      const asked = await resume.requestResume({ cookieToken: captain.token, nickname: "Pema", tableId });
      expect(asked.ok).toBe(true);
      expect(await resume.readResumeOffer(captain.token)).toMatchObject({ state: "waiting", tableId });
    });

    it("a former member of an idle-closed table can ask, and the offer follows the states", async () => {
      const { captain } = await openTable();
      expect(await resume.readResumeOffer(captain.token)).toEqual({ state: "none" }); // still in a live session
      expect(await resume.readResumeOffer(undefined)).toEqual({ state: "none" });
      expect(await resume.readResumeOffer("not-a-cookie")).toEqual({ state: "none" });

      await idleLock();
      expect((await sessionRows())[0]).toMatchObject({ status: "closed", close_reason: "idle" });
      expect(await namesLeft()).toBe(0);
      expect(await sessions.readMemberView(captain.token)).toEqual({ state: "none" }); // the old cookie opens nothing
      expect(await resume.readResumeOffer(captain.token)).toMatchObject({ state: "can_resume" });

      const asked = await ask(captain.token);
      expect(asked.replayed).toBe(false);
      expect(await resume.readResumeOffer(captain.token)).toMatchObject({ state: "waiting", requestId: asked.requestId });
      const again = await ask(captain.token); // one open request per device: asking again returns it
      expect(again).toMatchObject({ requestId: asked.requestId, replayed: true });
      expect(await requestRow(asked.requestId)).toEqual({ status: "pending", kind: "resume" });
      // asking changes nothing: still closed, nothing added to the tab, nothing at the stations
      expect(await sessions.readMemberView(captain.token)).toEqual({ state: "none" });
      expect((await sessionRows())).toHaveLength(1);
      expect((await orders.readStationQueue(BIZ_A, "kitchen")).flatMap((t) => t.lines)).toHaveLength(1);
    });

    it("the owner's card shows the table, the tab and what is on it, and no names", async () => {
      const { captain } = await openTable();
      await guest(captain.token, "Karma");
      await idleLock();
      const asked = await ask(captain.token);
      const cards = await resume.listResumeCards(BIZ_A);
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({
        request_id: asked.requestId, kind: "resume", table_number: "T1", tab_total: await tabTotal(),
        lines: [{ item_name: "Pork Momo", size_name: "Regular", quantity: 2, unit_price: 100 }],
      });
      expect(JSON.stringify(cards)).not.toMatch(/Pema|Karma/);
      expect(await resume.listResumeCards(BIZ_B)).toEqual([]);
    });

    it("an owner close or reset is not an idle lock: no resume", async () => {
      const { captain } = await openTable();
      await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "not_eligible" });
      expect(await resume.readResumeOffer(captain.token)).toEqual({ state: "none" });
    });

    it("payment is not an idle lock either", async () => {
      const { captain, orderId } = await openTable();
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
      expect((await sessionRows())[0].close_reason).toBe("paid");
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "not_eligible" });
    });

    it("a replaced table QR is not an idle lock either", async () => {
      const { captain } = await openTable();
      await db.query(`UPDATE public.restaurant_tables SET public_token = 'replacedtok01' WHERE id = $1`, [T1]);
      expect((await sessionRows())[0].close_reason).toBe("table_replaced");
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "not_eligible" });
    });

    it("a member the captain or owner removed cannot resume, the captain still can", async () => {
      const { captain } = await openTable();
      const joined = await guest(captain.token, "Dorji");
      const sessionId = (await sessionRows())[0].id;
      expect((await sessions.removeMember({ sessionId, guestNumber: joined.guestNumber, by: { kind: "owner", audit: ownerAudit(), ...owner } })).ok).toBe(true);
      await idleLock();
      expect(await resume.requestResume({ cookieToken: joined.token, nickname: "Pema" })).toEqual({ ok: false, reason: "not_eligible" });
      expect(await resume.readResumeOffer(joined.token)).toEqual({ state: "none" });
      expect((await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).ok).toBe(true);
    });

    it("later than 6 hours after the last activity the table is a new party", async () => {
      const { captain } = await openTable();
      await idleLock(7);
      expect(await resume.readResumeOffer(captain.token)).toEqual({ state: "none" });
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "too_late" });
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '5 hours'`);
      expect((await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).ok).toBe(true);
    });

    it("a table that is in use again takes joins, not resumes", async () => {
      const { captain } = await openTable();
      await idleLock();
      const stranger = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "New" });
      expect(stranger.ok).toBe(true); // a new party may start a draft over the old unpaid tab (the owner chooses at Accept)
      expect(await resume.readResumeOffer(captain.token)).toEqual({ state: "none" });
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "session_exists" });
    });

    it("without anything left on the tab there is nothing to resume", async () => {
      const { captain, orderId } = await openTable();
      const lineIds = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1`, [orderId])).rows;
      for (const line of lineIds) {
        const r = await orders.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId, userId: USER_A, role: "restaurant-owner", lineId: line.id, reason: "test" });
        if (!r.ok) throw new Error(r.error);
      }
      await idleLock(); // an empty tab is closed at Nu. 0 with the session
      expect(await orderRow(orderId)).toMatchObject({ payment_status: "written_off" });
      expect(await resume.readResumeOffer(captain.token)).toEqual({ state: "none" });
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "no_tab" });
    });

    it("the kill switches apply, and the per-table limits", async () => {
      const { captain } = await openTable();
      await idleLock();
      await db.query(`UPDATE public.business_settings SET ordering_paused = true WHERE business_id = $1`, [BIZ_A]);
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "not_available" });
      await db.query(`UPDATE public.business_settings SET ordering_paused = false WHERE business_id = $1`, [BIZ_A]);

      const device = (await db.query(`SELECT id FROM public.table_session_devices WHERE role = 'captain'`)).rows[0].id;
      await db.query(
        `INSERT INTO public.table_access_requests (business_id, table_id, session_id, device_id, kind, payload_hash, status, expires_at)
         SELECT $1, $2, s.id, $3, 'join', 'x', 'pending', now() + interval '5 minutes' FROM public.table_sessions s, generate_series(1, 3)`,
        [BIZ_A, T1, device],
      );
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "too_many_requests" });
    });
  });

  describe("the owner's answer", () => {
    async function asked() {
      const t = await openTable();
      const member = await guest(t.captain.token, "Dorji");
      await idleLock();
      const request = await ask(t.captain.token);
      const card = (await resume.listResumeCards(BIZ_A))[0];
      return { ...t, member, request, card };
    }

    it("Accept reopens the table for the requesting phone only: it is the captain, under the name it gave, over the same tab", async () => {
      const { captain, member, request, card, orderId } = await asked();
      const totalBefore = await tabTotal();
      const linesBefore = (await db.query(`SELECT count(*)::int AS n FROM public.order_items`)).rows[0].n;

      const result = await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total });
      expect(result).toMatchObject({ ok: true, decision: "accept" });
      const sessionId = (result as { sessionId: string }).sessionId;
      const resumed = (await db.query(`SELECT * FROM public.audit_log WHERE action = 'session.resume.decide' ORDER BY id DESC LIMIT 1`)).rows[0];
      expect(resumed).toMatchObject({ actor_id: USER_A, business_id: BIZ_A, detail: { decision: "accepted" } });
      expect(JSON.stringify(resumed)).not.toContain("Pema");

      const rows = await sessionRows();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ status: "closed", close_reason: "idle" });
      expect(rows[1]).toMatchObject({ id: sessionId, status: "open", close_reason: null });
      const device = (await db.query(`SELECT session_id, role, nickname, guest_number, verified_by FROM public.table_session_devices WHERE token_hash IS NOT NULL ORDER BY guest_number`)).rows;
      expect(device.filter((d) => d.session_id === sessionId)).toEqual([{ session_id: sessionId, role: "captain", nickname: "Pema", guest_number: 1, verified_by: "owner" }]);
      expect((await sessionRows())[1].captain_device_id).toBeTruthy();
      expect(await requestRow(request.requestId)).toMatchObject({ status: "approved" });

      // the resume added nothing: same tab, same lines, nothing new at the stations
      expect(await tabTotal()).toBe(totalBefore);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.order_items`)).rows[0].n).toBe(linesBefore);
      expect(await orderRow(orderId)).toMatchObject({ payment_status: "pending" });
      expect(await namesLeft()).toBe(1); // only the resumed captain's, under the name it just gave; the old session's are gone
      expect(await requestName(request.requestId)).toBeNull(); // and the request no longer holds it

      // the phone is a member again, the other former member is not
      expect(await sessions.readMemberView(captain.token)).toMatchObject({ state: "member", status: "open", you: { guestNumber: 1, nickname: "Pema", isCaptain: true } });
      expect(await sessions.readMemberView(member.token)).toEqual({ state: "none" });
      expect(await resume.readResumeOffer(member.token)).toEqual({ state: "none" }); // the table is live: it asks to join
      expect((await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Dorji", cookieToken: member.token })).ok).toBe(true);
    });

    it("the resumed captain can send a round under its name, and closing the session clears the name again", async () => {
      const { captain, request, card } = await asked();
      await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total });
      await db.query(`UPDATE public.order_submissions SET created_at = created_at - interval '1 minute'`); // the first order was sent a while ago
      await add(captain.token, TEA, TEA_R, 2);
      const sent = await rounds.sendRound({ cookieToken: captain.token, rows: await rowsOf(captain.token), clientRequestId: key() });
      expect(sent).toMatchObject({ ok: true, status: "placed" });
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '3 hours' WHERE status = 'open'`);
      await sessions.sweepExpiredSessions();
      expect(await namesLeft()).toBe(0);
    });

    it("no 'Nobody at this table?' undo follows a resume: the first order was sent long ago", async () => {
      const { request, card } = await asked();
      await db.query(`UPDATE public.table_sessions SET first_sent_at = now() - interval '3 hours'`); // the table's first order, hours ago
      await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total });
      expect(await tabs.nobodyAtTable({ audit: ownerAudit(), ...owner, tableId: T1 })).toEqual({ ok: false, reason: "too_late" });
      expect((await sessionRows())[1].status).toBe("open");
    });

    it("Accept is bound to the tab total on the card: a changed tab is shown again, not accepted", async () => {
      const { request, card } = await asked();
      // The tab really changes (its subtotal moves). A total edited by hand would not do: a pending order's total is
      // brought back to subtotal + the two rounded charges under the lock (billing 3/5, #157).
      await db.query(`UPDATE public.orders SET subtotal = subtotal + 10 WHERE payment_status = 'pending'`);
      const changed = (await db.query(
        `SELECT (subtotal + round(subtotal * gst_rate / 100, 2) + round(subtotal * service_charge_rate / 100, 2))::float8 AS total
           FROM public.orders WHERE payment_status = 'pending'`,
      )).rows[0].total as number;
      expect(changed).toBeGreaterThan(card.tab_total);
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total }))
        .toEqual({ ok: false, reason: "price_changed", newTotal: changed });
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept" })).toMatchObject({ ok: false, reason: "price_changed" });
      expect(await requestRow(request.requestId)).toMatchObject({ status: "pending" });
      expect((await sessionRows())).toHaveLength(1);
    });

    it("a different tab (the old one was written off and another opened) is refused: the session sat over the old one", async () => {
      const { request, card, orderId } = await asked();
      await db.query(`UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'owner' WHERE id = $1`, [orderId]);
      const staff = await orders.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate: 5, serviceChargeRate: 10, specialNote: null, clientRequestId: "staff-key-0001",
        lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 3 }],
      });
      if (!staff.ok) throw new Error("staff");
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total })).toEqual({ ok: false, reason: "no_tab" });
    });

    it("a new party that starts at the table ends the request, and its name with it", async () => {
      const { request, card } = await asked();
      const stranger = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "New" });
      expect(stranger.ok).toBe(true);
      expect(await requestRow(request.requestId)).toMatchObject({ status: "cancelled" }); // a new party started: the request is over
      expect(await requestName(request.requestId)).toBeNull();
      expect(await resume.listResumeCards(BIZ_A)).toEqual([]);
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total })).toEqual({ ok: false, reason: "superseded" });
      expect((await sessionRows())).toHaveLength(2); // the draft only: nothing was reopened
    });

    it("a request that was somehow still pending cannot reopen a table while a draft holds it", async () => {
      const { request, card } = await asked();
      await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "New" });
      await db.query(`UPDATE public.table_access_requests SET status = 'pending' WHERE id = $1`, [request.requestId]); // as if it had not been cancelled
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total })).toEqual({ ok: false, reason: "table_in_use" });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.table_sessions WHERE status IN ('draft','awaiting_staff','open')`)).rows[0].n).toBe(1); // still just the draft
    });

    it("a table that was paid cannot be resumed", async () => {
      const { request, card, orderId } = await asked();
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total })).toEqual({ ok: false, reason: "no_tab" });
    });

    it("an answer after the 6 hours, or after the request ran out, is refused", async () => {
      const a = await asked();
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '7 hours' WHERE status = 'closed'`);
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: a.request.requestId, ...owner, decision: "accept", expectedTotal: a.card.tab_total })).toEqual({ ok: false, reason: "too_late" });
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [a.request.requestId]);
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: a.request.requestId, ...owner, decision: "accept", expectedTotal: a.card.tab_total })).toEqual({ ok: false, reason: "expired" });
      expect(await resume.listResumeCards(BIZ_A)).toEqual([]);
    });

    it("Decline changes nothing, and the phone may ask again", async () => {
      const { captain, request } = await asked();
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "decline" })).toEqual({ ok: true, decision: "decline" });
      expect(await requestRow(request.requestId)).toMatchObject({ status: "declined" });
      expect((await sessionRows())).toHaveLength(1);
      expect(await resume.listResumeCards(BIZ_A)).toEqual([]);
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: 1 })).toEqual({ ok: false, reason: "already_answered" });
      const again = await ask(captain.token);
      expect(again.requestId).not.toBe(request.requestId);
    });

    it("another restaurant's owner cannot answer it; the first of two answers wins", async () => {
      const { request, card } = await asked();
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, businessId: BIZ_B, userId: USER_B, decision: "decline" })).toEqual({ ok: false, reason: "not_found" });
      const answers = await Promise.all([
        resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total }),
        resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total }),
      ]);
      expect(answers.filter((r) => r.ok)).toHaveLength(1);
      expect(answers.find((r) => !r.ok)).toMatchObject({ reason: expect.stringMatching(/already_answered|table_in_use/) });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.table_sessions WHERE status = 'open'`)).rows[0].n).toBe(1);
    });

    it("payment at the same moment as the answer: no deadlock, the answer is 'no tab'", async () => {
      const { request, card, orderId } = await asked();
      const payer = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await payer.connect();
      try {
        await payer.query("BEGIN");
        await payer.query(`SELECT 1 FROM public.orders WHERE id = $1 FOR UPDATE`, [orderId]);
        const deciding = resume.decideResume({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total });
        await new Promise((r) => setTimeout(r, 400));
        await payer.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
        await payer.query("COMMIT");
        expect(await deciding).toEqual({ ok: false, reason: "no_tab" });
      } finally {
        await payer.end();
      }
      expect((await sessionRows())).toHaveLength(1);
    });
  });

  describe("the name on a request (migration 020)", () => {
    it("a name is required, trimmed and at most 20 characters, and is asked again however the old name was", async () => {
      const { captain } = await openTable();
      await idleLock();
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "   " })).toEqual({ ok: false, reason: "bad_name" });
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "x".repeat(21) })).toEqual({ ok: false, reason: "bad_name" });
      const asked = await resume.requestResume({ cookieToken: captain.token, nickname: "  Pema   Wangmo " });
      if (!asked.ok) throw new Error(asked.reason);
      expect(await requestName(asked.requestId)).toBe("Pema Wangmo");
      expect(await namesLeft()).toBe(0); // no device holds a name while the table is closed
      // the owner's card and offer never show it
      expect(JSON.stringify(await resume.listResumeCards(BIZ_A))).not.toMatch(/Pema|Wangmo/);
      expect(JSON.stringify(await resume.readResumeOffer(captain.token))).not.toMatch(/Pema|Wangmo/);
    });

    it("the database clears it as soon as the request is no longer pending: declined, expired, cancelled, approved", async () => {
      const { captain } = await openTable();
      await idleLock();
      for (const status of ["declined", "expired", "cancelled"]) {
        const asked = await ask(captain.token, "Pema");
        expect(await requestName(asked.requestId)).toBe("Pema");
        await db.query(`UPDATE public.table_access_requests SET status = $2 WHERE id = $1`, [asked.requestId, status]); // any code path, even a raw one
        expect(await requestName(asked.requestId)).toBeNull();
        await db.query(`UPDATE public.table_access_requests SET created_at = created_at - interval '1 hour'`); // keep the table's request limits out of the way
      }
    });

    it("a request that ran out and was never marked loses its name when the phone asks again, when the owner answers, and in the sweep", async () => {
      const { captain } = await openTable();
      await idleLock();
      const a = await ask(captain.token, "First");
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [a.requestId]);
      const b = await ask(captain.token, "Second"); // a new request: the old one is marked expired, so it lets go of its name
      expect(b.requestId).not.toBe(a.requestId);
      expect(await requestName(a.requestId)).toBeNull();
      expect(await requestName(b.requestId)).toBe("Second");

      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [b.requestId]);
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: b.requestId, ...owner, decision: "decline" })).toEqual({ ok: false, reason: "expired" });
      expect(await requestName(b.requestId)).toBeNull();

      await db.query(`UPDATE public.table_access_requests SET created_at = created_at - interval '1 hour'`);
      const c = await ask(captain.token, "Third");
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [c.requestId]);
      await sessions.sweepExpiredSessions();
      expect(await requestName(c.requestId)).toBeNull();
    });

    it("only a resume can carry a name", async () => {
      const { captain } = await openTable();
      const device = (await db.query(`SELECT id FROM public.table_session_devices WHERE role = 'captain'`)).rows[0].id;
      const sessionId = (await sessionRows())[0].id;
      await expect(
        db.query(
          `INSERT INTO public.table_access_requests (business_id, table_id, session_id, device_id, kind, payload_hash, nickname, status, expires_at)
           VALUES ($1, $2, $3, $4, 'join', 'x', 'Sneaky', 'pending', now() + interval '5 minutes')`,
          [BIZ_A, T1, sessionId, device],
        ),
      ).rejects.toThrow();
      void captain;
    });

    it("migration 020 applies again without error (deploys re-run migrations)", async () => {
      const file = readFileSync(path.join(process.cwd(), "db", "local", "020_resume_request_name.sql"), "utf8");
      await db.query(file);
      await db.query(file);
    });
  });

  describe("a tab worth resuming has something live on it", () => {
    it("a stored total with every line cancelled is not a tab to resume", async () => {
      const { captain, orderId } = await openTable();
      await idleLock();
      const lineIds = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1`, [orderId])).rows;
      for (const line of lineIds) {
        const r = await orders.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId, userId: USER_A, role: "restaurant-owner", lineId: line.id, reason: "test" });
        if (!r.ok) throw new Error(r.error);
      }
      await db.query(`UPDATE public.orders SET payment_status = 'pending', total = 500, subtotal = 500 WHERE id = $1`, [orderId]); // a total that says otherwise
      expect(await resume.readResumeOffer(captain.token)).toEqual({ state: "none" });
      expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "no_tab" });
    });

    it("lines cancelled after the request was made: the owner's card disappears and Accept is refused", async () => {
      const { captain, orderId } = await openTable();
      await idleLock();
      const asked = await ask(captain.token);
      const card = (await resume.listResumeCards(BIZ_A))[0];
      const lineIds = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1`, [orderId])).rows;
      for (const line of lineIds) {
        const r = await orders.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId, userId: USER_A, role: "restaurant-owner", lineId: line.id, reason: "test" });
        if (!r.ok) throw new Error(r.error);
      }
      expect(await resume.listResumeCards(BIZ_A)).toEqual([]);
      expect(await resume.decideResume({ audit: ownerAudit(), requestId: asked.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total })).toEqual({ ok: false, reason: "no_tab" });
    });
  });

  describe("review fixes (PR 49): what a session may resume", () => {
    let staffSeq = 0;
    const staffOrderAtT1 = async () => {
      const staff = await orders.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, gstRate: 5, serviceChargeRate: 10, specialNote: null,
        clientRequestId: `staff-key-${String(++staffSeq).padStart(6, "0")}`,
        lines: [{ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", size_name: "Cup", unit_price: 40, quantity: 3 }],
      });
      if (!staff.ok) throw new Error("staff order");
      return staff.order.id as string;
    };
    // the old phone's whole experience: the offer, a request, and what the owner would see
    const mayResume = async (token: string) => {
      const offer = await resume.readResumeOffer(token);
      const asked = await resume.requestResume({ cookieToken: token, nickname: "Pema" });
      return { offer, asked, cards: await resume.listResumeCards(BIZ_A) };
    };
    const resumeAs = async (token: string) => {
      const asked = await ask(token);
      const card = (await resume.listResumeCards(BIZ_A)).find((c) => c.request_id === asked.requestId)!;
      return resume.decideResume({ audit: ownerAudit(), requestId: asked.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total });
    };

    describe("finding 1: it is bound to the session's own tab, not to whatever order is at the table", () => {
      it("the original tab was PAID and another party's order sits at the table", async () => {
        const { captain, orderId } = await openTable();
        await idleLock();
        await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
        await staffOrderAtT1();
        const { offer, asked, cards } = await mayResume(captain.token);
        expect(offer).toEqual({ state: "none" });
        expect(asked).toEqual({ ok: false, reason: "no_tab" });
        expect(cards).toEqual([]);
      });

      it("the original tab was WRITTEN OFF and another party's order sits at the table", async () => {
        const { captain, orderId } = await openTable();
        await idleLock();
        await db.query(`UPDATE public.orders SET payment_status = 'written_off', written_off_at = now(), write_off_reason = 'owner' WHERE id = $1`, [orderId]);
        await staffOrderAtT1();
        const { offer, asked } = await mayResume(captain.token);
        expect(offer).toEqual({ state: "none" });
        expect(asked).toEqual({ ok: false, reason: "no_tab" });
      });

      it("the original tab was MOVED to another table and another party's order sits at this one", async () => {
        const { captain, orderId } = await openTable();
        await idleLock();
        await db.query(`UPDATE public.orders SET table_id = $2, updated_at = now() WHERE id = $1`, [orderId, T2]);
        const other = await staffOrderAtT1();
        const { offer, asked } = await mayResume(captain.token);
        expect(offer).toEqual({ state: "none" });
        expect(asked).toEqual({ ok: false, reason: "no_tab" });
        expect(other).not.toBe(orderId);
      });

      it("a request made while the tab was still there cannot be accepted onto a replacement tab", async () => {
        const { captain, orderId } = await openTable();
        await idleLock();
        const asked = await ask(captain.token);
        const card = (await resume.listResumeCards(BIZ_A))[0];
        await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
        await staffOrderAtT1();
        expect(await resume.listResumeCards(BIZ_A)).toEqual([]); // no card for a tab that is not the session's
        expect(await resume.decideResume({ audit: ownerAudit(), requestId: asked.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total })).toEqual({ ok: false, reason: "no_tab" });
        expect((await sessionRows())).toHaveLength(1);
      });

      it("the session remembers its tab, and a resumed session keeps it, so a second resume is bound to the same tab", async () => {
        const { captain, orderId } = await openTable();
        expect((await db.query(`SELECT order_id FROM public.table_sessions`)).rows[0].order_id).toBe(orderId);
        await idleLock();
        expect(await resumeAs(captain.token)).toMatchObject({ ok: true });
        expect((await db.query(`SELECT order_id FROM public.table_sessions ORDER BY created_at DESC LIMIT 1`)).rows[0].order_id).toBe(orderId);
        await idleLock(); // the resumed session goes idle too
        expect((await sessionRows())[1]).toMatchObject({ status: "closed", close_reason: "idle" });
        expect(await resume.readResumeOffer(captain.token)).toMatchObject({ state: "can_resume" });
        expect(await resumeAs(captain.token)).toMatchObject({ ok: true });
      });

      it("a session without a tab link (nothing was ever accepted onto it) cannot be resumed", async () => {
        const { captain } = await openTable();
        await idleLock();
        await db.query(`UPDATE public.table_sessions SET order_id = NULL`);
        expect(await resume.readResumeOffer(captain.token)).toEqual({ state: "none" });
        expect(await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "no_tab" });
      });
    });

    describe("finding 2: earlier idle sessions lose resume on a reset, a QR change, or a later session", () => {
      // the captain and a guest idle-close together; only the captain resumes (the guest is not restored)
      async function captainResumesGuestLeftBehind() {
        const t = await openTable();
        const guestJoin = await guest(t.captain.token, "Dorji");
        await idleLock();
        expect(await resumeAs(t.captain.token)).toMatchObject({ ok: true });
        return { ...t, guestJoin };
      }

      it("after the captain resumed, the guest who was not restored cannot resume, now or by a pending request", async () => {
        const t = await openTable();
        const guestJoin = await guest(t.captain.token, "Dorji");
        await idleLock();
        const early = await ask(guestJoin.token, "Dorji"); // the guest asks first
        expect(await requestName(early.requestId)).toBe("Dorji");
        expect(await resumeAs(t.captain.token)).toMatchObject({ ok: true }); // the captain is accepted
        expect(await requestRow(early.requestId)).toMatchObject({ status: "cancelled" }); // the guest's request is over ...
        expect(await requestName(early.requestId)).toBeNull(); // ... and its name with it
        expect(await resume.readResumeOffer(guestJoin.token)).toEqual({ state: "none" });
        const card = { tab_total: 0 };
        expect(await resume.decideResume({ audit: ownerAudit(), requestId: early.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total })).toEqual({ ok: false, reason: "superseded" });
      });

      it("owner RESET of the resumed live session: the earlier guest still cannot resume (new request, and one made before)", async () => {
        const t = await openTable();
        const guestJoin = await guest(t.captain.token, "Dorji");
        await idleLock();
        const pendingBefore = await ask(guestJoin.token, "Dorji"); // pending before the captain resumes
        expect(await resumeAs(t.captain.token)).toMatchObject({ ok: true });
        expect((await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset" })).closed).toBe(true);

        expect(await resume.readResumeOffer(guestJoin.token)).toEqual({ state: "none" });
        expect(await resume.requestResume({ cookieToken: guestJoin.token, nickname: "Dorji" })).toMatchObject({ ok: false });
        expect(await resume.decideResume({ audit: ownerAudit(), requestId: pendingBefore.requestId, ...owner, decision: "decline" })).toMatchObject({ ok: false });
        // nor can the captain: the resumed session was reset, not idle
        expect(await resume.readResumeOffer(t.captain.token)).toEqual({ state: "none" });
        expect(await resume.requestResume({ cookieToken: t.captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "not_eligible" });
        expect((await sessionRows())[1]).toMatchObject({ status: "closed", close_reason: "owner_reset" });
      });

      it("QR ROTATION of the resumed live session: the earlier guest still cannot resume (new request, and one made before)", async () => {
        const t = await openTable();
        const guestJoin = await guest(t.captain.token, "Dorji");
        await idleLock();
        const pendingBefore = await ask(guestJoin.token, "Dorji");
        expect(await resumeAs(t.captain.token)).toMatchObject({ ok: true });
        await db.query(`UPDATE public.restaurant_tables SET public_token = 'rotatedtok001' WHERE id = $1`, [T1]);
        expect((await sessionRows())[1]).toMatchObject({ status: "closed", close_reason: "table_replaced" });

        expect(await resume.readResumeOffer(guestJoin.token)).toEqual({ state: "none" });
        expect(await resume.requestResume({ cookieToken: guestJoin.token, nickname: "Dorji" })).toMatchObject({ ok: false });
        expect(await resume.decideResume({ audit: ownerAudit(), requestId: pendingBefore.requestId, ...owner, decision: "decline" })).toMatchObject({ ok: false });
        expect(await resume.readResumeOffer(t.captain.token)).toEqual({ state: "none" });
      });

      it("a reset with NO live session (everyone idle-closed) takes resume back from all of them and cancels pending requests; the bill is left for its own write-off", async () => {
        const t = await openTable();
        const guestJoin = await guest(t.captain.token, "Dorji");
        await idleLock();
        const pending = await ask(guestJoin.token, "Dorji");
        expect((await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_reset" })).closed).toBe(false); // nothing live to close
        expect(await requestRow(pending.requestId)).toMatchObject({ status: "cancelled" });
        expect(await requestName(pending.requestId)).toBeNull();
        for (const token of [t.captain.token, guestJoin.token]) {
          expect(await resume.readResumeOffer(token)).toEqual({ state: "none" });
          expect(await resume.requestResume({ cookieToken: token, nickname: "Pema" })).toEqual({ ok: false, reason: "not_eligible" });
        }
        expect((await db.query(`SELECT count(*)::int AS n FROM public.table_sessions WHERE resume_revoked_at IS NOT NULL`)).rows[0].n).toBe(1);
        // a Reset wipes a live group's own bill only (plan next-party 6.1): this one is written off on its own card
        expect((await db.query(`SELECT payment_status FROM public.orders WHERE table_id = $1`, [T1])).rows).toEqual([{ payment_status: "pending" }]);
      });

      it("a QR change with NO live session (everyone idle-closed) takes resume back from all of them and cancels pending requests", async () => {
        const t = await openTable();
        await idleLock();
        expect(await resume.readResumeOffer(t.captain.token)).toMatchObject({ state: "can_resume" });
        const again = await ask(t.captain.token);
        await db.query(`UPDATE public.restaurant_tables SET public_token = 'rotatedtok002' WHERE id = $1`, [T1]);
        expect(await requestRow(again.requestId)).toMatchObject({ status: "cancelled" });
        expect(await resume.readResumeOffer(t.captain.token)).toEqual({ state: "none" });
        expect(await resume.requestResume({ cookieToken: t.captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "not_eligible" });
      });

      it("only the owner's own table is touched by a reset", async () => {
        const t = await openTable();
        await idleLock();
        await sessions.closeTableSession({ audit: ownerAudit(), businessId: BIZ_B, tableId: T1, userId: USER_B, reason: "owner_reset" }); // another restaurant
        expect(await resume.readResumeOffer(t.captain.token)).toMatchObject({ state: "can_resume" });
      });

      it("a plain owner close of the resumed session (not a reset) also leaves the earlier guest out", async () => {
        const t = await captainResumesGuestLeftBehind();
        await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
        expect(await resume.readResumeOffer(t.guestJoin.token)).toEqual({ state: "none" });
        expect(await resume.requestResume({ cookieToken: t.guestJoin.token, nickname: "Dorji" })).toEqual({ ok: false, reason: "superseded" });
      });

      it("when the resumed session goes idle too, only the newest session's captain can resume again", async () => {
        const t = await captainResumesGuestLeftBehind();
        await idleLock();
        expect(await resume.readResumeOffer(t.captain.token)).toMatchObject({ state: "can_resume" });
        expect(await resume.readResumeOffer(t.guestJoin.token)).toEqual({ state: "none" });
        expect(await resume.requestResume({ cookieToken: t.guestJoin.token, nickname: "Dorji" })).toEqual({ ok: false, reason: "superseded" });
      });

      it("a draft that never sent a first order does not end the old party's right: it blocks the table while it lives, then the old phone asks again", async () => {
        const t = await openTable();
        await idleLock();
        const stranger = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Passer-by" });
        if (!stranger.ok) throw new Error(stranger.reason);
        // while the draft lives the table is in use
        expect(await resume.readResumeOffer(t.captain.token)).toEqual({ state: "none" });
        expect(await resume.requestResume({ cookieToken: t.captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "session_exists" });
        // the passer-by walks away: the draft ends (an owner reset would end it too, but takes resume back, so use the draft rules)
        await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'draft_ended', closed_at = now() WHERE status = 'draft'`);
        expect(await resume.readResumeOffer(t.captain.token)).toMatchObject({ state: "can_resume" });
        expect(await resumeAs(t.captain.token)).toMatchObject({ ok: true });
        expect((await sessionRows()).map((r) => r.status)).toEqual(["closed", "closed", "open"]);
      });

      it("a draft whose first order the owner declined does not end it either", async () => {
        const t = await openTable();
        await idleLock();
        const stranger = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Prankster" });
        if (!stranger.ok) throw new Error(stranger.reason);
        await add(stranger.token, TEA, TEA_R, 1);
        const sent = await first.sendFirstOrder({ cookieToken: stranger.token, rows: await rowsOf(stranger.token), clientRequestId: key() });
        if (!sent.ok) throw new Error(sent.reason);
        expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "decline" })).toMatchObject({ ok: true });
        // A decline gives the stranger its list back as a draft (plan next-party 3.5); it never ordered, and when it
        // leaves its draft ends. Either way it does not end the earlier party's right to continue its tab.
        expect((await db.query(`SELECT status FROM public.table_sessions WHERE id = $1`, [stranger.sessionId])).rows[0].status).toBe("draft");
        await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'draft_ended', closed_at = now() WHERE id = $1`, [stranger.sessionId]);
        expect(await resume.readResumeOffer(t.captain.token)).toMatchObject({ state: "can_resume" });
      });

      it("a new party whose first order was accepted DOES end it: its session ordered", async () => {
        const t = await openTable();
        await idleLock();
        const stranger = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "New party" });
        if (!stranger.ok) throw new Error(stranger.reason);
        await add(stranger.token, TEA, TEA_R, 1);
        const sent = await first.sendFirstOrder({ cookieToken: stranger.token, rows: await rowsOf(stranger.token), clientRequestId: key() });
        if (!sent.ok) throw new Error(sent.reason);
        const card = (await first.listFirstOrderCards(BIZ_A))[0];
        // the old tab is still unpaid, so the owner continues it for the new party
        expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", unpaidTab: "continue", expectedTotal: card.total })).toMatchObject({ ok: true });
        await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
        expect(await resume.readResumeOffer(t.captain.token)).toEqual({ state: "none" });
        expect(await resume.requestResume({ cookieToken: t.captain.token, nickname: "Pema" })).toEqual({ ok: false, reason: "superseded" });
      });
    });

    it("migration 021 applies again without error (deploys re-run migrations) and backfills a session's tab", async () => {
      const { orderId } = await openTable();
      await db.query(`UPDATE public.table_sessions SET order_id = NULL`);
      const file = readFileSync(path.join(process.cwd(), "db", "local", "021_session_tab_link.sql"), "utf8");
      await db.query(file);
      await db.query(file);
      expect((await db.query(`SELECT order_id FROM public.table_sessions`)).rows[0].order_id).toBe(orderId);
    });
  });

  describe("review fixes (PR 49): the table row and the order never wait for each other", () => {
    // The next service call that opens its own transaction is parked right after the first query containing
    // `match` returns, until resume() is called. The query ran for real; nothing is faked.
    async function parkNextTransaction(match: string) {
      const { pool } = await import("@/lib/db");
      let reached!: () => void;
      const paused = new Promise<void>((r) => (reached = r));
      let release!: () => void;
      const barrier = new Promise<void>((r) => (release = r));
      const original = pool.connect.bind(pool) as unknown as () => Promise<pg.PoolClient>;
      vi.spyOn(pool, "connect").mockImplementationOnce((async () => {
        const client = await original();
        const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        let armed = true;
        (client as unknown as { query: unknown }).query = async (sql: unknown, params?: unknown) => {
          const result = await query(sql, params);
          if (armed && typeof sql === "string" && sql.includes(match)) {
            armed = false;
            reached();
            await barrier;
            delete (client as unknown as { query?: unknown }).query; // one stop only: the connection behaves normally afterwards
          }
          return result;
        };
        return client;
      }) as never);
      return { paused, resume: () => release() };
    }
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // the Accept stops right after it has locked the old order and the session
    const ACCEPT_HOLDS_ORDER = "SELECT business_id, table_id, status, order_id FROM public.table_sessions";
    const RESUME_READ_REQUEST = "SELECT table_id FROM public.table_access_requests WHERE id = $1 AND business_id = $2 AND kind = 'resume'";

    // an old party idle-closed with a resume request waiting, and a NEW party whose first order waits for the owner
    async function staleResumeAndNewParty() {
      const t = await openTable();
      await idleLock();
      const asked = await ask(t.captain.token);
      return { ...t, asked, startNewParty };
    }
    async function startNewParty() {
      const stranger = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "New party" });
      if (!stranger.ok) throw new Error(stranger.reason);
      await add(stranger.token, TEA, TEA_R, 1);
      const sent = await first.sendFirstOrder({ cookieToken: stranger.token, rows: await rowsOf(stranger.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      return { sent, card };
    }
    const writeOffAccept = (requestId: string, total: number) =>
      first.decideFirstOrder({ audit: ownerAudit(), requestId, ...owner, decision: "accept", unpaidTab: "write_off", expectedTotal: total });

    it("a stale resume card answered while the new party's Accept writes off the old tab and opens a fresh order: no deadlock", async () => {
      const t = await staleResumeAndNewParty();
      const { sent, card } = await t.startNewParty(); // starting the draft cancelled the resume request
      expect(await requestRow(t.asked.requestId)).toMatchObject({ status: "cancelled" });

      const parkedAccept = await parkNextTransaction(ACCEPT_HOLDS_ORDER);
      const accepting = writeOffAccept(sent.requestId, card.total);
      await parkedAccept.paused; // the Accept holds the old order and the session
      const answering = resume.decideResume({ audit: ownerAudit(), requestId: t.asked.requestId, ...owner, decision: "accept", expectedTotal: 1 });
      await sleep(400); // the stale answer has the table row and waits for the order
      parkedAccept.resume(); // the Accept now writes off the tab and inserts a fresh order for the table

      const [accepted, answered] = await Promise.all([accepting, answering]);
      expect(accepted).toMatchObject({ ok: true }); // the valid acceptance is not aborted
      expect(answered).toEqual({ ok: false, reason: "superseded" }); // the stale card gets its normal answer, not a database error
      expect((await db.query(`SELECT payment_status FROM public.orders WHERE id = $1`, [t.orderId])).rows[0].payment_status).toBe("written_off");
      expect((await db.query(`SELECT count(*)::int AS n FROM public.orders WHERE payment_status = 'pending'`)).rows[0].n).toBe(1);
    });

    it("the same when the stale answer read its request BEFORE the new draft cancelled it", async () => {
      const t = await staleResumeAndNewParty();
      const parkedAnswer = await parkNextTransaction(RESUME_READ_REQUEST);
      const answering = resume.decideResume({ audit: ownerAudit(), requestId: t.asked.requestId, ...owner, decision: "accept", expectedTotal: 1 });
      await parkedAnswer.paused; // it has read its request (still pending) and has not taken any lock yet

      const { sent, card } = await t.startNewParty(); // now the draft cancels the request
      expect(await requestRow(t.asked.requestId)).toMatchObject({ status: "cancelled" });
      const parkedAccept = await parkNextTransaction(ACCEPT_HOLDS_ORDER);
      const accepting = writeOffAccept(sent.requestId, card.total);
      await parkedAccept.paused; // the Accept holds the old order and the session

      parkedAnswer.resume();
      await sleep(400); // the answer takes the table row and waits for the order
      parkedAccept.resume();

      const [accepted, answered] = await Promise.all([accepting, answering]);
      expect(accepted).toMatchObject({ ok: true });
      expect(answered).toEqual({ ok: false, reason: "superseded" });
    });

    it("a first Add at the table while an Accept is writing off the old tab: no deadlock either", async () => {
      const t = await openTable();
      await idleLock();
      const { sent, card } = await startNewParty(); // a new party, its first order waiting
      const parkedAccept = await parkNextTransaction(ACCEPT_HOLDS_ORDER);
      const accepting = writeOffAccept(sent.requestId, card.total);
      await parkedAccept.paused;
      const adding = sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Another" }); // takes the table row, waits for the order
      await sleep(400);
      parkedAccept.resume();
      const [accepted, added] = await Promise.all([accepting, adding]);
      expect(accepted).toMatchObject({ ok: true });
      expect(added).toMatchObject({ ok: false, reason: "session_exists" }); // the table is open now: it asks to join instead
      void t;
    });
  });
});
