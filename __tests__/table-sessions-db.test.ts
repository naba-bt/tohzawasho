import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// Table sessions against a REAL Postgres: the one-live-session index, the close trigger that clears
// names, and the expiry function live in SQL (migration 017), so a fake would prove nothing. Same
// harness as stations-db.test.ts; it runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

type Service = typeof import("@/lib/sessions/service");

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";

suite("table sessions (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let svc: Service;
  let closePool: () => Promise<void>;

  const migrationFiles = () =>
    readdirSync(path.join(process.cwd(), "db", "local"))
      .filter((f) => f.endsWith(".sql") && f !== "002_seed.sql")
      .sort();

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
    for (const file of migrationFiles()) {
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
    }
    svc = await import("@/lib/sessions/service");
    const dbModule = await import("@/lib/db");
    closePool = () => dbModule.pool.end();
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
      `TRUNCATE public.table_session_events, public.restaurant_tables, public.business_information,
                public.user_profiles, public.users CASCADE`,
    );
    for (const [user, name] of [
      [USER_A, "a"],
      [USER_B, "b"],
    ]) {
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
    for (const [id, n] of [[T1, "T1"], [T2, "T2"]]) {
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, $3)`, [id, BIZ_A, n]);
    }
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const start = (nickname = "Pema", table = T1, cookieToken?: string) =>
    svc.startDraft({ businessId: BIZ_A, tableId: table, nickname, cookieToken });
  const join = (nickname = "Dorji", table = T1, cookieToken?: string) =>
    svc.requestJoin({ businessId: BIZ_A, tableId: table, nickname, cookieToken });
  const owner = { kind: "owner" as const, userId: USER_A, businessId: BIZ_A, audit: ownerAudit() };

  async function draft(nickname = "Pema") {
    const r = await start(nickname);
    if (!r.ok) throw new Error(`draft failed: ${r.reason}`);
    return r;
  }
  async function joiner(nickname = "Dorji") {
    const r = await join(nickname);
    if (!r.ok) throw new Error(`join failed: ${r.reason}`);
    return r;
  }
  const backdate = (sql: string, params: unknown[] = []) => db.query(sql, params);
  const namesInDb = async () =>
    (await db.query(`SELECT nickname FROM public.table_session_devices WHERE nickname IS NOT NULL`)).rowCount;

  describe("starting a draft", () => {
    it("is refused while customer ordering is off or paused, and for a table that is not the restaurant's", async () => {
      await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = false WHERE business_id = $1`, [BIZ_A]);
      expect(await start()).toEqual({ ok: false, reason: "not_available" });
      await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true, ordering_paused = true WHERE business_id = $1`, [BIZ_A]);
      expect(await start()).toEqual({ ok: false, reason: "not_available" });
      await db.query(`UPDATE public.business_settings SET ordering_paused = false WHERE business_id = $1`, [BIZ_A]);
      expect(await svc.startDraft({ businessId: BIZ_B, tableId: T1, nickname: "X" })).toEqual({ ok: false, reason: "table_unknown" });
      await db.query(`UPDATE public.restaurant_tables SET is_active = false WHERE id = $1`, [T2]);
      expect(await start("Pema", T2)).toEqual({ ok: false, reason: "table_unknown" });
    });

    it("makes the first phone the captain, Guest 1, and stores only a hash of its cookie", async () => {
      const r = await draft("Pema");
      expect(r.guestNumber).toBe(1);
      const { rows } = await db.query(
        `SELECT d.role, d.nickname, d.guest_number, d.verified_by, d.token_hash, s.status, s.captain_device_id, d.id
           FROM public.table_session_devices d JOIN public.table_sessions s ON s.id = d.session_id`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ role: "captain", nickname: "Pema", guest_number: 1, verified_by: "draft_start", status: "draft" });
      expect(rows[0].captain_device_id).toBe(rows[0].id);
      expect(rows[0].token_hash).not.toBe(r.token);
      expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("checks the name: required, trimmed, at most 20 characters", async () => {
      expect(await start("   ")).toEqual({ ok: false, reason: "bad_name" });
      expect(await start("x".repeat(21))).toEqual({ ok: false, reason: "bad_name" });
      const ok = await start("  Pema   Dorji ");
      expect(ok.ok).toBe(true);
      expect((await db.query(`SELECT nickname FROM public.table_session_devices`)).rows[0].nickname).toBe("Pema Dorji");
    });

    it("lets only one of two simultaneous first Adds win", async () => {
      const results = await Promise.all([start("A"), start("B"), start("C")]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "session_exists")).toBe(true);
      expect((await db.query(`SELECT 1 FROM public.table_sessions WHERE status <> 'closed'`)).rowCount).toBe(1);
    });

    it("tells a phone that finds the table taken who started the order, so it can say whose order it asks to join", async () => {
      await start("Pema");
      expect(await start("Dorji")).toEqual({ ok: false, reason: "session_exists", captainName: "Pema" });
      // once the session closes the names are gone, and so is the answer
      await db.query(`UPDATE public.table_sessions SET status = 'closed', closed_at = now(), close_reason = 'owner_closed'`);
      expect((await start("Dorji")).ok).toBe(true);
    });

    it("tells the pre-join screen only whether the table has an order", async () => {
      expect(await svc.tableHasLiveSession(T1)).toBe(false);
      await draft();
      expect(await svc.tableHasLiveSession(T1)).toBe(true);
      expect(await svc.tableHasLiveSession(T2)).toBe(false);
    });

    it("allows at most 5 new drafts per table in 10 minutes", async () => {
      for (let i = 0; i < 5; i++) {
        const r = await draft(`P${i}`);
        await svc.closeTableSession({ audit: ownerAudit(), businessId: BIZ_A, tableId: T1, userId: USER_A, reason: "owner_closed" });
        expect(r.ok).toBe(true);
      }
      expect(await start("P6")).toEqual({ ok: false, reason: "too_many_drafts" });
      await db.query(`UPDATE public.table_sessions SET created_at = now() - interval '11 minutes'`);
      expect((await start("P7")).ok).toBe(true);
    });
  });

  describe("asking to join", () => {
    it("needs a live session, numbers the guests in order and shows everyone at the table the ask", async () => {
      expect(await join()).toEqual({ ok: false, reason: "no_session" });
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      const karma = await joiner("Karma");
      expect([dorji.guestNumber, karma.guestNumber]).toEqual([2, 3]);

      // a phone that is not admitted learns nothing about the other guests, only the name of the person whose order it asked to join
      expect(await svc.readMemberView(dorji.token)).toEqual({ state: "visitor", guestNumber: 2, waiting: true, answer: "pending", newHere: false, nickname: "Dorji", captainName: "Pema", declinedBy: null });

      const view = await svc.readMemberView(captain.token);
      if (view.state !== "member") throw new Error("captain should be a member");
      expect(view.you).toEqual({ guestNumber: 1, nickname: "Pema", isCaptain: true, canSend: true }); // the captain may send the first order
      expect(view.members).toEqual([{ guestNumber: 1, nickname: "Pema", isCaptain: true, canRemove: false }]);
      expect(view.joinRequests.map((r) => [r.guestNumber, r.nickname])).toEqual([[2, "Dorji"], [3, "Karma"]]);

      // once Dorji is in, Dorji sees Karma's ask too, and may answer it (plan next-party 3.9, D19)
      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      const dorjiView = await svc.readMemberView(dorji.token);
      if (dorjiView.state !== "member") throw new Error("dorji should be a member");
      expect(dorjiView.you).toMatchObject({ isCaptain: false, canSend: true }); // and may send the first order
      expect(dorjiView.joinRequests.map((r) => r.nickname)).toEqual(["Karma"]);
      expect(await svc.decideJoinRequest({ requestId: karma.requestId, decision: "allow", by: { kind: "guest", cookieToken: dorji.token } })).toEqual({ ok: true, decision: "allow" });
      // a phone still waiting cannot answer anyone, and only the owner gives the table
      const sonam = await joiner("Sonam");
      const tashi = await joiner("Tashi");
      expect(await svc.decideJoinRequest({ requestId: tashi.requestId, decision: "allow", by: { kind: "guest", cookieToken: sonam.token } })).toEqual({ ok: false, reason: "not_allowed" });
      expect(await svc.decideJoinRequest({ requestId: tashi.requestId, decision: "give_table", by: { kind: "guest", cookieToken: dorji.token } })).toEqual({ ok: false, reason: "not_allowed" });
    });

    // Owner 2026-12-02 (plan next-party 3.9): the limit is for asks the table did not let in, so a big group is never stuck.
    it("a group of any size gets in: friends who were let in, and the first order, do not use up the limit", async () => {
      const captain = await draft("Pema");
      for (const friend of ["Karma", "Sonam", "Dorji", "Tashi", "Yeshi", "Kinley", "Nima"]) {
        const asked = await join(friend);
        expect(asked).toMatchObject({ ok: true });
        if (!asked.ok) return;
        expect(await svc.decideJoinRequest({ requestId: asked.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } })).toEqual({ ok: true, decision: "allow" });
      }
      const view = await svc.readMemberView(captain.token);
      expect(view.state === "member" && view.members.length).toBe(8);
    });

    it("limits requests: 3 open per table and 5 per 10 minutes", async () => {
      await draft();
      await joiner("A");
      await joiner("B");
      await joiner("C");
      expect(await join("D")).toEqual({ ok: false, reason: "too_many_requests" });
    });
  });

  describe("answers", () => {
    it("the captain's Allow admits the guest; the first answer wins", async () => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      const allowed = await svc.decideJoinRequest({
        requestId: dorji.requestId,
        decision: "allow",
        by: { kind: "guest", cookieToken: captain.token },
      });
      expect(allowed).toEqual({ ok: true, decision: "allow" });

      const view = await svc.readMemberView(dorji.token);
      if (view.state !== "member") throw new Error("admitted");
      expect(view.members.map((m) => m.nickname)).toEqual(["Pema", "Dorji"]);
      expect(view.you.isCaptain).toBe(false);

      const again = await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "decline", by: owner });
      expect(again).toEqual({ ok: false, reason: "already_answered" });
      expect((await svc.readMemberView(dorji.token)).state).toBe("member");
    });

    it("only the table's captain or this restaurant's owner may answer", async () => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      const karma = await joiner("Karma");
      const byGuest = await svc.decideJoinRequest({
        requestId: karma.requestId,
        decision: "allow",
        by: { kind: "guest", cookieToken: dorji.token },
      });
      expect(byGuest).toEqual({ ok: false, reason: "not_allowed" });
      const otherOwner = await svc.decideJoinRequest({
        requestId: karma.requestId,
        decision: "allow",
        by: { kind: "owner", audit: ownerAudit(), userId: USER_B, businessId: BIZ_B },
      });
      expect(otherOwner).toEqual({ ok: false, reason: "not_found" });
      const captainGives = await svc.decideJoinRequest({
        requestId: karma.requestId,
        decision: "give_table",
        by: { kind: "guest", cookieToken: captain.token },
      });
      expect(captainGives).toEqual({ ok: false, reason: "not_allowed" });
      expect((await svc.readMemberView(karma.token)).state).toBe("visitor");
    });

    it("the owner's answers are in the activity log, a guest's are not, and no guest is named", async () => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      const karma = await joiner("Karma");
      const mark = (await db.query(`SELECT coalesce(max(id), 0)::int AS id FROM public.audit_log`)).rows[0].id as number;
      const logged = async (action: string) => (await db.query(`SELECT * FROM public.audit_log WHERE action = $1 AND id > $2 ORDER BY id`, [action, mark])).rows;

      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      expect(await logged("session.join.decide")).toHaveLength(0); // the table's own answer is a guest action

      expect(await svc.decideJoinRequest({ requestId: karma.requestId, decision: "decline", by: owner })).toEqual({ ok: true, decision: "decline" });
      const [join] = await logged("session.join.decide");
      expect(join).toMatchObject({ actor_id: USER_A, business_id: BIZ_A, target_type: "table", detail: { decision: "declined" } });
      expect(join.target_label).toMatch(/^Table /);

      const sessionId = (await db.query(`SELECT id FROM public.table_sessions WHERE status <> 'closed'`)).rows[0].id as string;
      expect(await svc.removeMember({ sessionId, guestNumber: 2, by: owner })).toEqual({ ok: true });
      const [removed] = await logged("session.guest.remove");
      expect(removed).toMatchObject({ actor_id: USER_A, business_id: BIZ_A });

      await db.query(`UPDATE public.table_session_devices SET blocked_until = now() + interval '1 day' WHERE table_id = $1`, [T1]);
      expect((await svc.unblockTablePhones({ audit: ownerAudit(), businessId: BIZ_A, tableId: T1, userId: USER_A })).unblocked).toBeGreaterThan(0);
      expect(await logged("session.phones.unblock")).toHaveLength(1);
      expect((await svc.unblockTablePhones({ audit: ownerAudit(), businessId: BIZ_A, tableId: T1, userId: USER_A })).unblocked).toBe(0);
      expect(await logged("session.phones.unblock")).toHaveLength(1); // nothing to unblock, nothing recorded

      expect(await svc.closeTableSession({ audit: ownerAudit(), businessId: BIZ_A, tableId: T1, userId: USER_A, reason: "owner_closed" })).toEqual({ closed: true });
      expect(await logged("session.close")).toHaveLength(1);
      expect(JSON.stringify(await logged("session.close"))).not.toMatch(/Pema|Dorji|Karma/);
    });

    it("refuses an answer after the request expired", async () => {
      const captain = await draft();
      const dorji = await joiner();
      await backdate(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second'`);
      const late = await svc.decideJoinRequest({
        requestId: dorji.requestId,
        decision: "allow",
        by: { kind: "guest", cookieToken: captain.token },
      });
      expect(late).toEqual({ ok: false, reason: "expired" });
      expect((await svc.readMemberView(dorji.token)).state).toBe("visitor");
    });

    it("a No tells that phone who said it, and the phone may ask again", async () => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "decline", by: { kind: "guest", cookieToken: captain.token } });
      expect(await svc.readMemberView(dorji.token)).toEqual({ state: "visitor", guestNumber: 2, waiting: false, answer: "captain_declined", newHere: false, nickname: "Dorji", captainName: "Pema", declinedBy: "Pema" });

      // nothing waits for the captain any more, and the friend's second ask is a new one (new guest number, new cookie)
      const again = await join("Dorji", T1, dorji.token);
      if (!again.ok) throw new Error(`asking again failed: ${again.reason}`);
      expect(again.requestId).not.toBe(dorji.requestId);
      expect(again.guestNumber).toBe(3);
      expect(await svc.readMemberView(again.token)).toMatchObject({ state: "visitor", waiting: true, answer: "pending" });
      // the old cookie is retired: it is no longer anyone at the table
      expect(await svc.readMemberView(dorji.token)).toEqual({ state: "none" });

      const seen = await svc.readMemberView(captain.token);
      if (seen.state !== "member") throw new Error("captain should be a member");
      expect(seen.joinRequests.map((r) => [r.guestNumber, r.nickname])).toEqual([[3, "Dorji"]]);

      await svc.decideJoinRequest({ requestId: again.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      const admitted = await svc.readMemberView(again.token);
      if (admitted.state !== "member") throw new Error("admitted");
      expect(admitted.members.map((m) => m.nickname)).toEqual(["Pema", "Dorji"]);
    });

    it("tells the phone when the owner said no, or when nobody answered in time, and either may ask again", async () => {
      await draft("Pema");
      const dorji = await joiner("Dorji");
      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "decline", by: owner });
      expect(await svc.readMemberView(dorji.token)).toMatchObject({ state: "visitor", waiting: false, answer: "owner_declined" });

      const karma = await joiner("Karma");
      await backdate(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 second' WHERE id = $1`, [karma.requestId]);
      expect(await svc.readMemberView(karma.token)).toMatchObject({ state: "visitor", waiting: false, answer: "expired" });
      expect((await join("Karma", T1, karma.token)).ok).toBe(true);
    });

    it("a phone that still waits for an answer cannot pile up asks, and asking again stays under the table's limits", async () => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      expect(await join("Dorji", T1, dorji.token)).toEqual({ ok: false, reason: "already_waiting" });

      // declined again and again: the 5 asks in 10 minutes stop it
      let token = dorji.token;
      let requestId = dorji.requestId;
      let last: Awaited<ReturnType<typeof join>> | null = null;
      for (let i = 0; i < 6; i++) {
        await svc.decideJoinRequest({ requestId, decision: "decline", by: { kind: "guest", cookieToken: captain.token } });
        last = await join("Dorji", T1, token);
        if (!last.ok) break;
        token = last.token;
        requestId = last.requestId;
      }
      expect(last).toEqual({ ok: false, reason: "too_many_requests" });
    });

    it("someone the captain removed after letting them in is told, may ask again, and is let in only if the captain allows", async () => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      const sessionId = (await db.query(`SELECT id FROM public.table_sessions WHERE status <> 'closed'`)).rows[0].id;
      expect(await svc.removeMember({ sessionId, guestNumber: dorji.guestNumber, by: { kind: "guest", cookieToken: captain.token } })).toEqual({ ok: true });
      expect(await svc.readMemberView(dorji.token)).toMatchObject({ state: "visitor", waiting: false, answer: "removed" });

      const again = await join("Dorji", T1, dorji.token);
      if (!again.ok) throw new Error(`asking again failed: ${again.reason}`);
      expect(again.requestId).not.toBe(dorji.requestId);
      expect(await svc.readMemberView(again.token)).toMatchObject({ state: "visitor", waiting: true, answer: "pending" });
      // not in until the captain says so
      const before = await svc.readMemberView(captain.token);
      if (before.state !== "member") throw new Error("captain should be a member");
      expect(before.members.map((m) => m.nickname)).toEqual(["Pema"]);

      await svc.decideJoinRequest({ requestId: again.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      const admitted = await svc.readMemberView(again.token);
      if (admitted.state !== "member") throw new Error("admitted");
      expect(admitted.members.map((m) => m.nickname)).toEqual(["Pema", "Dorji"]);
    });

    it("the owner giving the table to another phone takes the old captain off the table, told so, and free to ask again", async () => {
      // (it used to shut them out of the session for good; nothing was sent, so a mistake costs nothing, and the new
      // captain or the owner answers if they come back: plan next-party 3.9, "give the table" for a left-behind draft)
      const captain = await draft("Squatter");
      const real = await joiner("Real");
      await svc.decideJoinRequest({ requestId: real.requestId, decision: "give_table", by: owner });
      expect(await svc.readMemberView(captain.token)).toMatchObject({ state: "visitor", waiting: false, answer: "table_given", captainName: "Real" });
      const again = await join("Squatter", T1, captain.token);
      expect(again.ok).toBe(true);
    });

    it("a phone told no at one table may start its own at another", async () => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "decline", by: { kind: "guest", cookieToken: captain.token } });
      const own = await start("Dorji", T2, dorji.token);
      expect(own.ok).toBe(true);
    });

    it("a browser blocked for the day (the first-order Decline, part 2) is refused everywhere until the owner's Reset", async () => {
      const captain = await draft();
      await db.query(`UPDATE public.table_session_devices SET blocked_until = now() + interval '1 day' WHERE id = $1`, [captain.deviceId]);
      await svc.closeTableSession({ audit: ownerAudit(), businessId: BIZ_A, tableId: T1, userId: USER_A, reason: "owner_closed" });
      expect(await start("Pema", T2, captain.token)).toEqual({ ok: false, reason: "blocked" });
      await svc.closeTableSession({ audit: ownerAudit(), businessId: BIZ_A, tableId: T1, userId: USER_A, reason: "owner_reset" });
      expect((await start("Pema", T2, captain.token)).ok).toBe(true);
    });

    it("a No stays with the person who said it when the owner then gives the table to someone else", async () => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "decline", by: { kind: "guest", cookieToken: captain.token } });
      const karma = await joiner("Karma");
      await svc.decideJoinRequest({ requestId: karma.requestId, decision: "give_table", by: owner });
      const view = await svc.readMemberView(dorji.token);
      if (view.state !== "visitor") throw new Error("visitor");
      // the retry goes to the new captain, but Karma never said no: the screen names Pema, who did, and never "Karma said no"
      // (the old captain keeps the name they gave until the table closes, like any removed guest)
      expect(view).toMatchObject({ answer: "captain_declined", captainName: "Karma", declinedBy: "Pema" });
    });

    it("the owner can give the table to a phone: it becomes captain and the old captain is taken off the table", async () => {
      const captain = await draft("Squatter");
      const real = await joiner("Real");
      const given = await svc.decideJoinRequest({ requestId: real.requestId, decision: "give_table", by: owner });
      expect(given).toEqual({ ok: true, decision: "give_table" });
      const view = await svc.readMemberView(real.token);
      if (view.state !== "member") throw new Error("admitted");
      expect(view.you.isCaptain).toBe(true);
      expect(await svc.readMemberView(captain.token)).toMatchObject({ state: "visitor", answer: "table_given" });
      expect((await db.query(`SELECT captain_device_id FROM public.table_sessions WHERE status = 'draft'`)).rows[0].captain_device_id).toBe(real.deviceId);
    });
  });

  describe("removing a member", () => {
    // Plan next-party 3.9 (D21): someone at the table may remove anyone who joined after them; the owner anyone.
    it("people who joined earlier may remove people who joined later, whoever let them in", async () => {
      const captain = await draft("Pema");
      const karma = await joiner("Karma");
      const sonam = await joiner("Sonam");
      const dorji = await joiner("Dorji");
      // Pema lets Karma in, the owner lets Sonam in, Karma lets Dorji in: join order Pema, Karma, Sonam, Dorji
      await svc.decideJoinRequest({ requestId: karma.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      await svc.decideJoinRequest({ requestId: sonam.requestId, decision: "allow", by: owner });
      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "allow", by: { kind: "guest", cookieToken: karma.token } });
      const sessionId = (await db.query(`SELECT id FROM public.table_sessions WHERE status = 'draft'`)).rows[0].id;
      const remove = (who: { token: string }, target: { guestNumber: number }) =>
        svc.removeMember({ sessionId, guestNumber: target.guestNumber, by: { kind: "guest", cookieToken: who.token } });

      // what each phone is told it may do
      const canRemove = async (who: { token: string }) => {
        const v = await svc.readMemberView(who.token);
        if (v.state !== "member") throw new Error("not a member");
        return v.members.filter((m) => m.canRemove).map((m) => m.nickname);
      };
      expect(await canRemove(captain)).toEqual(["Karma", "Sonam", "Dorji"]);
      expect(await canRemove(karma)).toEqual(["Sonam", "Dorji"]); // Sonam too, though the owner let her in
      expect(await canRemove(sonam)).toEqual(["Dorji"]);
      expect(await canRemove(dorji)).toEqual([]);

      // and what the server allows
      expect(await remove(dorji, karma)).toEqual({ ok: false, reason: "not_allowed" }); // a newcomer cannot push out an earlier guest
      expect(await remove(sonam, karma)).toEqual({ ok: false, reason: "not_allowed" });
      expect(await remove(karma, { guestNumber: 1 })).toEqual({ ok: false, reason: "not_found" }); // the captain is never removed this way
      expect(await remove(karma, sonam)).toEqual({ ok: true });
      // taken off the table, but not shut out: the phone is told and may ask again
      expect(await svc.readMemberView(sonam.token)).toMatchObject({ state: "visitor", waiting: false, answer: "removed", nickname: "Sonam" });
      expect(await remove(captain, dorji)).toEqual({ ok: true });
      expect(await svc.removeMember({ sessionId, guestNumber: karma.guestNumber, by: owner })).toEqual({ ok: true });
      const seen = await svc.readMemberView(captain.token);
      if (seen.state !== "member") throw new Error("captain should be a member");
      expect(seen.members.map((m) => m.nickname)).toEqual(["Pema"]);
      // a phone already told it was removed is not a guest to remove again
      expect(await svc.removeMember({ sessionId, guestNumber: dorji.guestNumber, by: owner })).toEqual({ ok: false, reason: "not_found" });
    });

    it("a phone let in before join times were kept counts as earlier than anyone let in since", async () => {
      const captain = await draft("Pema");
      const karma = await joiner("Karma");
      const sonam = await joiner("Sonam");
      await svc.decideJoinRequest({ requestId: karma.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      await svc.decideJoinRequest({ requestId: sonam.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      const sessionId = (await db.query(`SELECT id FROM public.table_sessions WHERE status = 'draft'`)).rows[0].id;
      await db.query(`UPDATE public.table_session_devices SET admitted_at = NULL WHERE id = $1`, [sonam.deviceId]); // as before migration 040
      expect(await svc.removeMember({ sessionId, guestNumber: sonam.guestNumber, by: { kind: "guest", cookieToken: karma.token } })).toEqual({ ok: false, reason: "not_allowed" });
      expect(await svc.removeMember({ sessionId, guestNumber: karma.guestNumber, by: { kind: "guest", cookieToken: sonam.token } })).toEqual({ ok: true });
    });

    it("anyone at the table may turn away a phone that is still waiting", async () => {
      const captain = await draft("Pema");
      const karma = await joiner("Karma");
      await svc.decideJoinRequest({ requestId: karma.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      const tashi = await joiner("Tashi");
      const sessionId = (await db.query(`SELECT id FROM public.table_sessions WHERE status = 'draft'`)).rows[0].id;
      expect(await svc.removeMember({ sessionId, guestNumber: tashi.guestNumber, by: { kind: "guest", cookieToken: karma.token } })).toEqual({ ok: true });
    });
  });

  describe("closing clears every name", () => {
    const reasons: Array<import("@/lib/sessions/service").CloseReason> = [
      "paid", "owner_closed", "owner_reset", "idle", "empty_timeout", "table_replaced",
      "unpaid_walkout", "nobody_there", "draft_ended", "declined",
    ];

    it.each(reasons)("%s: names gone, pending requests cancelled, unsent list deleted", async (reason) => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      await joiner("Karma");
      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      const sessionId = (await db.query(`SELECT id FROM public.table_sessions WHERE status = 'draft'`)).rows[0].id;
      await db.query(
        `INSERT INTO public.basket_items (business_id, session_id, device_id, menu_item_id, size_id, quantity)
         VALUES ($1, $2, $3, gen_random_uuid(), gen_random_uuid(), 2)`,
        [BIZ_A, sessionId, captain.deviceId],
      );
      expect(await namesInDb()).toBe(3);

      const pool = (await import("@/lib/db")).pool;
      expect(await svc.closeSession(pool, sessionId, reason)).toBe(true);

      expect(await namesInDb()).toBe(0);
      expect((await db.query(`SELECT 1 FROM public.basket_items`)).rowCount).toBe(0);
      expect((await db.query(`SELECT status FROM public.table_access_requests WHERE status = 'pending'`)).rowCount).toBe(0);
      expect((await db.query(`SELECT close_reason FROM public.table_sessions`)).rows[0].close_reason).toBe(reason);
      expect(await svc.readMemberView(captain.token)).toEqual({ state: "none" });
      expect(await svc.closeSession(pool, sessionId, reason)).toBe(false); // closing twice is harmless
    });

    it("even a raw status update (a manual fix, a future code path) clears them", async () => {
      await draft("Pema");
      await joiner("Dorji");
      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'owner_closed', closed_at = now()`);
      expect(await namesInDb()).toBe(0);
    });
  });

  describe("expiry is checked where it is read", () => {
    it("an expired draft reads as closed at once, before any scheduler tick, and the next Add closes it first", async () => {
      const old = await draft("Pema");
      await joiner("Dorji");
      await backdate(`UPDATE public.table_sessions SET last_activity_at = now() - interval '31 minutes'`);

      expect(await svc.readMemberView(old.token)).toEqual({ state: "none" });
      expect(await svc.tableHasLiveSession(T1)).toBe(false);
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows[0].status).toBe("draft"); // tick has not run

      const fresh = await start("Karma");
      expect(fresh.ok).toBe(true);
      const sessions = await db.query(`SELECT status, close_reason FROM public.table_sessions ORDER BY created_at`);
      expect(sessions.rows).toEqual([{ status: "closed", close_reason: "draft_ended" }, { status: "draft", close_reason: null }]);
      expect((await db.query(`SELECT nickname FROM public.table_session_devices WHERE nickname IS NOT NULL`)).rows).toEqual([{ nickname: "Karma" }]);
    });

    it("a draft also ends 60 minutes after it started, however recently it was touched", async () => {
      const old = await draft();
      await backdate(`UPDATE public.table_sessions SET opened_at = now() - interval '61 minutes', last_activity_at = now()`);
      expect(await svc.readMemberView(old.token)).toEqual({ state: "none" });
    });

    it("an open session is idle after 2 hours, and a changed setting takes effect at once", async () => {
      const captain = await draft();
      await backdate(`UPDATE public.table_sessions SET status = 'open', last_activity_at = now() - interval '121 minutes'`);
      expect(await svc.readMemberView(captain.token)).toEqual({ state: "none" });
      await db.query(`UPDATE public.business_settings SET session_idle_minutes = 240 WHERE business_id = $1`, [BIZ_A]);
      expect((await svc.readMemberView(captain.token)).state).toBe("member");
      await db.query(`UPDATE public.business_settings SET session_idle_minutes = 60 WHERE business_id = $1`, [BIZ_A]);
      expect(await svc.readMemberView(captain.token)).toEqual({ state: "none" });
    });

    it("the sweep closes expired sessions with the right reason and expires old requests", async () => {
      await draft("Pema");
      await joiner("Dorji");
      await db.query(
        `INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ('33333333-1111-0000-0000-000000000009', $1, 'T9')`,
        [BIZ_A],
      );
      const idle = await start("Idle", "33333333-1111-0000-0000-000000000009");
      if (!idle.ok) throw new Error("setup");
      await db.query(`UPDATE public.table_sessions SET status = 'open', last_activity_at = now() - interval '3 hours' WHERE id = $1`, [idle.sessionId]);
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '40 minutes' WHERE status = 'draft'`);
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 minute'`);

      const swept = await svc.sweepExpiredSessions();
      expect(swept.closed).toBe(2);
      const reasons = (await db.query(`SELECT close_reason FROM public.table_sessions ORDER BY close_reason`)).rows.map((r) => r.close_reason);
      expect(reasons).toEqual(["draft_ended", "idle"]);
      expect(await namesInDb()).toBe(0);
      expect((await svc.sweepExpiredSessions())).toEqual({ closed: 0, expiredRequests: 0 });
    });
  });

  describe("staff never see a name", () => {
    it("the owner's cards and the tables screen carry guest numbers only, and a join card waits 60 seconds", async () => {
      const captain = await draft("Pema");
      const dorji = await joiner("Dorji");
      expect(await svc.listOwnerRequests(BIZ_A)).toEqual([]); // the captain is asked first

      await backdate(`UPDATE public.table_access_requests SET created_at = now() - interval '61 seconds'`);
      const cards = await svc.listOwnerRequests(BIZ_A);
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({ kind: "join", table_number: "T1", guest_number: 2 });
      expect(JSON.stringify(cards)).not.toMatch(/Pema|Dorji/);
      expect(await svc.listOwnerRequests(BIZ_B)).toEqual([]);

      await svc.decideJoinRequest({ requestId: dorji.requestId, decision: "allow", by: owner });
      await db.query(`UPDATE public.table_sessions SET status = 'open'`);
      const staff = await svc.readStaffSessions(BIZ_A);
      expect(staff).toEqual([expect.objectContaining({ table_number: "T1", status: "open", guest_numbers: [1, 2] })]);
      expect(JSON.stringify(staff)).not.toMatch(/Pema|Dorji/);
      expect(captain.ok).toBe(true);
    });

    it("a draft is invisible to staff, and the audit trail holds no names", async () => {
      await draft("Pema");
      await joiner("Dorji");
      expect(await svc.readStaffSessions(BIZ_A)).toEqual([]);
      const events = await db.query(`SELECT kind, detail FROM public.table_session_events ORDER BY id`);
      expect(events.rows.map((e) => e.kind)).toEqual(["draft_started", "join_requested"]);
      expect(JSON.stringify(events.rows)).not.toMatch(/Pema|Dorji/);
    });
  });

  it("applies again without error (deploys re-run migrations)", async () => {
    const file = readFileSync(path.join(process.cwd(), "db", "local", "017_table_sessions.sql"), "utf8");
    await db.query(file);
    await db.query(file);
    await draft();
  });
});
