import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";

// "Call a waiter" against a REAL Postgres (migration 038; plan "staff notifications", 5.4 and the tests of section 6,
// PR 3): one open call per table, phones joining, leaving and rejoining, replays that change nothing, the cooldown and
// the per-table limit, two tabs holding different keys, staff answers, what ends a call, the tick, push, and the guest
// routes. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

// The token lookup is cached by Next in the app; here it is read straight from the database (as session-routes-db does).
vi.mock("@/lib/actions/table/actions", () => ({
  resolveTableToken: async (token: string) => {
    const { pool } = await import("@/lib/db");
    const { rows } = await pool.query(
      `SELECT id, business_id FROM public.restaurant_tables WHERE public_token = $1 AND is_active AND archived_at IS NULL`,
      [token],
    );
    return rows[0] ? { businessId: rows[0].business_id, tableId: rows[0].id } : null;
  },
}));

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const WAITER = "11111111-0000-0000-0000-0000000000a1";
const T1 = "33333333-4444-0000-0000-000000000001";
const T2 = "33333333-4444-0000-0000-000000000002";

// A phone's call keys, as the service sees them (hashes).
const A = "hash-phone-a";
const B = "hash-phone-b";
const id = () => `req-${randomUUID()}`;

suite("call a waiter (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let calls: typeof import("@/lib/sessions/waiter-call");
  let attention: typeof import("@/lib/staff/attention");
  let push: typeof import("@/lib/push/service");
  let outbox: typeof import("@/lib/jobs/outbox");
  let sessions: typeof import("@/lib/sessions/service");
  let tick: typeof import("@/lib/jobs/tick");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const routes: Record<string, any> = {};
  let tableToken = "";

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
    calls = await import("@/lib/sessions/waiter-call");
    attention = await import("@/lib/staff/attention");
    push = await import("@/lib/push/service");
    outbox = await import("@/lib/jobs/outbox");
    sessions = await import("@/lib/sessions/service");
    tick = await import("@/lib/jobs/tick");
    routes.identity = await import("@/app/api/t/[token]/call-identity/route");
    routes.call = await import("@/app/api/t/[token]/call/route");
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
  }, 30_000);

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.waiter_calls, public.waiter_call_requests, public.notification_outbox, public.push_subscriptions,
                public.order_items, public.order_submissions, public.orders, public.table_session_events,
                public.restaurant_tables, public.business_information, public.user_profiles, public.users CASCADE`,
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
       VALUES ($1, $2, 'cafe', 'Thimphu', 0, 0), ($3, $4, 'cafe', 'Paro', 0, 0)`,
      [BIZ_A, USER_A, BIZ_B, USER_B],
    );
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'waiter1@tzs.internal', 'x')`, [WAITER]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, 'Cafe a', '17000001', 'waiter', 'approved', false, $2, 'karma')`,
      [WAITER, BIZ_A],
    );
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ_A]);
    tableToken = (await db.query(`SELECT public_token FROM public.restaurant_tables WHERE id = $1`, [T1])).rows[0].public_token;
    await db.query(`UPDATE public.business_settings SET waiter_call_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  const place = (keys: string[], requestId = id(), tableId = T1) => calls.placeCall({ tableId, keys, clientRequestId: requestId });
  const cancel = (keys: string[], requestId = id(), tableId = T1) => calls.cancelCall({ tableId, keys, clientRequestId: requestId });
  const read = (keys: string[], tableId = T1) => calls.readGuestCall({ tableId, keys });
  const callRows = async () => (await db.query(`SELECT id, status, close_reason FROM public.waiter_calls ORDER BY created_at`)).rows;
  const onCall = async (callId: string) =>
    (await db.query(`SELECT key_hash, left_at IS NULL AS here FROM public.waiter_call_callers WHERE call_id = $1 ORDER BY key_hash`, [callId])).rows;
  // Moves "now" for the cooldown: what happened is pretended to have happened `seconds` earlier.
  const age = async (seconds: number) => {
    await db.query(`UPDATE public.waiter_call_callers SET left_at = left_at - make_interval(secs => $1) WHERE left_at IS NOT NULL`, [seconds]);
    await db.query(`UPDATE public.waiter_calls SET closed_at = closed_at - make_interval(secs => $1) WHERE closed_at IS NOT NULL`, [seconds]);
  };

  describe("calling", () => {
    it("is refused while the owner has calls switched off, and works once on", async () => {
      await db.query(`UPDATE public.business_settings SET waiter_call_enabled = false WHERE business_id = $1`, [BIZ_A]);
      expect(await place([A])).toEqual({ ok: false, reason: "switched_off", replayed: false });
      await db.query(`UPDATE public.business_settings SET waiter_call_enabled = true WHERE business_id = $1`, [BIZ_A]);
      const made = await place([A]);
      expect(made).toMatchObject({ ok: true, outcome: "created", call: { status: "open", reason: null } });
      expect(await read([A])).toMatchObject({ status: "open" });
    });

    it("is refused for an archived table", async () => {
      await db.query(`UPDATE public.restaurant_tables SET is_active = false WHERE id = $1`, [T1]);
      expect(await place([A])).toEqual({ ok: false, reason: "not_found", replayed: false });
    });

    it("announces a new call once, with ids only, to the owner's and waiters' phones (not the kitchen's)", async () => {
      await place([A]);
      await place([B]); // joins: no second announcement
      const rows = (await db.query(`SELECT kind, station, payload, dedupe_key FROM public.notification_outbox WHERE kind = 'waiter_call'`)).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0].station).toBeNull();
      expect(Object.keys(rows[0].payload).sort()).toEqual(["call_id", "table_id"]);
      for (const [name, station, role] of [["owner", null, "restaurant-owner"], ["waiter", null, "waiter"], ["kitchen", "kitchen", "kitchen"]] as const) {
        await db.query(
          `INSERT INTO public.push_subscriptions (user_id, business_id, endpoint, p256dh, auth, station, role)
           VALUES ($1, $2, $3, 'p256dh-key-for-test', 'auth-key-for-test', $4, $5)`,
          [USER_A, BIZ_A, `https://fcm.googleapis.com/fcm/send/${name}`, station, role],
        );
      }
      const sent: Array<{ endpoint: string; payload: string }> = [];
      const row = { ...(await db.query(`SELECT id::text, business_id, kind, station, payload, dedupe_key FROM public.notification_outbox WHERE kind = 'waiter_call'`)).rows[0], attempts: 1 };
      await push.pushOutboxRow(row, {
        client: async (target, payload) => void sent.push({ endpoint: target.endpoint, payload }),
        config: { publicKey: "pub", privateKey: "priv", subject: "mailto:test@example.com" },
      });
      expect(sent.map((s) => s.endpoint.split("/").pop()).sort()).toEqual(["owner", "waiter"]);
      expect(JSON.parse(sent[0].payload)).toMatchObject({ title: "Table T1: Calling a waiter", urgent: true });
    });

    it("does not push a call someone already answered before its turn", async () => {
      const made = await place([A]);
      if (!made.ok || !made.call) throw new Error("setup");
      await calls.answerCall({ businessId: BIZ_A, userId: WAITER, callId: made.call.callId, answer: "on_my_way" });
      const result = await outbox.deliverOutbox(); // the real sender: screens, then push (no keys here)
      expect(result).toMatchObject({ claimed: 1, sent: 1 });
    });
  });

  describe("one call per table", () => {
    it("two phones pressing at the same moment end up on one call with two callers", async () => {
      const [first, second] = await Promise.all([place([A]), place([B])]);
      expect([first, second].map((r) => (r.ok ? r.outcome : r.reason)).sort()).toEqual(["created", "joined"]);
      const rows = await callRows();
      expect(rows).toHaveLength(1);
      expect(await onCall(rows[0].id)).toEqual([{ key_hash: A, here: true }, { key_hash: B, here: true }]);
    });

    it("a phone already on the call is told so, and nothing changes", async () => {
      await place([A]);
      expect(await place([A])).toMatchObject({ ok: true, outcome: "already_on" });
      expect(await callRows()).toHaveLength(1);
    });
  });

  describe("cancelling", () => {
    it("takes only this phone off: the call stays open for the other, and ends with the last", async () => {
      await place([A]);
      await place([B]);
      const callId = (await callRows())[0].id;
      expect(await cancel([A])).toMatchObject({ ok: true, outcome: "left", call: null });
      expect(await read([A])).toBeNull(); // A sees the button again
      expect(await read([B])).toMatchObject({ status: "open" }); // B still waits
      expect((await callRows())[0].status).toBe("open");
      expect(await cancel([B])).toMatchObject({ ok: true, outcome: "call_cancelled", call: { status: "ended", reason: "guests_cancelled" } });
      expect(await callRows()).toEqual([{ id: callId, status: "cancelled", close_reason: "guests_cancelled" }]);
    });

    it("says so when the phone is not on any call", async () => {
      expect(await cancel([A])).toMatchObject({ ok: true, outcome: "not_on_call", call: null });
    });

    it("staff Done ends the call for every phone on it", async () => {
      await place([A]);
      await place([B]);
      const callId = (await callRows())[0].id;
      expect(await calls.answerCall({ businessId: BIZ_A, userId: USER_A, callId, answer: "done" })).toEqual({ ok: true, state: "done", by: null });
      expect(await read([A])).toMatchObject({ status: "ended", reason: "done" });
      expect(await read([B])).toMatchObject({ status: "ended", reason: "done" });
    });
  });

  describe("limits (a photo of the QR works from anywhere)", () => {
    it("a phone that cancelled may call again only after 20 s; after staff press Done it may call again at once", async () => {
      await place([A]);
      await cancel([A]);
      expect(await place([A])).toMatchObject({ ok: false, reason: "cooldown" });
      await age(21);
      expect(await place([A])).toMatchObject({ ok: true, outcome: "created" });
      const callId = (await callRows()).at(-1)!.id;
      await calls.answerCall({ businessId: BIZ_A, userId: USER_A, callId, answer: "done" });
      expect(await place([A])).toMatchObject({ ok: true, outcome: "created" }); // no wait: they may need something else
    });

    it("at most 10 new calls per table in 30 minutes; joining an open call does not count", async () => {
      for (let i = 0; i < 10; i++) {
        const phone = `hash-phone-${i}`;
        expect(await place([phone])).toMatchObject({ ok: true, outcome: "created" });
        if (i === 0) expect(await place(["hash-joiner"])).toMatchObject({ ok: true, outcome: "joined" });
        const callId = (await callRows()).at(-1)!.id;
        await calls.answerCall({ businessId: BIZ_A, userId: USER_A, callId, answer: "done" });
      }
      expect(await place(["hash-phone-new"])).toMatchObject({ ok: false, reason: "limit" });
      expect(await place(["hash-phone-new"], id(), T2)).toMatchObject({ ok: true, outcome: "created" }); // another table is fine
    });

    it("a new call waits 20 minutes for an answer before it is closed as unanswered", async () => {
      await place([A]);
      const { rows } = await db.query(`SELECT extract(epoch FROM expires_at - created_at)::int AS secs FROM public.waiter_calls`);
      expect(rows[0].secs).toBe(20 * 60);
    });
  });

  describe("replays never change anything (lost replies, reloads)", () => {
    it("the same Call again returns the same call; a refused one stays refused", async () => {
      const requestId = id();
      const first = await place([A], requestId);
      const again = await place([A], requestId);
      expect(again).toMatchObject({ ok: true, outcome: "created", replayed: true });
      expect(first.ok && again.ok && first.call?.callId === again.call?.callId).toBe(true);
      expect(await callRows()).toHaveLength(1);
      await db.query(`UPDATE public.business_settings SET waiter_call_enabled = false WHERE business_id = $1`, [BIZ_A]);
      const refused = id();
      expect(await place([B], refused)).toMatchObject({ ok: false, reason: "switched_off" });
      await db.query(`UPDATE public.business_settings SET waiter_call_enabled = true WHERE business_id = $1`, [BIZ_A]);
      expect(await place([B], refused)).toMatchObject({ ok: false, reason: "switched_off", replayed: true });
    });

    it("A and B join, A cancels, A rejoins after the cooldown; replaying A's old requests changes nothing, before or after Done", async () => {
      const aCall = id();
      const aCancel = id();
      const aRejoin = id();
      expect(await place([A], aCall)).toMatchObject({ outcome: "created" });
      expect(await place([B])).toMatchObject({ outcome: "joined" });
      const callId = (await callRows())[0].id;
      expect(await cancel([A], aCancel)).toMatchObject({ outcome: "left" });
      expect(await place([A])).toMatchObject({ ok: false, reason: "cooldown" }); // within 20 s: still gone
      expect(await onCall(callId)).toEqual([{ key_hash: A, here: false }, { key_hash: B, here: true }]);
      await age(61);
      expect(await place([A], aRejoin)).toMatchObject({ ok: true, outcome: "rejoined", call: { status: "open" } });
      expect(await onCall(callId)).toEqual([{ key_hash: A, here: true }, { key_hash: B, here: true }]);

      // While the call is still open: the old Call and the old Cancel answer as they did, and A stays on.
      expect(await place([A], aCall)).toMatchObject({ ok: true, outcome: "created", replayed: true });
      expect(await cancel([A], aCancel)).toMatchObject({ ok: true, outcome: "left", replayed: true });
      expect(await onCall(callId)).toEqual([{ key_hash: A, here: true }, { key_hash: B, here: true }]);

      // After staff press Done: all three replay their first answer, and the call stays done.
      await calls.answerCall({ businessId: BIZ_A, userId: USER_A, callId, answer: "done" });
      expect(await place([A], aCall)).toMatchObject({ outcome: "created", replayed: true });
      expect(await cancel([A], aCancel)).toMatchObject({ outcome: "left", replayed: true });
      expect(await place([A], aRejoin)).toMatchObject({ outcome: "rejoined", replayed: true });
      expect(await callRows()).toEqual([{ id: callId, status: "done", close_reason: "done" }]);
      expect(await onCall(callId)).toEqual([{ key_hash: A, here: true }, { key_hash: B, here: true }]);
    });

    it("the request log is written once: a row cannot be changed", async () => {
      await place([A]);
      await expect(db.query(`UPDATE public.waiter_call_requests SET outcome = 'joined'`)).rejects.toThrow(/never changed/);
    });
  });

  describe("two tabs, two keys", () => {
    for (const [first, second] of [["k1", "k2"], ["k2", "k1"]] as const) {
      it(`a call made with ${first} is found and cancelled with both keys, whichever answer came last`, async () => {
        // Two tabs asked for a key at once and got k1 and k2; the call was committed with one of them between the answers.
        const made = await place([`hash-${first}`]);
        expect(made).toMatchObject({ ok: true, outcome: "created" });
        // The other tab alone does not know it; after a reload the browser sends both cookies, oldest first.
        expect(await read([`hash-${second}`])).toBeNull();
        expect(await read(["hash-k1", "hash-k2"])).toMatchObject({ status: "open" });
        // Cancel from either tab (both cookies sent) takes the phone off.
        expect(await cancel(["hash-k2", "hash-k1"])).toMatchObject({ outcome: "call_cancelled" });
      });
    }
  });

  it("a phone that calls first and joins the table's order later still sees and can cancel its call", async () => {
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
    await place([A]);
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
    expect(started.ok).toBe(true);
    expect(await read([A])).toMatchObject({ status: "open" });
    expect(await cancel([A])).toMatchObject({ outcome: "call_cancelled" });
  });

  describe("staff", () => {
    it("the first On my way wins; the next is told who is going", async () => {
      const made = await place([A]);
      if (!made.ok || !made.call) throw new Error("setup");
      const callId = made.call.callId;
      expect(await calls.answerCall({ businessId: BIZ_A, userId: WAITER, callId, answer: "on_my_way" })).toEqual({ ok: true, state: "on_the_way", by: null });
      expect(await calls.answerCall({ businessId: BIZ_A, userId: USER_A, callId, answer: "on_my_way" })).toEqual({ ok: true, state: "on_the_way", by: "karma" });
      expect(await read([A])).toMatchObject({ status: "on_the_way" });
    });

    it("never touches another restaurant's call", async () => {
      const made = await place([A]);
      if (!made.ok || !made.call) throw new Error("setup");
      expect(await calls.answerCall({ businessId: BIZ_B, userId: USER_B, callId: made.call.callId, answer: "done" })).toEqual({ ok: false, reason: "not_found" });
      expect((await callRows())[0].status).toBe("open");
    });

    it("lists the calls for the owner and waiters (who is going, not my own name), and nothing for the stations", async () => {
      const made = await place([A]);
      if (!made.ok || !made.call) throw new Error("setup");
      const owner = await attention.readAttention({ businessId: BIZ_A, userId: USER_A, role: "restaurant-owner" });
      expect(owner).toEqual([{ id: made.call.callId, kind: "waiter_call", table: "T1", at: expect.any(String), state: "open", by: null }]);
      await calls.answerCall({ businessId: BIZ_A, userId: WAITER, callId: made.call.callId, answer: "on_my_way" });
      expect((await attention.readAttention({ businessId: BIZ_A, userId: USER_A, role: "restaurant-owner" }))[0]).toMatchObject({ state: "on_the_way", by: "karma" });
      expect((await attention.readAttention({ businessId: BIZ_A, userId: WAITER, role: "waiter" }))[0]).toMatchObject({ state: "on_the_way", by: null });
      expect(await attention.readAttention({ businessId: BIZ_A, userId: USER_A, role: "kitchen" })).toEqual([]);
      // Someone who answers calls but does not see orders (a Basic restaurant's owner) still gets the call.
      const callsOnly = await attention.readAttention({ businessId: BIZ_A, userId: USER_A, role: "restaurant-owner", seesOrders: false });
      expect(callsOnly.map((i) => i.kind)).toEqual(["waiter_call"]);
    });
  });

  describe("what ends a call besides staff", () => {
    it("the owner resetting the table, archiving it, or switching calls off", async () => {
      const ended = async (reason: string) => (await callRows()).at(-1)!.close_reason === reason;

      await place([A]);
      const session = await db.query<{ id: string }>(
        `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode) VALUES ($1, $2, 'open', 'staff_accept') RETURNING id`,
        [BIZ_A, T1],
      );
      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'owner_reset', closed_at = now() WHERE id = $1`, [session.rows[0].id]);
      expect(await ended("table_reset")).toBe(true);
      expect(await read([A])).toMatchObject({ status: "ended", reason: "table_reset" });

      await place([B]);
      await db.query(`UPDATE public.restaurant_tables SET is_active = false WHERE id = $1`, [T1]);
      expect(await ended("table_archived")).toBe(true);

      await db.query(`UPDATE public.restaurant_tables SET is_active = true WHERE id = $1`, [T1]);
      await place(["hash-c"]);
      await db.query(`UPDATE public.business_settings SET waiter_call_enabled = false WHERE business_id = $1`, [BIZ_A]);
      expect(await ended("switched_off")).toBe(true);
    });

    // Two connections interleaved on purpose (#148 review): a call and the switch going off at the same moment never
    // leave an open call with calls switched off. A third connection only watches who is waiting for a lock.
    describe("switching off while a phone calls", () => {
      const connect = async () => {
        const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
        await client.connect();
        return client;
      };
      const openCalls = async () =>
        (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.waiter_calls WHERE status IN ('open', 'acknowledged')`)).rows[0].n;
      // True once `n` connections wait for a lock; false if `finished()` turns true first (nothing ever waited).
      const waitersReach = async (n: number, finished: () => boolean) => {
        for (let i = 0; i < 400; i++) {
          const { rows } = await db.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          if (rows[0].n >= n) return true;
          if (finished()) return false;
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error(`never ${n} waiting`);
      };

      it("switched off first: the call waits for the switch, then is refused", async () => {
        const owner = await connect();
        try {
          await owner.query("BEGIN");
          await owner.query(`UPDATE public.business_settings SET waiter_call_enabled = false WHERE business_id = $1`, [BIZ_A]);
          let finished = false;
          const placing = place([A]).finally(() => (finished = true));
          expect(await waitersReach(1, () => finished)).toBe(true); // it did not read "on" past the uncommitted switch
          await owner.query("COMMIT");
          expect(await placing).toEqual({ ok: false, reason: "switched_off", replayed: false });
          expect(await openCalls()).toBe(0);
        } finally {
          await owner.query("ROLLBACK").catch(() => {});
          await owner.end();
        }
      });

      it("the call first: switching off waits for it to be made, then ends it", async () => {
        // Holds the call at its insert, after it has read the switch: an uncommitted open call on the same table makes
        // the insert wait on the one-open-call-per-table index (the switch-off's update cannot see that row).
        const blocker = await connect();
        const owner = await connect();
        try {
          await blocker.query("BEGIN");
          await blocker.query(`INSERT INTO public.waiter_calls (business_id, table_id) VALUES ($1, $2)`, [BIZ_A, T1]);
          let placed = false;
          const placing = place([A]).finally(() => (placed = true));
          expect(await waitersReach(1, () => placed)).toBe(true);

          let switched = false;
          const switching = owner
            .query(`UPDATE public.business_settings SET waiter_call_enabled = false WHERE business_id = $1`, [BIZ_A])
            .finally(() => (switched = true));
          expect(await waitersReach(2, () => switched)).toBe(true); // the switch waits for the call being made

          await blocker.query("ROLLBACK");
          expect(await placing).toMatchObject({ ok: true, outcome: "created" });
          await switching;
          expect(await openCalls()).toBe(0);
          expect((await callRows()).at(-1)).toMatchObject({ status: "done", close_reason: "switched_off" });
          expect((await db.query(`SELECT waiter_call_enabled FROM public.business_settings WHERE business_id = $1`, [BIZ_A])).rows[0].waiter_call_enabled).toBe(false);
        } finally {
          await blocker.query("ROLLBACK").catch(() => {});
          await blocker.end();
          await owner.end();
        }
      });
    });

    it("the tick: nobody answered in time, or nobody pressed Done 15 minutes after On my way; and old history goes", async () => {
      const unanswered = await place([A]);
      await db.query(`UPDATE public.waiter_calls SET expires_at = now() - interval '1 second'`);
      expect(await read([A])).toMatchObject({ status: "ended", reason: "unanswered" }); // reads check the time themselves
      const ran = await tick.runTick();
      expect(ran).toMatchObject({ ran: true, expiredWaiterCalls: 1 });
      expect(unanswered.ok && (await callRows())[0]).toMatchObject({ status: "expired", close_reason: "unanswered" });

      await age(61);
      const going = await place([A], id(), T2);
      if (!going.ok || !going.call) throw new Error("setup");
      await calls.answerCall({ businessId: BIZ_A, userId: WAITER, callId: going.call.callId, answer: "on_my_way" });
      await db.query(`UPDATE public.waiter_calls SET acknowledged_at = now() - interval '16 minutes' WHERE id = $1`, [going.call.callId]);
      expect(await tick.runTick()).toMatchObject({ expiredWaiterCalls: 1 });
      expect(await read([A], T2)).toMatchObject({ status: "ended", reason: "auto_closed" });

      await db.query(`UPDATE public.waiter_calls SET closed_at = now() - interval '8 days'`);
      expect(await tick.runTick()).toMatchObject({ pruned: { waiterCalls: 2 } });
      expect(await callRows()).toEqual([]);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.waiter_call_requests WHERE call_id IS NOT NULL`)).rows[0].n).toBe(0);
    });
  });

  describe("the guest routes", () => {
    async function http(route: "identity" | "call", method: string, opts: { cookies?: string; body?: unknown; raw?: string } = {}) {
      const headers: Record<string, string> = {};
      if (opts.cookies) headers.cookie = opts.cookies;
      const body = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
      if (body !== undefined) headers["content-type"] = "application/json";
      const request = new NextRequest("http://localhost/api/x", { method, headers, body });
      const response = await routes[route][method](request, { params: Promise.resolve({ token: tableToken }) });
      const text = await response.text();
      return { status: response.status, json: JSON.parse(text), text, cacheControl: response.headers.get("cache-control"), setCookies: response.headers.getSetCookie() };
    }
    const cookiePair = (setCookie: string) => setCookie.split(";")[0];

    it("hands out a key in an httpOnly cookie of its own, creates nothing, and gives the same key again", async () => {
      const first = await http("identity", "POST", { body: {} });
      expect(first.status).toBe(200);
      expect(first.cacheControl).toBe("no-store");
      expect(first.setCookies).toHaveLength(1);
      expect(first.setCookies[0]).toMatch(new RegExp(`^tzs_call_${T1}_[0-9a-f]{12}=[A-Za-z0-9_-]{43};`));
      expect(first.setCookies[0]).toMatch(/HttpOnly/i);
      expect(await callRows()).toEqual([]);
      const again = await http("identity", "POST", { body: {}, cookies: cookiePair(first.setCookies[0]) });
      expect(cookiePair(again.setCookies[0])).toBe(cookiePair(first.setCookies[0]));
    });

    it("calls with the key, finds the call after a reload, cancels; never cached, never a name; JSON only", async () => {
      const key = cookiePair((await http("identity", "POST", { body: {} })).setCookies[0]);
      expect((await http("call", "POST", { body: { clientRequestId: id() } })).status).toBe(409); // no key: ask for one first
      const requestId = id();
      const made = await http("call", "POST", { cookies: key, body: { clientRequestId: requestId } });
      expect(made.status).toBe(200);
      expect(made.cacheControl).toBe("no-store");
      expect(made.json).toMatchObject({ ok: true, outcome: "created", call: { status: "open" } });
      expect(made.text).not.toMatch(/karma|Cafe|hash/i);
      // the answer was lost: the same request again is the same call
      expect((await http("call", "POST", { cookies: key, body: { clientRequestId: requestId } })).json).toMatchObject({ outcome: "created", replayed: true });
      expect(await callRows()).toHaveLength(1);
      // a reload
      expect((await http("call", "GET", { cookies: key })).json).toMatchObject({ ok: true, call: { status: "open" } });
      expect((await http("call", "GET")).json).toEqual({ ok: true, call: null });
      expect((await http("call", "DELETE", { cookies: key, body: { clientRequestId: id() } })).json).toMatchObject({ outcome: "call_cancelled" });
      expect((await http("call", "POST", { cookies: key, raw: "clientRequestId=x" })).status).toBe(400);
    });

    it("answers a refusal with its own status", async () => {
      const key = cookiePair((await http("identity", "POST", { body: {} })).setCookies[0]);
      await db.query(`UPDATE public.business_settings SET waiter_call_enabled = false WHERE business_id = $1`, [BIZ_A]);
      const refused = await http("call", "POST", { cookies: key, body: { clientRequestId: id() } });
      expect(refused.status).toBe(403);
      expect(refused.json).toMatchObject({ ok: false, reason: "switched_off" });
    });
  });

  it("038 can be applied again without harm", async () => {
    const file = readFileSync(path.join(process.cwd(), "db", "local", "038_waiter_calls.sql"), "utf8");
    await db.query(file);
    await db.query(file);
    expect(await place([A])).toMatchObject({ ok: true, outcome: "created" });
  });
});
