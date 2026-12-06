import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";

// The owner's actions on customer requests and the once-a-minute tick, against a REAL Postgres. The
// rules are tested in the service suites; this checks the seam: only the owner may call them, a bad
// argument never reaches a service, a refusal carries its reason and its numbers, nobody can answer
// another restaurant's request, the caches are dropped, and the tick is safe to repeat, to overlap and
// to leave switched off. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const caller = vi.hoisted(() => ({
  value: { ok: true, userId: "11111111-0000-0000-0000-00000000000a", businessId: "22222222-0000-0000-0000-00000000000a", role: "restaurant-owner" } as
    | { ok: true; userId: string; businessId: string; role: string }
    | { ok: false; error: string },
}));
const cache = vi.hoisted(() => ({ paths: [] as string[], tags: [] as string[] }));

vi.mock("@/lib/auth/roles", async (original) => {
  const real = await original<typeof import("@/lib/auth/roles")>();
  const { can } = await import("@/lib/auth/permissions");
  return {
    ...real,
    // The real check reads the signed-in user; here the test says who is calling, and the role list is still the real one.
    // Same for a permission: the test says who is calling, the permission map is the real one.
    requirePermission: async (permission: Parameters<typeof can>[1]) => {
      const c = caller.value;
      if (!c.ok) return c;
      return can(c.role, permission) ? c : { ok: false as const, error: "You do not have access to this." };
    },
    requireRole: async (allowed: readonly string[]) => {
      const c = caller.value;
      if (!c.ok) return c;
      return allowed.includes(c.role) ? c : { ok: false as const, error: "You do not have access to this." };
    },
  };
});
vi.mock("next/cache", () => ({
  revalidatePath: (p: string) => cache.paths.push(p),
  revalidateTag: (t: string) => cache.tags.push(t),
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("@/lib/realtime/eventBus", () => ({ notifyAnalyticsUpdate: vi.fn(), subscribe: vi.fn(), broadcast: vi.fn() }));

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";

suite("owner actions on customer requests, and the tick (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let actions: typeof import("@/lib/actions/session/actions");
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let rounds: typeof import("@/lib/sessions/rounds");
  let tick: typeof import("@/lib/jobs/tick");
  let tickRoute: typeof import("@/app/api/internal/tick/route");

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
    actions = await import("@/lib/actions/session/actions");
    sessions = await import("@/lib/sessions/service");
    basket = await import("@/lib/sessions/basket");
    first = await import("@/lib/sessions/first-order");
    rounds = await import("@/lib/sessions/rounds");
    tick = await import("@/lib/jobs/tick");
    tickRoute = await import("@/app/api/internal/tick/route");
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
    delete process.env.CRON_SECRET;
    // a test that injects a failure must not leave it behind for the next one, even when it fails
    await db.query(`DROP TRIGGER IF EXISTS test_refuse_close ON public.table_sessions; DROP FUNCTION IF EXISTS public.test_refuse_close()`);
    caller.value = { ok: true, userId: USER_A, businessId: BIZ_A, role: "restaurant-owner" };
    cache.paths.length = 0;
    cache.tags.length = 0;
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
    await db.query(`INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $3, 'Pork Momo'), ($2, $3, 'Suja')`, [MOMO, TEA, CAT]);
    await db.query(`INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $3, 'Regular', 100), ($2, $4, 'Cup', 40)`, [MOMO_R, TEA_R, MOMO, TEA]);
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  let keySeq = 0;
  const key = () => `act-key-${String(++keySeq).padStart(6, "0")}`;
  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity });
    if (!r.ok) throw new Error(r.reason);
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));
  const age = () => db.query(`UPDATE public.order_submissions SET created_at = created_at - interval '1 minute'`);
  const asOtherOwner = () => {
    caller.value = { ok: true, userId: USER_B, businessId: BIZ_B, role: "restaurant-owner" };
  };

  async function askFirstOrder() {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
    if (!started.ok) throw new Error(started.reason);
    await add(started.token, MOMO, MOMO_R, 2);
    const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
    if (!sent.ok) throw new Error(sent.reason);
    const board = await actions.getSessionBoard();
    if (!board.success) throw new Error(board.error);
    return { captain: started, requestId: sent.requestId, card: board.data.firstOrders[0] };
  }
  async function openTable() {
    const { captain, requestId, card } = await askFirstOrder();
    const answered = await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: card.total });
    if (!answered.success) throw new Error(answered.error);
    await age();
    return { captain, orderId: answered.data.orderId! };
  }
  async function guest(captainToken: string, nickname = "Dorji") {
    const joined = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname });
    if (!joined.ok) throw new Error(joined.reason);
    return joined;
  }
  const requestStatus = async (id: string) => (await db.query(`SELECT status FROM public.table_access_requests WHERE id = $1`, [id])).rows[0].status;

  describe("who may call them", () => {
    it("only the owner or an admin: a waiter, kitchen, bar and a signed-out browser get nothing and change nothing", async () => {
      const { requestId, card } = await askFirstOrder();
      const everyCall = () => [
        actions.getSessionBoard(),
        actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: card.total }),
        actions.answerLargeOrder({ requestId, decision: "decline" }),
        actions.answerResume({ requestId, decision: "decline" }),
        actions.answerJoin({ requestId, decision: "decline" }),
        actions.removeGuest({ sessionId: requestId, guestNumber: 2 }),
        actions.closeTable({ tableId: T1, reset: true }),
        actions.unblockPhones({ tableId: T1 }),
        actions.nobodyAtThisTable({ tableId: T1 }),
        actions.writeOffUnpaidTab({ orderId: requestId, note: "walked out", expectedTotal: 0 }),
        actions.cancelOrder({ sessionId: requestId, expectedOrderId: null }),
      ];
      for (const who of [
        { ok: true as const, userId: USER_A, businessId: BIZ_A, role: "waiter" },
        { ok: true as const, userId: USER_A, businessId: BIZ_A, role: "kitchen" },
        { ok: true as const, userId: USER_A, businessId: BIZ_A, role: "bar" },
        { ok: false as const, error: "User not authenticated" },
      ]) {
        caller.value = who;
        for (const result of await Promise.all(everyCall())) expect(result.success).toBe(false);
      }
      expect(await requestStatus(requestId)).toBe("pending");
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows).toEqual([{ status: "awaiting_staff" }]);
      expect(cache.tags).toEqual([]);
    });

    it("a restaurant admin sees and answers the board like the owner", async () => {
      const { requestId, card } = await askFirstOrder();
      caller.value = { ok: true as const, userId: USER_A, businessId: BIZ_A, role: "restaurant-admin" };
      const board = await actions.getSessionBoard();
      expect(board.success).toBe(true);
      expect(await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: card.total })).toMatchObject({ success: true });
    });

    it("an owner cannot answer, remove, close or write off anything that belongs to another restaurant", async () => {
      const { requestId, card } = await askFirstOrder();
      const sessionId = (await db.query(`SELECT id FROM public.table_sessions`)).rows[0].id;
      asOtherOwner();
      expect(await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: card.total })).toMatchObject({ success: false, reason: "not_found" });
      expect(await actions.answerFirstOrder({ requestId, decision: "decline" })).toMatchObject({ success: false, reason: "not_found" });
      expect(await actions.removeGuest({ sessionId, guestNumber: 1 })).toMatchObject({ success: false });
      cache.tags.length = 0;
      expect(await actions.closeTable({ tableId: T1 })).toMatchObject({ success: false, reason: "not_found" });
      expect(await actions.closeTable({ tableId: T1, reset: true, note: "Guests left without paying", expectedTotal: 0, expectedOrderId: null, expectedSessionId: null })).toMatchObject({ success: false, reason: "not_found" });
      expect(await actions.cancelOrder({ sessionId, expectedOrderId: null })).toMatchObject({ success: false, reason: "no_session" });
      expect(cache.tags).toEqual([]); // nothing changed, nothing to drop
      expect((await actions.getSessionBoard()))
        .toEqual({
          success: true,
          data: {
            orderingEnabled: false, orderingPaused: false, firstOrders: [], largeOrders: [], resumes: [], joins: [], sessions: [], blockedTables: [],
            people: { sessions: {}, requests: {} }, // nobody of the other restaurant's tables either
          },
        });
      expect(await requestStatus(requestId)).toBe("pending");
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows).toEqual([{ status: "awaiting_staff" }]);
    });
  });

  describe("the board", () => {
    // Plan next-party 3.7 (D12, D16): the owner sees the names guests gave on the screen that says so, and only in
    // `people`; the cards stay name-free (they are what the bell and other staff read too).
    it("shows the owner's names only in `people`, and only names given under the new words", async () => {
      const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema", nameNotice: 2 });
      if (!started.ok) throw new Error(started.reason);
      await add(started.token, MOMO, MOMO_R, 2);
      const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const karma = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Karma", nameNotice: 2 });
      const dorji = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Dorji" }); // an older page
      if (!karma.ok || !dorji.ok) throw new Error("join");
      const board = await actions.getSessionBoard();
      if (!board.success) throw new Error(board.error);
      const { people, ...cards } = board.data;
      expect(JSON.stringify(cards)).not.toMatch(/Pema|Karma|Dorji/);
      const table = people.sessions[board.data.sessions[0].session_id];
      expect(table.guests).toEqual([expect.objectContaining({ guest_number: 1, name: "Pema", is_captain: true, started_order: true })]);
      expect(table.waiting.map((w) => w.name)).toEqual(["Karma", null]);
      expect(people.requests[sent.requestId]).toEqual({ name: "Pema", captain_name: "Pema", group_size: 1 });
      expect(JSON.stringify(people)).not.toContain("Dorji");
    });

    it("lists what the owner is asked, with no name on any card", async () => {
      const { captain } = await askFirstOrder();
      await guest(captain.token, "Dorji");
      const board = await actions.getSessionBoard();
      expect(board.success).toBe(true);
      if (!board.success) return;
      expect(board.data.firstOrders).toHaveLength(1);
      expect(board.data.firstOrders[0]).toMatchObject({ table_number: "T1", total: 230 });
      expect(board.data.sessions).toMatchObject([{ table_number: "T1", status: "awaiting_staff", guest_numbers: [1] }]);
      const text = JSON.stringify(board.data);
      expect(text).not.toContain("Pema");
      expect(text).not.toContain("Dorji");
    });
  });

  describe("tables ordering", () => {
    it("say who holds the table, and offer 'Nobody here?' only for two minutes after the first order was accepted", async () => {
      await openTable();
      const sessionsOf = async () => {
        const board = await actions.getSessionBoard();
        if (!board.success) throw new Error(board.error);
        return board.data.sessions;
      };
      expect(await sessionsOf()).toMatchObject([{ table_number: "T1", status: "open", guest_numbers: [1], captain_guest_number: 1, can_check_nobody: true }]);
      await db.query(`UPDATE public.table_sessions SET first_sent_at = now() - interval '3 minutes'`);
      expect(await sessionsOf()).toMatchObject([{ can_check_nobody: false }]);
      expect(await actions.nobodyAtThisTable({ tableId: T1 })).toMatchObject({ success: false, reason: "too_late" });
    });
  });

  describe("join cards", () => {
    it("are only for joins: a first order or a large order that has waited past 60 seconds is not a join", async () => {
      const { captain, requestId } = await askFirstOrder();
      await db.query(`UPDATE public.table_access_requests SET created_at = created_at - interval '5 minutes' WHERE id = $1`, [requestId]);
      const board = await actions.getSessionBoard();
      if (!board.success) throw new Error(board.error);
      expect(board.data.firstOrders).toHaveLength(1);
      expect(board.data.joins).toEqual([]); // the old first-order request is not "guest 1 wants to join"
      expect(captain.ok).toBe(true);
      // and answering the first order as if it were a join changes nothing
      expect(await actions.answerJoin({ requestId, decision: "give_table" })).toMatchObject({ success: false });
      expect(await requestStatus(requestId)).toBe("pending");
    });
  });

  describe("first orders", () => {
    it("refuses a bad request id, a missing total, a bad choice and a bad unpaid-tab choice without calling the service", async () => {
      const { requestId } = await askFirstOrder();
      expect(await actions.answerFirstOrder({ requestId: "nope", decision: "decline" })).toMatchObject({ success: false });
      expect(await actions.answerFirstOrder({ requestId, decision: "accept" })).toMatchObject({ success: false, error: "The total is missing." });
      expect(await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: -1 })).toMatchObject({ success: false });
      expect(await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: Number.NaN })).toMatchObject({ success: false });
      expect(await actions.answerFirstOrder({ requestId, decision: "maybe" as never })).toMatchObject({ success: false });
      expect(await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: 230, unpaidTab: "ignore" as never })).toMatchObject({ success: false });
      expect(await requestStatus(requestId)).toBe("pending");
    });

    it("a stale total is refused with the new total and its reason, and Accept then works with the right one", async () => {
      const { requestId, card } = await askFirstOrder();
      await db.query(`UPDATE public.menu_item_sizes SET price = 120 WHERE id = $1`, [MOMO_R]);
      const stale = await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: card.total });
      expect(stale).toMatchObject({ success: false, reason: "price_changed", error: "The total changed. Look at it again before answering." });
      expect((stale as { details?: { newTotal?: number } }).details?.newTotal).toBeCloseTo(240 * 1.15, 6);
      expect(await requestStatus(requestId)).toBe("pending");
      expect(cache.tags).toEqual([]); // nothing changed, nothing to drop

      const accepted = await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: 240 * 1.15 });
      expect(accepted).toMatchObject({ success: true, data: { decision: "accept" } });
      expect(cache.paths).toContain("/owner-dashboard/order");
      expect(cache.tags).toContain(`order-tables-${BIZ_A}`);
      expect(cache.tags).toContain(`revenue-analytics-${BIZ_A}`);
    });

    it("the first answer wins and a second says so in plain words", async () => {
      const { requestId, card } = await askFirstOrder();
      expect(await actions.answerFirstOrder({ requestId, decision: "decline" })).toMatchObject({ success: true, data: { decision: "decline" } });
      const again = await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: card.total });
      expect(again).toMatchObject({ success: false, reason: "already_answered", error: "Someone already answered this." });
      // an owner screen of the previous build may still send Undo: the decline is not taken back
      expect(await actions.answerFirstOrder({ requestId, decision: "undo_decline" })).toMatchObject({ success: false, reason: "already_answered" });
    });
  });

  describe("large orders, resume, joins", () => {
    it("a large order is accepted bound to its total", async () => {
      const { captain } = await openTable();
      await db.query(`UPDATE public.business_settings SET large_order_value = 50 WHERE business_id = $1`, [BIZ_A]);
      await add(captain.token, TEA, TEA_R, 2);
      const sent = await rounds.sendRound({ cookieToken: captain.token, rows: await rowsOf(captain.token), clientRequestId: key() });
      if (!sent.ok || sent.status !== "waiting") throw new Error("expected a waiting round");
      const board = await actions.getSessionBoard();
      if (!board.success) throw new Error(board.error);
      expect(board.data.largeOrders).toHaveLength(1);
      expect(await actions.answerLargeOrder({ requestId: sent.requestId, decision: "accept" })).toMatchObject({ success: false, error: "The total is missing." });
      expect(await actions.answerLargeOrder({ requestId: sent.requestId, decision: "accept", expectedTotal: 1 })).toMatchObject({ success: false, reason: "price_changed" });
      expect(await actions.answerLargeOrder({ requestId: sent.requestId, decision: "accept", expectedTotal: board.data.largeOrders[0].total })).toMatchObject({ success: true, data: { decision: "accept" } });
    });

    it("a party whose table went idle continues its tab when the owner accepts, bound to the tab total", async () => {
      const { captain } = await openTable();
      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'idle', closed_at = now(), last_activity_at = now() - interval '3 hours'`);
      const resume = await import("@/lib/sessions/resume");
      const asked = await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" });
      if (!asked.ok) throw new Error(asked.reason);
      const board = await actions.getSessionBoard();
      if (!board.success) throw new Error(board.error);
      expect(board.data.resumes).toHaveLength(1);
      expect(JSON.stringify(board.data)).not.toContain("Pema");
      expect(await actions.answerResume({ requestId: asked.requestId, decision: "accept", expectedTotal: 5 })).toMatchObject({ success: false, reason: "price_changed" });
      const accepted = await actions.answerResume({ requestId: asked.requestId, decision: "accept", expectedTotal: board.data.resumes[0].tab_total });
      expect(accepted).toMatchObject({ success: true, data: { decision: "accept" } });
      expect((accepted as { data: { sessionId?: string } }).data.sessionId).toBeTruthy();
    });

    it("the owner answers a join the captain left for 60 seconds; giving the table is refused once the order is sent", async () => {
      const { captain } = await openTable();
      const joined = await guest(captain.token);
      expect((await actions.getSessionBoard() as { data: { joins: unknown[] } }).data.joins).toHaveLength(0); // the captain's first
      await db.query(`UPDATE public.table_access_requests SET created_at = created_at - interval '2 minutes' WHERE id = $1`, [joined.requestId]);
      const board = await actions.getSessionBoard();
      if (!board.success) throw new Error(board.error);
      expect(board.data.joins).toMatchObject([{ request_id: joined.requestId, guest_number: 2, table_number: "T1" }]);
      expect(JSON.stringify(board.data)).not.toContain("Dorji");
      expect(await actions.answerJoin({ requestId: joined.requestId, decision: "nonsense" as never })).toMatchObject({ success: false });
      // the table has sent its order (it is open), so there is nothing to give: the owner lets the phone in instead, and the ask stays unanswered
      expect(await actions.answerJoin({ requestId: joined.requestId, decision: "give_table" })).toMatchObject({ success: false, reason: "not_allowed" });
      expect(await requestStatus(joined.requestId)).toBe("pending");
      expect(await actions.answerJoin({ requestId: joined.requestId, decision: "allow" })).toMatchObject({ success: true, data: { decision: "allow" } });
      expect(await actions.answerJoin({ requestId: joined.requestId, decision: "allow" })).toMatchObject({ success: false, reason: "already_answered" });
    });
  });

  describe("the table itself", () => {
    it("removes a guest by number, closes a table, resets one, and takes back a first order nobody was there for", async () => {
      const { captain } = await openTable();
      const joined = await guest(captain.token);
      const sessionId = (await db.query(`SELECT id FROM public.table_sessions WHERE status = 'open'`)).rows[0].id;
      await db.query(`UPDATE public.table_access_requests SET created_at = created_at - interval '2 minutes'`);
      await actions.answerJoin({ requestId: joined.requestId, decision: "allow" });
      expect(await actions.removeGuest({ sessionId, guestNumber: 0 })).toMatchObject({ success: false });
      expect(await actions.removeGuest({ sessionId, guestNumber: 2 })).toEqual({ success: true, data: {} });
      expect(await actions.removeGuest({ sessionId, guestNumber: 2 })).toMatchObject({ success: false, reason: "not_found" });

      expect(await actions.nobodyAtThisTable({ tableId: "nope" })).toMatchObject({ success: false });
      expect(await actions.nobodyAtThisTable({ tableId: T1 })).toMatchObject({ success: true, data: { cancelledLines: 1 } });
      expect((await db.query(`SELECT close_reason FROM public.table_sessions WHERE status = 'closed' ORDER BY created_at DESC LIMIT 1`)).rows[0].close_reason).toBeTruthy();
      expect(await actions.nobodyAtThisTable({ tableId: T1 })).toMatchObject({ success: false, reason: "no_session" });

      expect(await actions.closeTable({ tableId: "nope" })).toMatchObject({ success: false });
      const reset = await actions.closeTable({ tableId: T1, reset: true, note: "Guests left without paying", expectedTotal: 0, expectedOrderId: null, expectedSessionId: null });
      expect(reset).toMatchObject({ success: true });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.table_session_devices WHERE blocked_until IS NOT NULL`)).rows[0].n).toBe(0);
    });

    // #100 (F15): a reset writes the unpaid bill off, so it needs a reason and the bill the owner was shown: its
    // amount, the bill itself and its table session.
    describe("writing a bill off", () => {
      // what the owner's screen holds when it opens the dialog, and sends back on confirm
      const shownBill = async () => {
        const shown = await actions.getSessionBoard();
        if (!shown.success) throw new Error(shown.error);
        const live = shown.data.sessions[0];
        return { total: live.tab.total, orderId: live.tab.orderId, sessionId: live.session_id };
      };
      const confirm = (bill: Awaited<ReturnType<typeof shownBill>>, over: Record<string, unknown> = {}) => ({
        tableId: T1,
        reset: true,
        note: "Guests left without paying",
        expectedTotal: bill.total,
        expectedOrderId: bill.orderId,
        expectedSessionId: bill.sessionId,
        ...over,
      });

      it("only with a reason and the bill that was shown, and refuses (changing nothing) otherwise", async () => {
        await openTable();
        const bill = await shownBill();
        expect(bill.total).toBeGreaterThan(0);
        expect(bill.orderId).toBeTruthy();
        const untouched = async () => {
          expect((await db.query(`SELECT status FROM public.table_sessions`)).rows).toEqual([{ status: "open" }]);
          expect((await db.query(`SELECT payment_status FROM public.orders`)).rows).toEqual([{ payment_status: "pending" }]);
          expect((await db.query(`SELECT 1 FROM public.table_session_events WHERE kind = 'table_reset'`)).rowCount).toBe(0);
        };

        for (const bad of [{ note: undefined }, { note: "" }, { note: "  " }, { note: "ab" }, { note: "x".repeat(201) }]) {
          expect(await actions.closeTable(confirm(bill, bad))).toMatchObject({ success: false, error: expect.stringMatching(/why/i) });
        }
        // anything that does not say which bill: no amount, no bill, no session, or something that is not an id
        for (const bad of [
          { expectedTotal: undefined }, { expectedTotal: -1 }, { expectedTotal: Number.NaN }, { expectedTotal: "230" as unknown as number },
          { expectedOrderId: undefined }, { expectedOrderId: "not-an-id" },
          { expectedSessionId: undefined }, { expectedSessionId: "not-an-id" },
        ]) {
          expect(await actions.closeTable(confirm(bill, bad)), JSON.stringify(bad)).toMatchObject({ success: false, error: expect.stringMatching(/reload/i) });
        }
        // the amount is not the one the owner saw: told in plain words, nothing changed
        expect(await actions.closeTable(confirm(bill, { expectedTotal: bill.total - 50 }))).toMatchObject({
          success: false,
          error: expect.stringContaining(`it is now Nu. ${bill.total.toFixed(2)}`),
        });
        await untouched();

        // with all of it, the write-off goes through and is recorded under the owner's name (the reason tidied)
        cache.tags.length = 0;
        expect(await actions.closeTable(confirm(bill, { note: "  Guests left   without paying " }))).toMatchObject({ success: true });
        expect(cache.tags.length).toBeGreaterThan(0);
        const [event] = (await db.query(`SELECT actor_user_id, detail FROM public.table_session_events WHERE kind = 'table_reset'`)).rows;
        expect(event.actor_user_id).toBe(USER_A);
        expect(event.detail).toMatchObject({ note: "Guests left without paying", amount: bill.total, orderId: bill.orderId });
      });

      // Review of #106 (P1): the same payload sent again, after another party took the table with a bill of the
      // same amount, must not write that bill off.
      it("a confirmation repeated after another party took the table, at the same total, writes nothing off", async () => {
        await openTable();
        const first = await shownBill();
        expect(await actions.closeTable(confirm(first))).toMatchObject({ success: true });

        // a second party sits at T1 and its bill is the same amount
        await openTable();
        const second = await shownBill();
        expect(second.total).toBe(first.total);
        expect(second.orderId).not.toBe(first.orderId);
        expect(second.sessionId).not.toBe(first.sessionId);

        // the first owner tab sends its old confirmation again
        const again = await actions.closeTable(confirm(first));
        expect(again).toMatchObject({ success: false, error: expect.stringMatching(/different bill/i) });
        expect((await db.query(`SELECT payment_status FROM public.orders WHERE id = $1`, [second.orderId])).rows).toEqual([{ payment_status: "pending" }]);
        expect((await db.query(`SELECT status FROM public.order_items WHERE order_id = $1`, [second.orderId])).rows.every((r) => r.status !== "cancelled")).toBe(true);
        expect((await db.query(`SELECT status FROM public.table_sessions WHERE id = $1`, [second.sessionId])).rows).toEqual([{ status: "open" }]);
        expect((await db.query(`SELECT 1 FROM public.table_session_events WHERE kind = 'table_reset'`)).rowCount).toBe(1); // only the first

        // the second bill's own confirmation still works
        expect(await actions.closeTable(confirm(second))).toMatchObject({ success: true });
      });

      // An awaiting table has no bill yet (null). If the owner accepts the order meanwhile, a bill exists that the
      // confirmation never saw: refused, not written off.
      it("a table with no bill yet is confirmed as none, and a bill that appeared since is refused", async () => {
        const { requestId, card } = await askFirstOrder();
        const bill = await shownBill();
        expect(bill.orderId).toBeNull();
        expect(bill.total).toBe(0);
        // the owner accepts the first order after the dialog was opened
        const answered = await actions.answerFirstOrder({ requestId, decision: "accept", expectedTotal: card.total });
        if (!answered.success) throw new Error(answered.error);
        expect(await actions.closeTable(confirm(bill))).toMatchObject({ success: false, error: expect.stringMatching(/different bill/i) });
        expect((await db.query(`SELECT payment_status FROM public.orders`)).rows).toEqual([{ payment_status: "pending" }]);
        // looking again, the owner confirms the bill that is there
        expect(await actions.closeTable(confirm(await shownBill()))).toMatchObject({ success: true });
      });
    });

    it("lists a phone blocked by 'Nobody here', lets it back in without touching anything else, and only for the owner's own table", async () => {
      const { captain } = await openTable();
      expect(await actions.nobodyAtThisTable({ tableId: T1 })).toMatchObject({ success: true });

      // The table closed, so there is no card to Reset from: the phone is on the blocked list instead, and refused.
      expect(await actions.getSessionBoard()).toMatchObject({ success: true, data: { sessions: [], blockedTables: [{ table_id: T1, table_number: "T1" }] } });
      expect(await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema", cookieToken: captain.token })).toMatchObject({ ok: false, reason: "blocked" });

      // Another restaurant sees nothing, and cannot lift it.
      asOtherOwner();
      expect(await actions.getSessionBoard()).toMatchObject({ success: true, data: { blockedTables: [] } });
      expect(await actions.unblockPhones({ tableId: T1 })).toMatchObject({ success: false, reason: "not_found" });
      expect(await actions.unblockPhones({ tableId: "nope" })).toMatchObject({ success: false });
      caller.value = { ok: true, userId: USER_A, businessId: BIZ_A, role: "restaurant-owner" };
      expect(await actions.getSessionBoard()).toMatchObject({ data: { blockedTables: [{ table_id: T1 }] } });

      // The owner lets it back in: the list empties, the phone can order again, one audit row says so.
      expect(await actions.unblockPhones({ tableId: T1 })).toEqual({ success: true, data: { unblocked: 1 } });
      expect(await actions.getSessionBoard()).toMatchObject({ data: { blockedTables: [] } });
      expect(await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema", cookieToken: captain.token })).toMatchObject({ ok: true });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.table_session_events WHERE kind = 'phone_unblocked'`)).rows[0].n).toBe(1);
      // Nothing left to lift: success, zero, and no second audit row.
      expect(await actions.unblockPhones({ tableId: T1 })).toEqual({ success: true, data: { unblocked: 0 } });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.table_session_events WHERE kind = 'phone_unblocked'`)).rows[0].n).toBe(1);

      // Unlike Reset it leaves the live session at the table alone.
      await db.query(
        `UPDATE public.table_session_devices SET blocked_until = now() + interval '1 day'
          WHERE session_id IN (SELECT id FROM public.table_sessions WHERE status <> 'closed')`,
      );
      expect(await actions.unblockPhones({ tableId: T1 })).toEqual({ success: true, data: { unblocked: 1 } });
      expect((await db.query(`SELECT status FROM public.table_sessions WHERE status <> 'closed'`)).rows).toEqual([{ status: "draft" }]);
    });

    // Plan next-party D33: "Cancel order" takes off the dishes nobody started, never writes money off, needs no reason.
    it("cancels a group's order: refuses what does not name a real bill, then cancels and drops the caches", async () => {
      const { orderId } = await openTable();
      const board = await actions.getSessionBoard();
      if (!board.success) throw new Error(board.error);
      const sessionId = board.data.sessions[0].session_id;
      expect(await actions.cancelOrder({ sessionId: "nope", expectedOrderId: orderId })).toMatchObject({ success: false });
      expect(await actions.cancelOrder({ sessionId, expectedOrderId: "not-an-id" })).toMatchObject({ success: false, error: expect.stringMatching(/reload/i) });
      expect(await actions.cancelOrder({ sessionId, expectedOrderId: null })).toMatchObject({ success: false, reason: "changed" });
      expect((await db.query(`SELECT payment_status FROM public.orders WHERE id = $1`, [orderId])).rows[0].payment_status).toBe("pending");
      cache.tags.length = 0;
      expect(await actions.cancelOrder({ sessionId, expectedOrderId: orderId })).toEqual({
        success: true,
        data: { cancelled: 1, kept: { dishes: 0, total: 0 }, closed: true },
      });
      expect(cache.tags.length).toBeGreaterThan(0);
      const row = (await db.query(`SELECT payment_status, write_off_reason FROM public.orders WHERE id = $1`, [orderId])).rows[0];
      expect(row).toEqual({ payment_status: "written_off", write_off_reason: "empty" }); // never listed as a loss
    });

    it("writes off an unpaid tab as a loss, once, with the owner's reason and the amount they saw", async () => {
      const { orderId } = await openTable();
      const why = { note: "  guests   left without paying ", expectedTotal: 230 };
      expect(await actions.writeOffUnpaidTab({ orderId: "nope", ...why })).toMatchObject({ success: false });
      // a reason is required, and the amount must be the one on the screen
      expect(await actions.writeOffUnpaidTab({ orderId, note: "x", expectedTotal: 230 })).toMatchObject({ success: false, error: expect.stringMatching(/Write why/) });
      expect(await actions.writeOffUnpaidTab({ orderId, note: "walked out", expectedTotal: Number.NaN })).toMatchObject({ success: false });
      expect(await actions.writeOffUnpaidTab({ orderId, note: "walked out", expectedTotal: 100 })).toMatchObject({
        success: false,
        error: "The bill changed while you were looking: it is now Nu. 230.00. Nothing was written off. Check it and try again.",
      });
      expect((await db.query(`SELECT payment_status FROM public.orders WHERE id = $1`, [orderId])).rows[0].payment_status).toBe("pending");

      expect(await actions.writeOffUnpaidTab({ orderId, ...why })).toMatchObject({ success: true, data: { tabTotal: 230 } });
      const row = (await db.query(`SELECT payment_status, written_off_amount, write_off_note FROM public.orders WHERE id = $1`, [orderId])).rows[0];
      expect({ ...row, written_off_amount: Number(row.written_off_amount) }).toEqual({
        payment_status: "written_off",
        written_off_amount: 230,
        write_off_note: "guests left without paying",
      });
      expect(await actions.writeOffUnpaidTab({ orderId, ...why })).toMatchObject({ success: false, reason: "not_open", error: "That tab is already settled." });
    });
  });

  describe("the tick", () => {
    const expireEverything = async () => {
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '5 hours', opened_at = now() - interval '5 hours'`);
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 minute' WHERE status = 'pending'`);
    };

    it("closes the tables whose time ran out and marks requests nobody answered, and a second tick has nothing left to do", async () => {
      const draft = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!draft.ok) throw new Error(draft.reason);
      await expireEverything();
      expect(await tick.runTick()).toMatchObject({ ran: true, closedSessions: 1, expiredRequests: 0 });
      const closed = (await db.query(`SELECT status, close_reason FROM public.table_sessions`)).rows;
      expect(closed).toEqual([{ status: "closed", close_reason: "draft_ended" }]);
      expect((await db.query(`SELECT nickname FROM public.table_session_devices`)).rows).toEqual([{ nickname: null }]);
      expect(await tick.runTick()).toMatchObject({ ran: true, closedSessions: 0, expiredRequests: 0 });
    });

    it("a session that cannot be closed does not stop the others, and is tried again on the next tick", async () => {
      const T2 = "33333333-1111-0000-0000-000000000002";
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T2')`, [T2, BIZ_A]);
      for (const table of [T1, T2]) {
        const draft = await sessions.startDraft({ businessId: BIZ_A, tableId: table, nickname: "Pema" });
        if (!draft.ok) throw new Error(draft.reason);
      }
      await expireEverything();
      // T1's session cannot be closed: its update raises, as a lock timeout or a bad row would
      await db.query(`
        CREATE FUNCTION public.test_refuse_close() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'cannot close this one'; END $$ LANGUAGE plpgsql;
        CREATE TRIGGER test_refuse_close BEFORE UPDATE OF status ON public.table_sessions
          FOR EACH ROW WHEN (OLD.table_id = '${T1}' AND NEW.status = 'closed') EXECUTE FUNCTION public.test_refuse_close();`);
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        expect(await tick.runTick()).toMatchObject({ ran: true, closedSessions: 1, expiredRequests: 0 });
        expect(logged).toHaveBeenCalledWith(expect.stringContaining("[sweep] session"), expect.anything());
      } finally {
        logged.mockRestore();
      }
      const state = async () =>
        Object.fromEntries((await db.query(`SELECT table_id, status FROM public.table_sessions`)).rows.map((r) => [r.table_id, r.status]));
      expect(await state()).toEqual({ [T1]: "draft", [T2]: "closed" });

      await db.query(`DROP TRIGGER test_refuse_close ON public.table_sessions; DROP FUNCTION public.test_refuse_close()`);
      expect(await tick.runTick()).toMatchObject({ ran: true, closedSessions: 1, expiredRequests: 0 });
      expect(await state()).toEqual({ [T1]: "closed", [T2]: "closed" });
    });

    it("marks an unanswered request expired", async () => {
      const { captain } = await askFirstOrder();
      const joined = await guest(captain.token);
      await db.query(`UPDATE public.table_access_requests SET expires_at = now() - interval '1 minute' WHERE id = $1`, [joined.requestId]);
      const result = await tick.runTick();
      expect(result).toMatchObject({ ran: true, expiredRequests: 1 });
      expect(await requestStatus(joined.requestId)).toBe("expired");
    });

    it("two ticks at once do the work once: the one that cannot take the lock skips", async () => {
      const draft = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!draft.ok) throw new Error(draft.reason);
      await expireEverything();
      const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await holder.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(`SELECT pg_advisory_xact_lock(hashtext('tohzawasho:tick'))`);
        expect(await tick.runTick()).toEqual({ ran: false });
        expect((await db.query(`SELECT status FROM public.table_sessions`)).rows).toEqual([{ status: "draft" }]); // untouched
        await holder.query("COMMIT"); // the lock goes with the transaction: nothing can leak
      } finally {
        await holder.end();
      }
      expect(await tick.runTick()).toMatchObject({ ran: true, closedSessions: 1 });
      // and the lock is free again: concurrent ticks never both run
      const both = await Promise.all([tick.runTick(), tick.runTick(), tick.runTick()]);
      expect(both.filter((r) => r.ran).length).toBeGreaterThanOrEqual(1);
    });

    const post = (headers: Record<string, string> = {}) =>
      tickRoute.POST(new NextRequest("http://localhost/api/internal/tick", { method: "POST", headers }));

    it("is off without CRON_SECRET, refuses a wrong or missing secret, and runs for the right one", async () => {
      const draft = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
      if (!draft.ok) throw new Error(draft.reason);
      await expireEverything();

      expect((await post({ authorization: "Bearer anything" })).status).toBe(503);
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows).toEqual([{ status: "draft" }]);

      process.env.CRON_SECRET = "s3cret-value";
      const wrong: Array<Record<string, string>> = [{}, { authorization: "" }, { authorization: "Bearer " }, { authorization: "Bearer wrong" }, { authorization: "Bearer s3cret-value-and-more" }, { authorization: "s3cret-value" }, { authorization: "Basic s3cret-value" }];
      for (const headers of wrong) {
        const refused = await post(headers);
        expect(refused.status).toBe(401);
        expect(refused.headers.get("cache-control")).toBe("no-store");
      }
      expect((await db.query(`SELECT status FROM public.table_sessions`)).rows).toEqual([{ status: "draft" }]);

      const ok = await post({ authorization: "Bearer s3cret-value" });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ ok: true, ran: true, closedSessions: 1, expiredRequests: 0 });
    });
  });
});
