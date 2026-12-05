import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// "You already have an order at another table" (audit F19, issue #131) against a REAL Postgres: which of a phone's
// other tables are listed is decided in SQL over sessions, tabs and devices. Runs only with TEST_DATABASE_ADMIN_URL
// (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const TB = "33333333-1111-0000-0000-0000000000bb"; // another restaurant's table
const CAT = "66666666-0000-0000-0000-000000000001";
const CAT_B = "66666666-0000-0000-0000-000000000002";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";
const OTHER = "44444444-1111-0000-0000-000000000009";
const OTHER_R = "55555555-1111-0000-0000-000000000009";

suite("the notice for a phone that already has an order at another table (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let elsewhere: typeof import("@/lib/sessions/elsewhere");
  let http: typeof import("@/lib/sessions/http");
  let route: typeof import("@/app/api/table-session/route");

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
    elsewhere = await import("@/lib/sessions/elsewhere");
    http = await import("@/lib/sessions/http");
    route = await import("@/app/api/table-session/route");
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
    await db.query(
      `INSERT INTO public.restaurant_tables (id, business_id, table_number, public_token) VALUES
         ($1, $4, 'T1', 'tokenT1aaaaa'), ($2, $4, 'T2', 'tokenT2aaaaa'), ($3, $5, 'B1', 'tokenB1bbbbb')`,
      [T1, T2, TB, BIZ_A, BIZ_B],
    );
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
  const key = () => `elsewhere-key-${String(++keySeq).padStart(6, "0")}`;
  const add = async (token: string) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 });
    if (!r.ok) throw new Error(r.reason);
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));
  const draftAt = async (tableId: string, nickname = "Pema") => {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId, nickname });
    if (!started.ok) throw new Error(started.reason);
    await add(started.token);
    return started;
  };
  /** The first order is sent and the owner has NOT answered yet. */
  const sentAt = async (tableId: string) => {
    const started = await draftAt(tableId);
    const sent = await first.sendFirstOrder({ cookieToken: started.token, rows: await rowsOf(started.token), clientRequestId: key() });
    if (!sent.ok) throw new Error(sent.reason);
    return { captain: started, requestId: sent.requestId };
  };
  /** The first order is sent and accepted: a live session over an unpaid tab. */
  const openAt = async (tableId: string) => {
    const { captain, requestId } = await sentAt(tableId);
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === requestId);
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId, ...owner, decision: "accept", expectedTotal: card?.total ?? 0 });
    if (!accepted.ok) throw new Error(accepted.reason);
    return { captain, orderId: accepted.orderId! };
  };
  const listed = async (token: string, tableId = T2) => elsewhere.readElsewhere([token], tableId);
  const setLines = (status: string) => db.query(`UPDATE public.order_items SET status = $1`, [status]);

  it("lists a table where the order was accepted and the tab is unpaid, with what became of it", async () => {
    const { captain } = await openAt(T1);
    expect(await listed(captain.token)).toEqual([{ tableNumber: "T1", tableToken: "tokenT1aaaaa", state: "preparing" }]);
    await setLines("ready");
    expect((await listed(captain.token))[0].state).toBe("ready");
    await setLines("served");
    expect((await listed(captain.token))[0].state).toBe("served");
  });

  it("lists an order the owner has not answered yet", async () => {
    const { captain } = await sentAt(T1);
    expect(await listed(captain.token)).toEqual([{ tableNumber: "T1", tableToken: "tokenT1aaaaa", state: "waiting_owner" }]);
  });

  it("ignores a draft that sent nothing", async () => {
    const draft = await draftAt(T1);
    expect(await listed(draft.token)).toEqual([]);
  });

  it("ignores a tab that was paid", async () => {
    const { captain, orderId } = await openAt(T1);
    expect(await listed(captain.token)).toHaveLength(1);
    await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [orderId]);
    expect(await listed(captain.token)).toEqual([]);
  });

  it("ignores a table the owner reset or closed", async () => {
    const { captain } = await openAt(T1);
    await db.query(`UPDATE public.table_sessions SET status = 'closed', closed_at = now(), close_reason = 'owner_reset'`);
    expect(await listed(captain.token)).toEqual([]);
  });

  it("still lists a table that went idle in the last 6 hours while its tab is unpaid, but not one older", async () => {
    const { captain } = await openAt(T1);
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '3 hours'`);
    await sessions.sweepExpiredSessions();
    expect((await db.query(`SELECT status, close_reason FROM public.table_sessions`)).rows[0]).toMatchObject({ status: "closed", close_reason: "idle" });
    expect(await listed(captain.token)).toHaveLength(1);
    await db.query(`UPDATE public.table_sessions SET last_activity_at = now() - interval '7 hours'`);
    expect(await listed(captain.token)).toEqual([]);
  });

  it("is not 'elsewhere' for the table on screen (a party staff moved there)", async () => {
    const { captain } = await openAt(T1);
    expect(await listed(captain.token, T1)).toEqual([]);
    // staff moved the party: its device is at T2 now, so on T2's screen it is at the table, not elsewhere
    await db.query(`UPDATE public.table_session_devices SET table_id = $1`, [T2]);
    expect(await listed(captain.token, T2)).toEqual([]);
  });

  it("never lists another restaurant's table", async () => {
    const { captain } = await openAt(T1);
    expect(await elsewhere.readElsewhere([captain.token], TB)).toEqual([]);
  });

  it("does not list a blocked phone, a test session, or a visitor who only asked to join", async () => {
    const { captain } = await openAt(T1);
    const joined = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Dorji" });
    if (!joined.ok) throw new Error(joined.reason);
    expect(await listed(joined.token)).toEqual([]);
    await db.query(`UPDATE public.table_sessions SET is_test = true`);
    expect(await listed(captain.token)).toEqual([]);
    await db.query(`UPDATE public.table_sessions SET is_test = false`);
    expect(await listed(captain.token)).toHaveLength(1);
    await db.query(`UPDATE public.table_session_devices SET blocked_until = now() + interval '1 day' WHERE id = (SELECT captain_device_id FROM public.table_sessions)`);
    expect(await listed(captain.token)).toEqual([]);
  });

  it("gives nothing for a cookie that is not a phone's, and for a table that is not there", async () => {
    expect(await elsewhere.readElsewhere(["made-up-cookie"], T2)).toEqual([]);
    expect(await elsewhere.readElsewhere([], T2)).toEqual([]);
    const { captain } = await openAt(T1);
    expect(await elsewhere.readElsewhere([captain.token], "33333333-1111-0000-0000-00000000ffff")).toEqual([]);
  });

  it("lists each table once, however many cookies point at it", async () => {
    const { captain } = await openAt(T1);
    expect(await elsewhere.readElsewhere([captain.token, captain.token], T2)).toHaveLength(1);
  });

  describe("which cookies are read", () => {
    const ids = Array.from({ length: 7 }, (_, i) => `33333333-1111-0000-0000-00000000000${i + 1}`);
    const requestWith = (cookies: Record<string, string>) =>
      new NextRequest("http://localhost/api/table-session", { headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") } });

    it("only other tables' cookies, at most five, each once, and never the shared old cookie", () => {
      const cookies: Record<string, string> = { tzs_table: "legacy", [`tzs_table_${T2}`]: "own" };
      ids.forEach((id, i) => (cookies[`tzs_table_${id}`] = `t${i}`));
      cookies["tzs_table_33333333-1111-0000-0000-0000000000aa"] = "t0"; // the same phone identity under another name
      const tokens = http.otherTableCookies(requestWith(cookies), T2);
      expect(tokens).toHaveLength(5);
      expect(tokens).not.toContain("legacy");
      expect(tokens).not.toContain("own");
      expect(new Set(tokens).size).toBe(5);
    });

    it("is empty for a phone with only this table's cookie", () => {
      expect(http.otherTableCookies(requestWith({ [`tzs_table_${T2}`]: "own" }), T2)).toEqual([]);
    });
  });

  describe("GET /api/table-session", () => {
    const get = async (cookies: Record<string, string>, tableId: string) => {
      const request = new NextRequest("http://localhost/api/table-session", {
        headers: { "X-Table-Id": tableId, cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") },
      });
      const response = await route.GET(request);
      return { status: response.status, json: await response.json() };
    };

    it("tells a phone with no place at this table about its order at another one", async () => {
      const { captain } = await openAt(T1);
      const answer = await get({ [`tzs_table_${T1}`]: captain.token }, T2);
      expect(answer.status).toBe(200);
      expect(answer.json).toMatchObject({ ok: true, view: { state: "none" }, elsewhere: [{ tableNumber: "T1", state: "preparing" }] });
      expect(JSON.stringify(answer.json)).not.toMatch(/Pema/); // the table and its status, never a name
    });

    it("says nothing to a phone with no other table, and nothing to a member of the table on screen", async () => {
      const { captain } = await openAt(T1);
      expect((await get({}, T2)).json.elsewhere).toEqual([]);
      const atTable = await get({ [`tzs_table_${T1}`]: captain.token }, T1);
      expect(atTable.json.view.state).toBe("member");
      expect(atTable.json.elsewhere).toBeUndefined();
    });
  });
});
