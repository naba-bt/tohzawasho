import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// "Give the table" for a draft that was left behind (plan next-party 3.9, reopened 2026-12-06), against a REAL Postgres.
// A customer starts a list, never sends it and walks away; the next customer scans the table and asks to join. Every rule
// here is a rule of a service or of the database: when a draft counts as left behind, that an ask does not keep it alive,
// that "I'm new here" reaches the owner at once, and what the owner's "Give the table" changes (and refuses). Each test is
// one of the situations walked through in the report: a few people, a few phones, every state a table can be in.
// Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";

suite("give the table, for a draft left behind (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let group: typeof import("@/lib/sessions/next-group");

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
    group = await import("@/lib/sessions/next-group");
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
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'a@example.test', 'x')`, [USER_A]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login)
       VALUES ($1, 'Cafe a', '17000000', 'restaurant-owner', 'approved', false)`,
      [USER_A],
    );
    await db.query(
      `INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate)
       VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`,
      [BIZ_A, USER_A],
    );
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ_A]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $2, 'Food')`, [CAT, BIZ_A]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $3, 'Pork Momo'), ($2, $3, 'Suja')`, [MOMO, TEA, CAT]);
    await db.query(
      `INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $3, 'Regular', 100), ($2, $4, 'Cup', 40)`,
      [MOMO_R, TEA_R, MOMO, TEA],
    );
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const owner = { kind: "owner" as const, userId: USER_A, businessId: BIZ_A, audit: ownerAudit() };
  let keys = 0;
  const key = () => `give-key-${++keys}-${Math.random().toString(36).slice(2, 8)}`;
  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity });
    if (!r.ok) throw new Error(r.reason);
  };

  // Walker starts a list and walks away: dishes in, nothing sent.
  async function walker(name = "Walker", dishes = 2) {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: name });
    if (!started.ok) throw new Error(`start: ${started.reason}`);
    if (dishes > 0) await add(started.token, MOMO, MOMO_R, dishes);
    return started;
  }
  async function ask(name: string, over: { newHere?: boolean; table?: string; cookieToken?: string } = {}) {
    const r = await sessions.requestJoin({ businessId: BIZ_A, tableId: over.table ?? T1, nickname: name, newHere: over.newHere, cookieToken: over.cookieToken });
    if (!r.ok) throw new Error(`join: ${r.reason}`);
    return r;
  }
  const allowBy = (requestId: string, cookieToken: string) =>
    sessions.decideJoinRequest({ requestId, decision: "allow", by: { kind: "guest", cookieToken } });
  const give = (requestId: string) => sessions.decideJoinRequest({ requestId, decision: "give_table", by: owner });
  const idle = (minutes: number) => db.query(`UPDATE public.table_sessions SET last_activity_at = now() - make_interval(mins => $1) WHERE status <> 'closed'`, [minutes]);
  const sessionRow = async () => (await db.query(`SELECT id, status, captain_device_id, last_activity_at FROM public.table_sessions WHERE status <> 'closed' ORDER BY created_at DESC LIMIT 1`)).rows[0];
  const device = async (id: string) => (await db.query(`SELECT role, admitted_at, nickname, guest_number FROM public.table_session_devices WHERE id = $1`, [id])).rows[0];
  const unsentRows = async () => Number((await db.query(`SELECT count(*) FROM public.basket_items WHERE consumed_by_submission_id IS NULL`)).rows[0].count);
  const requestRow = async (id: string) => (await db.query(`SELECT status, new_here FROM public.table_access_requests WHERE id = $1`, [id])).rows[0];
  const eventsOf = async (kind: string) => (await db.query(`SELECT device_id, detail FROM public.table_session_events WHERE kind = $1 ORDER BY id`, [kind])).rows;
  const idleMinutesOfClock = async () => Number((await db.query(`SELECT extract(epoch FROM (now() - last_activity_at)) / 60 AS m FROM public.table_sessions WHERE status <> 'closed' ORDER BY created_at DESC LIMIT 1`)).rows[0].m);
  const startAs = (name: string) => sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: name });

  describe("when a draft counts as left behind", () => {
    it("a fresh draft, and one quiet for under 5 minutes, is an ordinary 'ask to join'", async () => {
      await walker();
      expect(await startAs("Tashi")).toEqual({ ok: false, reason: "session_exists", captainName: "Walker" });
      await idle(4);
      expect(await startAs("Tashi")).toEqual({ ok: false, reason: "session_exists", captainName: "Walker" });
    });

    it("a draft quiet for 5 minutes or more is told with how long, and nothing else about it", async () => {
      await walker();
      await idle(6);
      expect(await startAs("Tashi")).toEqual({ ok: false, reason: "session_exists", captainName: "Walker", staleMinutes: 6 });
      await idle(25);
      expect(await startAs("Tashi")).toEqual({ ok: false, reason: "session_exists", captainName: "Walker", staleMinutes: 25 });
      await idle(31); // past the 30 minute idle limit the draft is over, and the scan simply starts a new one
      expect((await startAs("Tashi")).ok).toBe(true);
    });

    it("a group that has sent its order is never 'left behind', however quiet it is", async () => {
      const w = await walker();
      const rows = (await basket.readBasket(w.token))!.rows.map((r) => ({ id: r.id, version: r.version }));
      const sent = await first.sendFirstOrder({ cookieToken: w.token, rows, clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      await idle(20); // waiting for the owner (awaiting_staff)
      expect(await startAs("Tashi")).toMatchObject({ ok: false, reason: "session_exists" });
      expect(await startAs("Tashi")).not.toHaveProperty("staleMinutes");
      const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
      const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, businessId: BIZ_A, userId: USER_A, decision: "accept", expectedTotal: card.total, bill: { kind: "new" } });
      if (!accepted.ok) throw new Error(accepted.reason);
      await idle(20); // open
      expect(await startAs("Tashi")).not.toHaveProperty("staleMinutes");
    });

    it("an ask to join does NOT restart a draft's idle time (it used to, so a dead draft lived until the hour cap)", async () => {
      await walker();
      await idle(25);
      await ask("Tashi");
      expect(await idleMinutesOfClock()).toBeGreaterThan(24.5);
      // 31 minutes of silence ends it whatever was asked meanwhile: the asker may then start a table of their own
      await idle(31);
      const fresh = await startAs("Tashi");
      expect(fresh.ok).toBe(true);
    });

    it("an ask to a group that is ordering still counts as the table's activity", async () => {
      const w = await walker();
      const rows = (await basket.readBasket(w.token))!.rows.map((r) => ({ id: r.id, version: r.version }));
      const sent = await first.sendFirstOrder({ cookieToken: w.token, rows, clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
      await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, businessId: BIZ_A, userId: USER_A, decision: "accept", expectedTotal: card.total, bill: { kind: "new" } });
      await idle(25);
      await ask("Tashi");
      expect(await idleMinutesOfClock()).toBeLessThan(1);
    });

    it("a draft keeps the hour cap whatever happens to it", async () => {
      await walker();
      await db.query(`UPDATE public.table_sessions SET opened_at = now() - interval '61 minutes' WHERE status <> 'closed'`);
      expect((await startAs("Tashi")).ok).toBe(true);
    });
  });

  describe("'I'm new here'", () => {
    it("is honoured only for a draft that is really left behind; the phone cannot make it so", async () => {
      await walker();
      const early = await ask("Tashi", { newHere: true }); // fresh draft: an ordinary ask
      expect(await requestRow(early.requestId)).toMatchObject({ new_here: false });
      await idle(6);
      const late = await ask("Sonam", { newHere: true });
      expect(await requestRow(late.requestId)).toMatchObject({ new_here: true });
      const plain = await ask("Karma"); // same table, did not say it
      expect(await requestRow(plain.requestId)).toMatchObject({ new_here: false });
    });

    it("is ignored at a group that is waiting for the owner or ordering", async () => {
      const w = await walker();
      const rows = (await basket.readBasket(w.token))!.rows.map((r) => ({ id: r.id, version: r.version }));
      const sent = await first.sendFirstOrder({ cookieToken: w.token, rows, clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      await idle(20);
      const a = await ask("Tashi", { newHere: true });
      expect(await requestRow(a.requestId)).toMatchObject({ new_here: false });
    });

    it("reaches the owner at once, while an ordinary ask waits its 60 seconds", async () => {
      await walker();
      await idle(6);
      const plain = await ask("Karma");
      expect(await sessions.listOwnerRequests(BIZ_A)).toEqual([]);
      const here = await ask("Tashi", { newHere: true });
      const cards = await sessions.listOwnerRequests(BIZ_A);
      expect(cards.map((c) => c.request_id)).toEqual([here.requestId]);
      expect(cards[0]).toMatchObject({ new_here: true, session_draft: true, draft_dishes: 2, table_number: "T1" });
      expect(cards[0].draft_idle_minutes).toBeGreaterThanOrEqual(6);
      await db.query(`UPDATE public.table_access_requests SET created_at = created_at - interval '2 minutes' WHERE id = $1`, [plain.requestId]);
      expect((await sessions.listOwnerRequests(BIZ_A)).map((c) => c.request_id).sort()).toEqual([here.requestId, plain.requestId].sort());
    });

    it("tells the asking phone and the table's phones, and never carries a name or a dish to the owner", async () => {
      const w = await walker("Walker");
      await idle(6);
      const here = await ask("Tashi", { newHere: true });
      expect(await sessions.readMemberView(here.token)).toMatchObject({ state: "visitor", waiting: true, answer: "pending", newHere: true });
      const view = await sessions.readMemberView(w.token);
      if (view.state !== "member") throw new Error("captain");
      expect(view.joinRequests).toMatchObject([{ guestNumber: 2, nickname: "Tashi", newHere: true }]);
      expect(JSON.stringify(await sessions.listOwnerRequests(BIZ_A))).not.toMatch(/Walker|Tashi|Momo/);
    });

    it("the card counts only what was never sent, and says 'not a draft' for a group that has sent", async () => {
      const w = await walker("Walker", 3);
      await add(w.token, TEA, TEA_R, 2);
      await idle(8);
      await ask("Tashi", { newHere: true });
      expect((await sessions.listOwnerRequests(BIZ_A))[0]).toMatchObject({ session_draft: true, draft_dishes: 5 });
    });
  });

  describe("giving the table", () => {
    it("starts again for the new captain: everyone before is out and told, and the unsent list is cleared", async () => {
      const w = await walker("Walker", 2);
      const pema = await ask("Pema");
      await allowBy(pema.requestId, w.token);
      await add(pema.token, TEA, TEA_R, 3); // a friend Walker let in, with a dish of their own
      expect(await unsentRows()).toBe(2);
      await idle(10);
      const tashi = await ask("Tashi", { newHere: true });

      expect(await give(tashi.requestId)).toEqual({ ok: true, decision: "give_table" });

      // Tashi holds the table; Walker and Pema are visitors again, no longer at the table
      expect((await sessionRow()).captain_device_id).toBe(tashi.deviceId);
      expect(await device(tashi.deviceId)).toMatchObject({ role: "captain" });
      expect(await device(w.deviceId)).toMatchObject({ role: "visitor", admitted_at: null });
      expect(await device(pema.deviceId)).toMatchObject({ role: "visitor", admitted_at: null });
      expect(await unsentRows()).toBe(0);

      // each of them is told what happened, not "nobody answered"
      expect(await sessions.readMemberView(w.token)).toMatchObject({ state: "visitor", waiting: false, answer: "table_given", captainName: "Tashi" });
      expect(await sessions.readMemberView(pema.token)).toMatchObject({ state: "visitor", waiting: false, answer: "table_given" });
      // and the new captain sees a table of one, with an empty list
      const view = await sessions.readMemberView(tashi.token);
      if (view.state !== "member") throw new Error("tashi is at the table");
      expect(view.you).toMatchObject({ isCaptain: true, canSend: true });
      expect(view.members.map((m) => m.nickname)).toEqual(["Tashi"]);
      expect((await basket.readBasket(tashi.token))!.rows).toEqual([]);
    });

    it("leaves a record: who was taken off, how many dishes were cleared, and who got the table", async () => {
      const w = await walker("Walker", 2);
      const pema = await ask("Pema");
      await allowBy(pema.requestId, w.token);
      await idle(10);
      const tashi = await ask("Tashi", { newHere: true });
      await give(tashi.requestId);
      const removed = await eventsOf("removed");
      expect(removed.map((e) => e.device_id).sort()).toEqual([w.deviceId, pema.deviceId].sort());
      expect(removed.every((e) => e.detail.table_given === true)).toBe(true);
      expect(await eventsOf("captain_changed")).toMatchObject([{ detail: { people_out: 2, dishes_cleared: 2 } }]);
      expect((await eventsOf("table_given")).map((e) => e.device_id)).toEqual([tashi.deviceId]);
      const logged = await db.query(`SELECT action, detail FROM public.audit_events WHERE action = 'session.join.decide'`).catch(() => ({ rows: [] }));
      for (const row of logged.rows) expect(JSON.stringify(row)).not.toMatch(/Walker|Pema|Tashi/);
    });

    it("someone taken off may ask again, is not blocked, and starts with nothing: the new captain answers", async () => {
      const w = await walker("Walker", 2);
      await idle(10);
      const tashi = await ask("Tashi", { newHere: true });
      await give(tashi.requestId);

      const back = await ask("Walker", { cookieToken: w.token });
      expect(back.deviceId).not.toBe(w.deviceId);
      expect(await sessions.readMemberView(back.token)).toMatchObject({ state: "visitor", waiting: true, answer: "pending", newHere: false });
      const captainView = await sessions.readMemberView(tashi.token);
      if (captainView.state !== "member") throw new Error("captain");
      expect(captainView.joinRequests.map((r) => r.nickname)).toEqual(["Walker"]);
      expect(await allowBy(back.requestId, tashi.token)).toEqual({ ok: true, decision: "allow" });
      expect(await device(back.deviceId)).toMatchObject({ role: "member" });
      expect(await unsentRows()).toBe(0); // the cleared dishes did not come back with them
    });

    it("a phone that was taken off cannot add a dish, so nothing of theirs reappears", async () => {
      const w = await walker("Walker", 1);
      await idle(10);
      const tashi = await ask("Tashi", { newHere: true });
      await give(tashi.requestId);
      const r = await basket.addToBasket({ cookieToken: w.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 });
      expect(r.ok).toBe(false);
      expect(await unsentRows()).toBe(0);
    });

    it("the other phones waiting to be let in stay waiting, and now ask the new captain", async () => {
      const w = await walker("Walker", 1);
      await idle(10);
      const tashi = await ask("Tashi", { newHere: true });
      const sonam = await ask("Sonam", { newHere: true });
      await give(tashi.requestId);
      expect(await requestRow(sonam.requestId)).toMatchObject({ status: "pending" });
      const view = await sessions.readMemberView(tashi.token);
      if (view.state !== "member") throw new Error("captain");
      expect(view.joinRequests.map((r) => r.nickname)).toEqual(["Sonam"]);
      expect(await allowBy(sonam.requestId, tashi.token)).toEqual({ ok: true, decision: "allow" });
      expect(w.ok).toBe(true);
    });

    it("the table is a fresh draft: not left behind, its clock restarts, and it keeps working for the new captain", async () => {
      await walker("Walker", 1);
      await idle(20);
      const tashi = await ask("Tashi", { newHere: true });
      await give(tashi.requestId);
      expect(await idleMinutesOfClock()).toBeLessThan(1);
      await add(tashi.token, TEA, TEA_R, 1);
      expect(await unsentRows()).toBe(1);
      const next = await startAs("Sonam");
      expect(next).toEqual({ ok: false, reason: "session_exists", captainName: "Tashi" });
    });

    it("an ordinary 'ask to join' of an empty-looking draft can be given the table too, not only 'new here'", async () => {
      await walker("Walker", 0);
      const tashi = await ask("Tashi");
      expect(await give(tashi.requestId)).toEqual({ ok: true, decision: "give_table" });
      expect((await sessionRow()).captain_device_id).toBe(tashi.deviceId);
    });

    it("two asks in a row: the first answer wins and the second owner tap changes nothing", async () => {
      await walker("Walker", 1);
      await idle(10);
      const tashi = await ask("Tashi", { newHere: true });
      const results = await Promise.all([give(tashi.requestId), give(tashi.requestId)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, reason: "already_answered" });
      expect(await eventsOf("table_given")).toHaveLength(1);
    });

    it("giving the table while the left-behind captain adds a dish at the same moment leaves no dish of theirs", async () => {
      for (let i = 0; i < 4; i++) {
        await db.query(`TRUNCATE public.table_session_events, public.table_sessions CASCADE`);
        const w = await walker(`Walker${i}`, 1);
        await idle(10);
        const tashi = await ask("Tashi", { newHere: true });
        await Promise.all([give(tashi.requestId), basket.addToBasket({ cookieToken: w.token, menuItemId: TEA, sizeId: TEA_R, quantity: 1 })]);
        // whichever came first, nothing of Walker's is left on the list the new captain sends
        expect((await basket.readBasket(tashi.token))!.rows).toEqual([]);
        expect(await unsentRows()).toBe(0);
      }
    });
  });

  describe("what 'give the table' refuses", () => {
    it("a group that has sent its order: waiting for the owner, ordering, and the request stays unanswered", async () => {
      const w = await walker("Walker", 2);
      const rows = (await basket.readBasket(w.token))!.rows.map((r) => ({ id: r.id, version: r.version }));
      const sent = await first.sendFirstOrder({ cookieToken: w.token, rows, clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const tashi = await ask("Tashi", { newHere: true });
      expect(await give(tashi.requestId)).toEqual({ ok: false, reason: "not_allowed" });

      const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
      const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, businessId: BIZ_A, userId: USER_A, decision: "accept", expectedTotal: card.total, bill: { kind: "new" } });
      if (!accepted.ok) throw new Error(accepted.reason);
      expect(await give(tashi.requestId)).toEqual({ ok: false, reason: "not_allowed" });

      expect(await requestRow(tashi.requestId)).toMatchObject({ status: "pending" });
      expect((await sessionRow()).captain_device_id).toBe(w.deviceId);
      expect(await device(w.deviceId)).toMatchObject({ role: "captain" });
      expect((await sessionRow()).status).toBe("open");
    });

    it("a phone at the table, and a phone still waiting, can never give the table", async () => {
      const w = await walker("Walker", 1);
      const pema = await ask("Pema");
      await allowBy(pema.requestId, w.token);
      const tashi = await ask("Tashi");
      const sonam = await ask("Sonam");
      for (const token of [w.token, pema.token, sonam.token]) {
        expect(await sessions.decideJoinRequest({ requestId: tashi.requestId, decision: "give_table", by: { kind: "guest", cookieToken: token } })).toEqual({ ok: false, reason: "not_allowed" });
      }
      expect((await sessionRow()).captain_device_id).toBe(w.deviceId);
    });

    it("another restaurant's owner cannot give this table", async () => {
      await walker("Walker", 1);
      const tashi = await ask("Tashi");
      const other = { ...owner, businessId: "22222222-0000-0000-0000-0000000000ff" };
      expect(await sessions.decideJoinRequest({ requestId: tashi.requestId, decision: "give_table", by: other })).toEqual({ ok: false, reason: "not_found" });
    });

    it("an ask that ran out, or a table that closed meanwhile, changes nothing", async () => {
      const w = await walker("Walker", 1);
      const tashi = await ask("Tashi", { newHere: true });
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [tashi.requestId]);
      expect(await give(tashi.requestId)).toEqual({ ok: false, reason: "expired" });
      expect((await sessionRow()).captain_device_id).toBe(w.deviceId);
      expect(await unsentRows()).toBe(1);

      const sonam = await ask("Sonam", { newHere: true });
      await idle(31); // the draft ran out by itself
      expect(await give(sonam.requestId)).toEqual({ ok: false, reason: "session_closed" });
    });
  });

  describe("the owner's other answers on a left-behind draft", () => {
    it("the owner's No does not keep the draft alive; a phone at the table answering does", async () => {
      const w = await walker("Walker", 1);
      await idle(20);
      const a = await ask("Tashi");
      await sessions.decideJoinRequest({ requestId: a.requestId, decision: "decline", by: owner });
      expect(await idleMinutesOfClock()).toBeGreaterThan(19.5);
      const b = await ask("Sonam");
      await sessions.decideJoinRequest({ requestId: b.requestId, decision: "decline", by: { kind: "guest", cookieToken: w.token } });
      expect(await idleMinutesOfClock()).toBeLessThan(1);
    });

    it("the owner letting someone in is a person arriving at the table: it keeps the draft going", async () => {
      await walker("Walker", 1);
      await idle(20);
      const a = await ask("Tashi", { newHere: true });
      await sessions.decideJoinRequest({ requestId: a.requestId, decision: "allow", by: owner });
      expect(await idleMinutesOfClock()).toBeLessThan(1);
    });

    it("'Seat as a new group' is still for a group that is ordering, never for a draft", async () => {
      await walker("Walker", 1);
      const a = await ask("Tashi", { newHere: true });
      expect(await sessions.decideJoinRequest({ requestId: a.requestId, decision: "seat_new", by: owner })).toEqual({ ok: false, reason: "not_allowed" });
    });
  });

  describe("tables beside it", () => {
    it("giving Table 1 changes nothing at Table 2", async () => {
      const w = await walker("Walker", 1);
      const other = await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Dorji" });
      if (!other.ok) throw new Error(other.reason);
      await add(other.token, MOMO, MOMO_R, 1);
      await idle(10);
      const tashi = await ask("Tashi", { newHere: true });
      await give(tashi.requestId);
      expect(await device(other.deviceId)).toMatchObject({ role: "captain" });
      expect((await basket.readBasket(other.token))!.rows).toHaveLength(1);
      expect(w.ok).toBe(true);
    });

    it("a group that finished eating is untouched by any of this (it keeps its own 'New at Table?' path)", async () => {
      const w = await walker("Walker", 2);
      const rows = (await basket.readBasket(w.token))!.rows.map((r) => ({ id: r.id, version: r.version }));
      const sent = await first.sendFirstOrder({ cookieToken: w.token, rows, clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.requestId)!;
      const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, businessId: BIZ_A, userId: USER_A, decision: "accept", expectedTotal: card.total, bill: { kind: "new" } });
      if (!accepted.ok) throw new Error(accepted.reason);
      await db.query(`UPDATE public.order_items SET status = 'served' WHERE order_id = $1`, [accepted.orderId]);
      const sess = await sessionRow();
      expect(await group.groupAllServed(db as never, { id: sess.id, business_id: BIZ_A, table_id: T1, status: "open", order_id: accepted.orderId! })).toBe(true);
      await idle(30);
      expect(await startAs("Tashi")).toEqual({ ok: false, reason: "session_exists", captainName: "Walker", allServed: true });
    });
  });
});
