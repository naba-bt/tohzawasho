import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// Who is at the table (docs/plans/next-party-and-write-offs.md, 3.7 and 4.2; PR 6) against a REAL Postgres: migration
// 040's columns, when admitted_at and name_notice are set, the owner's read (readOwnerPeople), and that no other staff
// read ever carries a name. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const NEW_WORDS = 2;
// for the exploratory runs; quiet unless TEST_LOG is set
const log = (...a: unknown[]) => { if (process.env.TEST_LOG) console.log(...a); };

suite("who is at the table (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let resume: typeof import("@/lib/sessions/resume");
  let attention: typeof import("@/lib/staff/attention");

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
    resume = await import("@/lib/sessions/resume");
    attention = await import("@/lib/staff/attention");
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
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $2, 'Food')`, [CAT, BIZ_A]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $2, 'Pork Momo')`, [MOMO, CAT]);
    await db.query(`INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $2, 'Regular', 100)`, [MOMO_R, MOMO]);
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const owner = { businessId: BIZ_A, userId: USER_A };
  const start = async (nickname = "Pema", nameNotice: number | null = NEW_WORDS) => {
    const r = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname, nameNotice });
    if (!r.ok) throw new Error(r.reason);
    return r;
  };
  const ask = async (nickname: string, nameNotice: number | null = NEW_WORDS) => {
    const r = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname, nameNotice });
    if (!r.ok) throw new Error(r.reason);
    return r;
  };
  const allow = async (requestId: string, by: "captain" | "owner", captainToken?: string, decision: "allow" | "give_table" = "allow") => {
    const r = await sessions.decideJoinRequest({
      requestId,
      decision,
      by: by === "owner" ? { kind: "owner", audit: ownerAudit(), ...owner } : { kind: "guest", cookieToken: captainToken! },
    });
    if (!r.ok) throw new Error(r.reason);
  };
  // The table the owner sees: a draft is not shown to staff, so the captain sends the first order (awaiting the owner).
  async function sent(captainToken: string) {
    const added = await basket.addToBasket({ cookieToken: captainToken, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 });
    if (!added.ok) throw new Error(added.reason);
    const rows = (await basket.readBasket(captainToken))!.rows.map((r) => ({ id: r.id, version: r.version }));
    const r = await first.sendFirstOrder({ cookieToken: captainToken, rows, clientRequestId: `req-key-${Math.random().toString(36).slice(2, 10)}` });
    if (!r.ok) throw new Error(r.reason);
    return r;
  }
  const device = async (deviceId: string) =>
    (await db.query(`SELECT role, admitted_at, name_notice, nickname FROM public.table_session_devices WHERE id = $1`, [deviceId])).rows[0];
  const people = () => sessions.readOwnerPeople(BIZ_A);
  const only = <T,>(record: Record<string, T>): T => {
    const values = Object.values(record);
    expect(values).toHaveLength(1);
    return values[0];
  };

  describe("migration 040", () => {
    it("adds the columns, and a version must be a small positive number", async () => {
      const captain = await start();
      await expect(db.query(`UPDATE public.table_session_devices SET name_notice = 0 WHERE id = $1`, [captain.deviceId])).rejects.toThrow();
      await expect(db.query(`UPDATE public.table_access_requests SET name_notice = 99`)).resolves.toBeDefined(); // no rows yet
      const r = await ask("Karma");
      await expect(db.query(`UPDATE public.table_access_requests SET name_notice = 99 WHERE id = $1`, [r.requestId])).rejects.toThrow();
    });
  });

  describe("admitted_at and name_notice are set when they should be, and only then", () => {
    it("the captain is let in when it starts, with the words it gave its name under", async () => {
      const captain = await start("Pema");
      const d = await device(captain.deviceId);
      expect(d).toMatchObject({ role: "captain", name_notice: NEW_WORDS, nickname: "Pema" });
      expect(d.admitted_at).not.toBeNull();
    });

    it("a visitor is not let in yet; Allow (captain or owner) lets it in and never changes its name_notice", async () => {
      const captain = await start();
      const karma = await ask("Karma");
      const dorji = await ask("Dorji", null); // a page from before the release: no marker
      expect(await device(karma.deviceId)).toMatchObject({ role: "visitor", admitted_at: null, name_notice: NEW_WORDS });
      await allow(karma.requestId, "captain", captain.token);
      await allow(dorji.requestId, "owner");
      expect((await device(karma.deviceId)).admitted_at).not.toBeNull();
      expect(await device(dorji.deviceId)).toMatchObject({ role: "member", name_notice: null });
      expect((await device(dorji.deviceId)).admitted_at).not.toBeNull();
    });

    it("given the table, a phone is let in as captain; removed, it loses its join time", async () => {
      const captain = await start();
      const sonam = await ask("Sonam", null);
      await allow(sonam.requestId, "owner", undefined, "give_table");
      expect(await device(sonam.deviceId)).toMatchObject({ role: "captain", name_notice: null });
      expect((await device(sonam.deviceId)).admitted_at).not.toBeNull();
      // the earlier captain is out of the table but not shut out of the session: they may ask again
      expect(await device(captain.deviceId)).toMatchObject({ role: "visitor", admitted_at: null });

      const karma = await ask("Karma");
      await allow(karma.requestId, "owner");
      const r = await sessions.removeMember({
        sessionId: (await db.query(`SELECT session_id FROM public.table_session_devices WHERE id = $1`, [karma.deviceId])).rows[0].session_id,
        guestNumber: (await db.query(`SELECT guest_number FROM public.table_session_devices WHERE id = $1`, [karma.deviceId])).rows[0].guest_number,
        by: { kind: "owner", audit: ownerAudit(), ...owner },
      });
      expect(r).toEqual({ ok: true });
      expect(await device(karma.deviceId)).toMatchObject({ role: "visitor", admitted_at: null, name_notice: NEW_WORDS });
    });

    it("a resume request keeps its marker with its name, and approval copies both onto the phone", async () => {
      for (const [nickname, marker] of [["Pema again", NEW_WORDS], ["Old page", null]] as const) {
        await db.query(`TRUNCATE public.order_items, public.order_submissions, public.orders, public.table_session_events CASCADE`);
        await db.query(`DELETE FROM public.table_sessions`);
        const captain = await start("Pema");
        const request = await sent(captain.token);
        const card = (await first.listFirstOrderCards(BIZ_A))[0];
        expect((await first.decideFirstOrder({ audit: ownerAudit(), requestId: request.requestId, ...owner, decision: "accept", expectedTotal: card.total })).ok).toBe(true);
        await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'idle', closed_at = now(), last_activity_at = now() - interval '3 hours'`);
        const asked = await resume.requestResume({ cookieToken: captain.token, nickname, nameNotice: marker });
        if (!asked.ok) throw new Error(asked.reason);
        expect((await db.query(`SELECT name_notice FROM public.table_access_requests WHERE id = $1`, [asked.requestId])).rows[0].name_notice).toBe(marker);
        const tab = (await resume.listResumeCards(BIZ_A))[0];
        expect((await resume.decideResume({ audit: ownerAudit(), requestId: asked.requestId, ...owner, decision: "accept", expectedTotal: tab.tab_total })).ok).toBe(true);
        const d = await device(captain.deviceId);
        expect(d).toMatchObject({ role: "captain", nickname, name_notice: marker });
        expect(d.admitted_at).not.toBeNull();
        const shown = only((await people()).sessions).guests;
        expect(shown).toEqual([expect.objectContaining({ name: marker ? nickname : null, is_captain: true, started_order: false })]);
      }
    });
  });

  describe("a guest who is removed and asks again", () => {
    it("keeps the dishes it put on the list, under its name, and can change them", async () => {
      const captain = await start("Pema");
      const firstOrder = await sent(captain.token);
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect((await first.decideFirstOrder({ audit: ownerAudit(), requestId: firstOrder.requestId, ...owner, decision: "accept", expectedTotal: card.total })).ok).toBe(true);
      const sonam = await ask("Sonam");
      await allow(sonam.requestId, "captain", captain.token);
      const added = await basket.addToBasket({ cookieToken: sonam.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 2 });
      if (!added.ok) throw new Error(added.reason);
      const sessionId = (await db.query(`SELECT session_id FROM public.table_session_devices WHERE id = $1`, [sonam.deviceId])).rows[0].session_id;
      expect(await sessions.removeMember({ sessionId, guestNumber: 2, by: { kind: "owner", audit: ownerAudit(), ...owner } })).toEqual({ ok: true });

      // the same phone asks again (its cookie is the old device's) and is let in
      const again = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam", nameNotice: NEW_WORDS, cookieToken: sonam.token });
      if (!again.ok) throw new Error(again.reason);
      expect(again.deviceId).not.toBe(sonam.deviceId);
      await allow(again.requestId, "captain", captain.token);

      const list = (await basket.readBasket(again.token))!;
      expect(list.rows).toEqual([expect.objectContaining({ quantity: 2, mine: true, addedBy: { guestNumber: 3, nickname: "Sonam", left: false } })]);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.basket_items WHERE device_id = $1`, [sonam.deviceId])).rows[0].n).toBe(0);
      expect(await basket.updateBasketRow({ cookieToken: again.token, rowId: list.rows[0].id, delta: 1 })).toMatchObject({ ok: true, quantity: 3 });
    });
  });

  // Owner 2026-12-02 (plan next-party 3.9): a removed guest's dishes keep their name while the table is open, so nobody
  // can say an anonymous "Guest 3" ordered them; names are still deleted when the table closes.
  describe("the dishes of someone no longer at the table", () => {
    it("keep their name, marked as left, and follow the same phone when it asks again; no name is left once the table closes", async () => {
      const rounds = await import("@/lib/sessions/rounds");
      const tableOrder = await import("@/lib/sessions/table-order");
      const captain = await start("Pema");
      const firstOrder = await sent(captain.token);
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect((await first.decideFirstOrder({ audit: ownerAudit(), requestId: firstOrder.requestId, ...owner, decision: "accept", expectedTotal: card.total })).ok).toBe(true);
      const sonam = await ask("Sonam");
      await allow(sonam.requestId, "captain", captain.token);
      // Sonam sends a round of her own
      const added = await basket.addToBasket({ cookieToken: sonam.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 });
      if (!added.ok) throw new Error(added.reason);
      const rows = (await basket.readBasket(sonam.token))!.rows.filter((r) => r.mine).map((r) => ({ id: r.id, version: r.version }));
      const round = await rounds.sendRound({ cookieToken: sonam.token, rows, clientRequestId: "round-key-0009" });
      if (!round.ok) throw new Error(round.reason);
      const sonamsLine = async () => {
        const view = (await tableOrder.readTableOrder(captain.token))!;
        return view.rounds.flatMap((r) => r.lines).find((l) => l.addedBy?.nickname === "Sonam")?.addedBy;
      };
      const numberOf = async (deviceId: string) =>
        (await db.query(`SELECT guest_number FROM public.table_session_devices WHERE id = $1`, [deviceId])).rows[0].guest_number as number;
      expect(await sonamsLine()).toEqual({ guestNumber: 2, nickname: "Sonam", left: false });

      // removed: her sent dish is still hers, marked as left
      const sessionId = (await db.query(`SELECT session_id FROM public.table_session_devices WHERE id = $1`, [sonam.deviceId])).rows[0].session_id;
      expect(await sessions.removeMember({ sessionId, guestNumber: 2, by: { kind: "owner", audit: ownerAudit(), ...owner } })).toEqual({ ok: true });
      expect(await sonamsLine()).toEqual({ guestNumber: 2, nickname: "Sonam", left: true });
      // the owner's card lists her under "Left the table", with when
      let table = only((await people()).sessions);
      expect(table.left).toEqual([{ guest_number: 2, name: "Sonam", left_at: expect.any(String) }]);
      expect(table.guests.map((g) => g.name)).toEqual(["Pema"]);
      // she asks again (her old record is retired): her sent dish follows her phone to its new record, still "Sonam",
      // never an anonymous guest, and still marked as left while she waits
      const again = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam", nameNotice: NEW_WORDS, cookieToken: sonam.token });
      if (!again.ok) throw new Error(again.reason);
      expect(await device(sonam.deviceId)).toMatchObject({ role: "removed", nickname: "Sonam" });
      expect(await sonamsLine()).toEqual({ guestNumber: await numberOf(again.deviceId), nickname: "Sonam", left: true });
      // and on the owner's card she is waiting to join now, not listed twice
      table = only((await people()).sessions);
      expect(table.left).toEqual([]);
      expect(table.waiting.map((w) => w.name)).toEqual(["Sonam"]);
      // told No this time: she is listed as having left again (her removed record, with when), not forgotten
      expect((await sessions.decideJoinRequest({ requestId: again.requestId, decision: "decline", by: { kind: "guest", cookieToken: captain.token } })).ok).toBe(true);
      table = only((await people()).sessions);
      expect(table.left).toEqual([{ guest_number: 2, name: "Sonam", left_at: expect.any(String) }]);
      expect(table.waiting).toEqual([]);
      // asks once more and is let in: back at the table, so no longer listed as having left
      const third = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam", nameNotice: NEW_WORDS, cookieToken: again.token });
      if (!third.ok) throw new Error(third.reason);
      await allow(third.requestId, "captain", captain.token);
      table = only((await people()).sessions);
      expect(table.left).toEqual([]);
      expect(table.guests.map((g) => g.name)).toEqual(["Pema", "Sonam"]);
      // her row on the owner's card says she was removed earlier, and as which guest (followed by phone, two asks back)
      const removedAt = (await db.query(`SELECT max(created_at) AS at FROM public.table_session_events WHERE device_id = $1 AND kind = 'removed'`, [sonam.deviceId])).rows[0].at;
      expect(table.guests.find((g) => g.name === "Sonam")).toMatchObject({ removed_at: removedAt, was_guest: 2 });
      expect(table.guests.find((g) => g.name === "Pema")).toMatchObject({ removed_at: null, was_guest: null });

      // let in again: her earlier dish is hers, the person at the table now (not a second "Sonam (left the table)"),
      // because it moved with her phone, not because of her name
      const nowAt = await numberOf(third.deviceId);
      const view = (await tableOrder.readTableOrder(captain.token))!;
      expect(view.rounds.flatMap((r) => r.lines).filter((l) => l.addedBy?.nickname === "Sonam").map((l) => l.addedBy)).toEqual([
        { guestNumber: nowAt, nickname: "Sonam", left: false },
      ]);
      expect((await db.query(`SELECT added_by_device_id FROM public.order_items WHERE business_id = $1 AND added_by_device_id IN ($2, $3)`, [BIZ_A, sonam.deviceId, third.deviceId])).rows)
        .toEqual([{ added_by_device_id: third.deviceId }]);
      // and it is still hers to take back while it is not started (Hemanth on #169): rights follow the phone
      const herView = (await tableOrder.readTableOrder(third.token))!;
      const herLine = herView.rounds.flatMap((r) => r.lines).find((l) => l.addedBy?.nickname === "Sonam")!;
      expect(herLine.mine).toBe(true);
      expect(await rounds.cancelMyLine({ cookieToken: third.token, lineId: herLine.id })).toEqual({ ok: true });

      // the table closes: every name is deleted, the retired record's too
      await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.table_session_devices WHERE nickname IS NOT NULL`)).rows[0].n).toBe(0);
    });
  });

  // Hemanth on #169: common names (Sonam, Karma, Pema) are often shared. Dishes follow the phone, never the name.
  describe("a different guest with the same name", () => {
    it("is never given the dishes of the one who was removed", async () => {
      const rounds = await import("@/lib/sessions/rounds");
      const tableOrder = await import("@/lib/sessions/table-order");
      const captain = await start("Pema");
      const firstOrder = await sent(captain.token);
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect((await first.decideFirstOrder({ audit: ownerAudit(), requestId: firstOrder.requestId, ...owner, decision: "accept", expectedTotal: card.total })).ok).toBe(true);
      const sonam = await ask("Sonam");
      await allow(sonam.requestId, "captain", captain.token);
      const added = await basket.addToBasket({ cookieToken: sonam.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 });
      if (!added.ok) throw new Error(added.reason);
      const rows = (await basket.readBasket(sonam.token))!.rows.filter((r) => r.mine).map((r) => ({ id: r.id, version: r.version }));
      const round = await rounds.sendRound({ cookieToken: sonam.token, rows, clientRequestId: "round-key-same-1" });
      if (!round.ok) throw new Error(round.reason);
      const sessionId = (await db.query(`SELECT session_id FROM public.table_session_devices WHERE id = $1`, [sonam.deviceId])).rows[0].session_id;
      expect(await sessions.removeMember({ sessionId, guestNumber: 2, by: { kind: "owner", audit: ownerAudit(), ...owner } })).toEqual({ ok: true });
      // another phone, another person, also called Sonam, joins
      const other = await ask("Sonam");
      await allow(other.requestId, "captain", captain.token);
      const otherNumber = (await db.query(`SELECT guest_number FROM public.table_session_devices WHERE id = $1`, [other.deviceId])).rows[0].guest_number;
      expect(otherNumber).not.toBe(2);
      // the owner still sees the removed Sonam under "Left the table", and the new Sonam is not "back"
      const table = only((await people()).sessions);
      expect(table.left).toEqual([{ guest_number: 2, name: "Sonam", left_at: expect.any(String) }]);
      expect(table.guests.find((g) => g.guest_number === otherNumber)).toMatchObject({ name: "Sonam", removed_at: null, was_guest: null });
      // the removed Sonam's dish stays hers, marked as left; the new Sonam has none and cannot take it back
      const view = (await tableOrder.readTableOrder(other.token))!;
      const line = view.rounds.flatMap((r) => r.lines).find((l) => l.addedBy?.nickname === "Sonam")!;
      expect(line.addedBy).toEqual({ guestNumber: 2, nickname: "Sonam", left: true });
      expect(line.mine).toBe(false);
      expect(await rounds.cancelMyLine({ cookieToken: other.token, lineId: line.id })).toMatchObject({ ok: false });
    });
  });

  // Dechen on #169: with D20 a member may send the first order; removing them while it waits must not leave the table
  // stuck "waiting for staff" (the request was cancelled, the send stayed held, no owner card was left).
  describe("a member who sent the first order is removed while it waits for the owner", () => {
    it("the first order is withdrawn: the dishes go back to the list, the table is a draft, and the others can send it", async () => {
      const captain = await start("Pema");
      const karma = await ask("Karma");
      await allow(karma.requestId, "captain", captain.token);
      const added = await basket.addToBasket({ cookieToken: karma.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 2 });
      if (!added.ok) throw new Error(added.reason);
      const rows = (await basket.readBasket(karma.token))!.rows.map((r) => ({ id: r.id, version: r.version }));
      const sentByKarma = await first.sendFirstOrder({ cookieToken: karma.token, rows, clientRequestId: "req-key-karma-01" });
      if (!sentByKarma.ok) throw new Error(sentByKarma.reason);
      const sessionId = (await db.query(`SELECT session_id FROM public.table_session_devices WHERE id = $1`, [karma.deviceId])).rows[0].session_id;
      expect((await db.query(`SELECT status FROM public.table_sessions WHERE id = $1`, [sessionId])).rows[0].status).toBe("awaiting_staff");
      const karmasCard = (await first.listFirstOrderCards(BIZ_A))[0];
      expect(karmasCard).toBeDefined();

      // Pema (who joined first) removes Karma
      expect(await sessions.removeMember({ sessionId, guestNumber: 2, by: { kind: "guest", cookieToken: captain.token } })).toEqual({ ok: true });

      expect((await db.query(`SELECT status FROM public.table_sessions WHERE id = $1`, [sessionId])).rows[0].status).toBe("draft");
      expect((await db.query(`SELECT status FROM public.order_submissions WHERE id = $1`, [sentByKarma.submissionId])).rows[0].status).toBe("cancelled");
      expect(await first.listFirstOrderCards(BIZ_A)).toEqual([]);
      // the owner's Accept, tapped in the same moment on a screen that still showed the card, is told the group changed
      // it (Hemanth on #169), not that the table closed
      expect(await first.decideFirstOrder({ audit: ownerAudit(), requestId: sentByKarma.requestId, ...owner, decision: "accept", expectedTotal: karmasCard.total }))
        .toEqual({ ok: false, reason: "withdrawn" });
      const list = (await basket.readBasket(captain.token))!;
      expect(list.locked).toBe(false);
      expect(list.rows).toEqual([expect.objectContaining({ quantity: 2, version: 2, addedBy: { guestNumber: 2, nickname: "Karma", left: true } })]);
      // not stuck: Pema sends the list, and it reaches the owner
      const again = await first.sendFirstOrder({ cookieToken: captain.token, rows: list.rows.map((r) => ({ id: r.id, version: r.version })), clientRequestId: "req-key-pema-01" });
      expect(again.ok).toBe(true);
      expect(await first.listFirstOrderCards(BIZ_A)).toHaveLength(1);
    });
  });

  // Dechen on #169: a phone removed twice, the second time after it was let back in, is one person: one row.
  describe("a phone removed, let back in, removed again and then told No", () => {
    it("is listed once under 'Left the table', by its latest removal", async () => {
      const captain = await start("Pema");
      const firstOrder = await sent(captain.token);
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect((await first.decideFirstOrder({ audit: ownerAudit(), requestId: firstOrder.requestId, ...owner, decision: "accept", expectedTotal: card.total })).ok).toBe(true);
      const sonam = await ask("Sonam");
      await allow(sonam.requestId, "captain", captain.token);
      const sessionId = (await db.query(`SELECT session_id FROM public.table_session_devices WHERE id = $1`, [sonam.deviceId])).rows[0].session_id;
      const numberOf = async (deviceId: string) =>
        (await db.query(`SELECT guest_number FROM public.table_session_devices WHERE id = $1`, [deviceId])).rows[0].guest_number as number;

      // removed, asks again, let in
      expect(await sessions.removeMember({ sessionId, guestNumber: 2, by: { kind: "owner", audit: ownerAudit(), ...owner } })).toEqual({ ok: true });
      const second = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam", nameNotice: NEW_WORDS, cookieToken: sonam.token });
      if (!second.ok) throw new Error(second.reason);
      await allow(second.requestId, "captain", captain.token);
      const secondNumber = await numberOf(second.deviceId);
      // removed again, asks once more, told No
      expect(await sessions.removeMember({ sessionId, guestNumber: secondNumber, by: { kind: "owner", audit: ownerAudit(), ...owner } })).toEqual({ ok: true });
      const third = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam", nameNotice: NEW_WORDS, cookieToken: second.token });
      if (!third.ok) throw new Error(third.reason);
      expect((await sessions.decideJoinRequest({ requestId: third.requestId, decision: "decline", by: { kind: "guest", cookieToken: captain.token } })).ok).toBe(true);

      const table = only((await people()).sessions);
      expect(table.left).toEqual([{ guest_number: secondNumber, name: "Sonam", left_at: expect.any(String) }]);
      expect(table.guests.map((g) => g.name)).toEqual(["Pema"]);
      expect(table.waiting).toEqual([]);
    });
  });

  // Hemanth on #169: a phone that was only waiting and was turned away never joined, so it is not "Left the table".
  describe("a phone turned away while it waited", () => {
    it("is not listed as having left the table", async () => {
      const captain = await start("Pema");
      await sent(captain.token);
      const tashi = await ask("Tashi");
      const sessionId = (await db.query(`SELECT session_id FROM public.table_session_devices WHERE id = $1`, [tashi.deviceId])).rows[0].session_id;
      expect(await sessions.removeMember({ sessionId, guestNumber: 2, by: { kind: "guest", cookieToken: captain.token } })).toEqual({ ok: true });
      const table = only((await people()).sessions);
      expect(table.left).toEqual([]);
      expect(table.waiting).toEqual([]);
      expect((await db.query(`SELECT kind FROM public.table_session_events WHERE device_id = $1 ORDER BY created_at DESC LIMIT 1`, [tashi.deviceId])).rows[0].kind).toBe("turned_away");
    });
  });

  describe("a guest who is removed while a send of theirs waits for the owner", () => {
    it("the send is withdrawn: its dishes go back to the list, and are theirs again when they rejoin", async () => {
      const rounds = await import("@/lib/sessions/rounds");
      const captain = await start("Pema");
      const firstOrder = await sent(captain.token);
      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      expect((await first.decideFirstOrder({ audit: ownerAudit(), requestId: firstOrder.requestId, ...owner, decision: "accept", expectedTotal: card.total })).ok).toBe(true);
      const sonam = await ask("Sonam");
      await allow(sonam.requestId, "captain", captain.token);

      // Sonam sends a large order: it waits for the owner, its rows held by the send
      await db.query(`UPDATE public.business_settings SET large_order_value = 50 WHERE business_id = $1`, [BIZ_A]);
      const added = await basket.addToBasket({ cookieToken: sonam.token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 2 });
      if (!added.ok) throw new Error(added.reason);
      const rows = (await basket.readBasket(sonam.token))!.rows.map((r) => ({ id: r.id, version: r.version }));
      const round = await rounds.sendRound({ cookieToken: sonam.token, rows, clientRequestId: "round-key-0001" });
      if (!round.ok || round.status !== "waiting") throw new Error(`expected a waiting round: ${JSON.stringify(round)}`);
      expect(await rounds.listLargeOrderCards(BIZ_A)).toHaveLength(1);

      // the owner removes her: the waiting send is withdrawn, not left held with no card to answer
      const sessionId = (await db.query(`SELECT session_id FROM public.table_session_devices WHERE id = $1`, [sonam.deviceId])).rows[0].session_id;
      expect(await sessions.removeMember({ sessionId, guestNumber: 2, by: { kind: "owner", audit: ownerAudit(), ...owner } })).toEqual({ ok: true });
      expect(await rounds.listLargeOrderCards(BIZ_A)).toEqual([]);
      expect((await db.query(`SELECT status FROM public.order_submissions WHERE id = $1`, [round.submissionId])).rows[0].status).toBe("cancelled");
      const back = (await basket.readBasket(captain.token))!.rows;
      log("the list after the removal:", back);
      expect(back).toEqual([expect.objectContaining({ quantity: 2, mine: false, version: 2 })]); // back, and an old send of them is refused

      // she asks again and is let in: the dishes are hers again
      const again = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Sonam", nameNotice: NEW_WORDS, cookieToken: sonam.token });
      if (!again.ok) throw new Error(again.reason);
      await allow(again.requestId, "captain", captain.token);
      const list = (await basket.readBasket(again.token))!;
      expect(list.rows).toEqual([expect.objectContaining({ quantity: 2, mine: true, addedBy: { guestNumber: 3, nickname: "Sonam", left: false } })]);
    });
  });

  describe("the owner's read", () => {
    it("lists each table's guests by name, the captain and when each came in, and who is waiting", async () => {
      const captain = await start("Pema");
      const karma = await ask("Karma");
      await allow(karma.requestId, "captain", captain.token);
      const request = await sent(captain.token);
      const sonam = await ask("Sonam");

      const read = await people();
      const table = only(read.sessions);
      expect(table.guests).toEqual([
        { guest_number: 1, name: "Pema", is_captain: true, joined_at: expect.any(String), started_order: true, removed_at: null, was_guest: null },
        { guest_number: 2, name: "Karma", is_captain: false, joined_at: expect.any(String), started_order: false, removed_at: null, was_guest: null },
      ]);
      expect(table.waiting).toEqual([{ guest_number: 3, name: "Sonam", asked_at: expect.any(String) }]); // named before being let in
      expect(read.requests[request.requestId]).toEqual({ name: "Pema", captain_name: "Pema", group_size: 2 });
      expect(read.requests[sonam.requestId]).toEqual({ name: "Sonam", captain_name: "Pema", group_size: 2 });
    });

    it("never shows a name given under the older words, even after the phone is let in or given the table", async () => {
      const captain = await start("Pema", null); // started on a page from before the release
      const karma = await ask("Karma", null); // asked before the release, allowed after
      await allow(karma.requestId, "owner");
      await sent(captain.token);
      const table = only((await people()).sessions);
      expect(table.guests.map((g) => g.name)).toEqual([null, null]);
      expect(table.guests[1].joined_at).not.toBeNull(); // the join time is still known
      expect(JSON.stringify(await people())).not.toMatch(/Pema|Karma/);
    });

    it("is for one restaurant only, and a closed table has no names left to give", async () => {
      const captain = await start("Pema");
      await sent(captain.token);
      expect(await sessions.readOwnerPeople(BIZ_B)).toEqual({ sessions: {}, requests: {} });
      await sessions.closeTableSession({ audit: ownerAudit(), ...owner, tableId: T1, reason: "owner_closed" });
      expect(await people()).toEqual({ sessions: {}, requests: {} });
      expect((await db.query(`SELECT 1 FROM public.table_session_devices WHERE nickname IS NOT NULL`)).rowCount).toBe(0);
    });
  });

  describe("no other staff read carries a name (T24, still true outside the owner's board)", () => {
    it("sessions, join cards, first-order cards and the alert bell stay name-free", async () => {
      const captain = await start("Pema");
      const karma = await ask("Karma");
      await allow(karma.requestId, "captain", captain.token);
      await sent(captain.token);
      const sonam = await ask("Sonam");
      await db.query(`UPDATE public.table_access_requests SET created_at = created_at - interval '2 minutes' WHERE id = $1`, [sonam.requestId]);

      const reads = {
        sessions: await sessions.readStaffSessions(BIZ_A),
        joins: await sessions.listOwnerRequests(BIZ_A),
        firstOrders: await first.listFirstOrderCards(BIZ_A),
        bellOwner: await attention.readAttention({ ...owner, role: "restaurant-owner" }),
        bellWaiter: await attention.readAttention({ ...owner, role: "waiter" }),
        bellKitchen: await attention.readAttention({ ...owner, role: "kitchen" }),
      };
      expect(reads.joins).toHaveLength(1);
      expect(reads.firstOrders).toHaveLength(1);
      expect(JSON.stringify(reads)).not.toMatch(/Pema|Karma|Sonam/);
      expect(JSON.stringify(await sessions.readOwnerPeople(BIZ_A))).toMatch(/Pema/); // the owner's read does have them
    });
  });
});
