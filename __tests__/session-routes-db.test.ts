import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// The customer endpoints (plan 14.5) against a REAL Postgres: the routes are thin, so what is tested is
// the seam: the cookie goes in and out only through the header, the body is validated and size-limited,
// each refusal reason gets its status, and a whole visit works through HTTP alone. The rules themselves
// are tested in the service suites. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

// resolveTableToken goes through the Supabase client and a cache; here it reads the real table row.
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

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const T1 = "33333333-1111-0000-0000-000000000001";
const CAT = "66666666-0000-0000-0000-000000000001";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const TEA = "44444444-1111-0000-0000-000000000002";
const TEA_R = "55555555-1111-0000-0000-000000000002";

suite("customer endpoints (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let first: typeof import("@/lib/sessions/first-order");
  let http: typeof import("@/lib/sessions/http");
  let tableToken = "";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const routes = {} as Record<string, any>;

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
    first = await import("@/lib/sessions/first-order");
    http = await import("@/lib/sessions/http");
    routes.identity = await import("@/app/api/t/[token]/identity/route");
    routes.draft = await import("@/app/api/t/[token]/draft/route");
    routes.join = await import("@/app/api/t/[token]/join/route");
    routes.state = await import("@/app/api/table-session/route");
    routes.resume = await import("@/app/api/table-session/resume/route");
    routes.basket = await import("@/app/api/table-session/basket/route");
    routes.basketRow = await import("@/app/api/table-session/basket/[id]/route");
    routes.send = await import("@/app/api/table-session/send/route");
    routes.respond = await import("@/app/api/table-session/join-requests/[id]/respond/route");
    routes.remove = await import("@/app/api/table-session/members/[guestNumber]/remove/route");
    routes.undo = await import("@/app/api/table-session/rounds/[id]/undo/route");
    routes.cancel = await import("@/app/api/table-session/lines/[id]/cancel/route");
    closePool = (await import("@/lib/db")).pool.end.bind((await import("@/lib/db")).pool);
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  }, 30_000); // the pool and the drop can be slow when the whole suite runs at once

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
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T1')`, [T1, BIZ_A]);
    tableToken = (await db.query(`SELECT public_token FROM public.restaurant_tables WHERE id = $1`, [T1])).rows[0].public_token;
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name) VALUES ($1, $2, 'Food')`, [CAT, BIZ_A]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name) VALUES ($1, $3, 'Pork Momo'), ($2, $3, 'Suja')`, [MOMO, TEA, CAT]);
    await db.query(`INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $3, 'Regular', 100), ($2, $4, 'Cup', 40)`, [MOMO_R, TEA_R, MOMO, TEA]);
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
  });

  // One request through a route handler: the same thing the server does, without the network.
  async function call(
    route: string,
    method: string,
    opts: {
      cookie?: string; cookies?: string; tableId?: string; body?: unknown; raw?: string; contentType?: string | null;
      params?: Record<string, string>; headers?: Record<string, string>;
    } = {},
  ) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.cookie) headers.cookie = `tzs_table=${opts.cookie}`;
    if (opts.cookies) headers.cookie = opts.cookies;
    if (opts.tableId) headers["X-Table-Id"] = opts.tableId;
    const body = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
    if (body !== undefined && opts.contentType !== null) headers["content-type"] = opts.contentType ?? "application/json";
    const request = new NextRequest("http://localhost/api/x", { method, headers, body });
    const response = await routes[route][method](request, { params: Promise.resolve(opts.params ?? {}) });
    const text = await response.text();
    const setCookie = response.headers.get("set-cookie");
    return {
      status: response.status,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      json: JSON.parse(text) as Record<string, any>,
      text,
      setCookie,
      setCookies: response.headers.getSetCookie(),
      cookie: setCookie ? /tzs_table=([^;]+)/.exec(setCookie)?.[1] : undefined,
      cacheControl: response.headers.get("cache-control"),
    };
  }

  const startAt = (nickname = "Pema") => call("draft", "POST", { body: { nickname }, params: { token: tableToken } });
  let keySeq = 0;
  const key = () => `http-key-${String(++keySeq).padStart(6, "0")}`;

  async function captainWithList() {
    const started = await startAt();
    const add = await call("basket", "POST", { cookie: started.cookie, body: { menuItemId: MOMO, sizeId: MOMO_R, quantity: 2 } });
    expect(add.status).toBe(200);
    return { cookie: started.cookie!, rowId: add.json.rowId as string };
  }
  const listOf = async (cookie: string) => {
    const state = await call("state", "GET", { cookie });
    return (state.json.basket.rows as Array<{ id: string; version: number }>).map((r) => ({ id: r.id, version: r.version }));
  };
  async function openTable() {
    const { cookie } = await captainWithList();
    const sent = await call("send", "POST", { cookie, body: { rows: await listOf(cookie), clientRequestId: key() } });
    expect(sent.status).toBe(200);
    const card = (await first.listFirstOrderCards(BIZ_A)).find((c) => c.request_id === sent.json.requestId);
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.json.requestId, businessId: BIZ_A, userId: USER_A, decision: "accept", expectedTotal: card?.total ?? 0 });
    expect(accepted.ok).toBe(true);
    await db.query(`UPDATE public.order_submissions SET created_at = created_at - interval '1 minute'`);
    return { cookie };
  }

  it("a new QR isolates identity and basket while an older tab keeps its own table", async () => {
    const t2 = "33333333-1111-0000-0000-000000000002";
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T2')`, [t2, BIZ_A]);
    const token2 = (await db.query(`SELECT public_token FROM public.restaurant_tables WHERE id = $1`, [t2])).rows[0].public_token;
    // An existing browser from before this change still resumes on its original table.
    const old = await startAt();
    const legacy = `tzs_table=${old.cookie}`;
    await call("basket", "POST", { cookie: old.cookie, body: { menuItemId: MOMO, sizeId: MOMO_R, quantity: 2 } });
    expect((await call("state", "GET", { cookies: legacy, tableId: T1 })).json.view.state).toBe("member");
    const fresh = await call("state", "GET", { cookies: legacy, tableId: t2 });
    expect(fresh.json.view.state).toBe("none");
    expect(fresh.json.basket).toBeUndefined();
    const started = await call("draft", "POST", { cookies: legacy, tableId: t2, params: { token: token2 }, body: { nickname: "New visit" } });
    expect(started.status).toBe(200);
    expect(started.setCookie).toContain(`tzs_table_${t2}=`);
    const cookies = `${legacy}; ${started.setCookie!.split(";")[0]}`;
    const second = await call("state", "GET", { cookies, tableId: t2 });
    expect(second.json.view.tableId).toBe(t2);
    expect(second.json.basket.rows).toHaveLength(0);
    await call("basket", "POST", { cookies, tableId: t2, body: { menuItemId: TEA, sizeId: TEA_R, quantity: 1 } });
    const first = await call("state", "GET", { cookies, tableId: T1 });
    expect(first.json.view.tableId).toBe(T1);
    expect(first.json.basket.rows).toHaveLength(1);
    expect(first.json.basket.rows[0].menuItemId).toBe(MOMO);
    expect((await call("state", "GET", { cookies, tableId: t2 })).json.basket.rows[0].menuItemId).toBe(TEA);
  });

  // Retest RT01: the answer to "start" or "join" is lost, with the cookie it carried. The phone is given its
  // identity before it asks, so it is still recognised.
  describe("when the answer to a start or a join is lost", () => {
    const ISSUED = new RegExp(`^tzs_next_${T1}_[0-9a-f]{12}$`);
    /** The issued cookies a phone holds for T1, oldest first, as [name, token]. */
    const issuedIn = (jar: Map<string, string>) => [...jar].filter(([name]) => ISSUED.test(name));
    type Sent = Awaited<ReturnType<typeof call>>;
    /** A phone: keeps the cookies of the answers it receives, as a browser does. An answer it never receives changes nothing. */
    function phone() {
      const jar = new Map<string, string>();
      const cookies = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ") || undefined;
      const receive = (answer: Sent) => {
        for (const line of answer.setCookies as string[]) {
          const [name, value] = line.split(";")[0].split("=");
          if (!value || /max-age=0(;|$)/i.test(line)) jar.delete(name);
          else jar.set(name, value);
        }
        return answer;
      };
      const send = (route: string, method: string, opts: Parameters<typeof call>[2] = {}) =>
        call(route, method, { tableId: T1, params: { token: tableToken }, cookies: cookies(), ...opts });
      const get = async (route: string, method: string, opts: Parameters<typeof call>[2] = {}) => receive(await send(route, method, opts));
      const identify = () => get("identity", "POST", { body: {} });
      return {
        jar,
        get,
        send,
        receive,
        identify,
        view: async () => (await get("state", "GET")).json.view,
        /** What the page does: identity first, then start or join. */
        ask: async (route: "draft" | "join", nickname: string) => {
          await identify();
          return get(route, "POST", { body: { nickname } });
        },
        /** The same, but the answer to the start or join never arrives. */
        askAndLose: async (route: "draft" | "join", nickname: string) => {
          await identify();
          return send(route, "POST", { body: { nickname } });
        },
      };
    }
    const count = async (table: string, where = "true") => (await db.query(`SELECT count(*)::int AS n FROM public.${table} WHERE ${where}`)).rows[0].n as number;
    const pendingAsks = () => count("table_access_requests", "status = 'pending'");
    const allow = (captain: ReturnType<typeof phone>, requestId: string, decision: "allow" | "decline" = "allow") =>
      captain.get("respond", "POST", { params: { id: requestId }, body: { decision } });
    const onlyAsk = async () => (await db.query(`SELECT id FROM public.table_access_requests WHERE status = 'pending'`)).rows[0].id as string;
    async function seatedCaptain() {
      const captain = phone();
      expect((await captain.ask("draft", "Pema")).status).toBe(200);
      return captain;
    }

    it("the identity step creates nothing, and a repeat keeps the same unused token", async () => {
      const guest = phone();
      const first = await guest.identify();
      expect(first.json).toEqual({ ok: true });
      expect(first.setCookies).toHaveLength(1);
      expect(first.setCookies[0]).toMatch(new RegExp(`^tzs_next_${T1}_[0-9a-f]{12}=[A-Za-z0-9_-]{43};`));
      expect(first.setCookies[0].toLowerCase()).toContain("httponly");
      const held = [...guest.jar];
      await guest.identify();
      expect([...guest.jar]).toEqual(held);
      expect(await count("table_session_devices")).toBe(0);
      expect(await count("table_sessions")).toBe(0);
    });

    it("an answered start leaves one table cookie and drops the issued one", async () => {
      const captain = phone();
      await captain.identify();
      const [[, issued]] = issuedIn(captain.jar);
      const started = await captain.get("draft", "POST", { body: { nickname: "Pema" } });
      expect(started.status).toBe(200);
      expect(started.text).not.toContain(issued);
      expect([...captain.jar]).toEqual([[`tzs_table_${T1}`, issued]]);
    });

    it("a lost identity answer costs nothing: the next try works", async () => {
      const captain = phone();
      await captain.send("identity", "POST", { body: {} }); // never received
      expect(captain.jar.size).toBe(0);
      expect((await captain.ask("draft", "Pema")).status).toBe(200);
      expect(await count("table_session_devices")).toBe(1);
    });

    it("a lost start answer: a reload finds the phone is the captain, and it can use its list", async () => {
      const captain = phone();
      expect((await captain.askAndLose("draft", "Pema")).status).toBe(200);
      expect(await captain.view()).toMatchObject({ state: "member", tableId: T1, you: { isCaptain: true } });
      expect((await captain.get("basket", "POST", { body: { menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 } })).status).toBe(200);
      expect(issuedIn(captain.jar)).toHaveLength(1); // still the phone's proof: no answer rewrote it
      expect(await count("table_session_devices")).toBe(1);
    });

    it("a lost start answer: pressing again without a reload says the phone is already at the table", async () => {
      const captain = phone();
      await captain.askAndLose("draft", "Pema");
      const again = await captain.ask("draft", "Pema");
      expect(again.json).toEqual({ ok: false, reason: "already_member" });
      expect(await captain.view()).toMatchObject({ state: "member", you: { isCaptain: true } });
      expect(await count("table_sessions")).toBe(1);
      expect(await count("table_session_devices")).toBe(1);
    });

    it("a lost join answer: a reload finds the phone waiting, and Allow lets THIS phone in", async () => {
      const captain = await seatedCaptain();
      const guest = phone();
      expect((await guest.askAndLose("join", "Dorji")).status).toBe(200);
      expect(await guest.view()).toMatchObject({ state: "visitor", waiting: true, nickname: "Dorji" });
      await allow(captain, await onlyAsk());
      expect(await guest.view()).toMatchObject({ state: "member", you: { isCaptain: false, nickname: "Dorji" } });
    });

    it("lost join answers, repeated: one request, so the table's limit is not used up", async () => {
      await seatedCaptain();
      const guest = phone();
      await guest.askAndLose("join", "Dorji");
      for (let i = 0; i < 5; i++) expect((await guest.askAndLose("join", "Dorji")).json.reason).toBe("already_waiting");
      expect(await pendingAsks()).toBe(1);
      expect(await count("table_session_devices")).toBe(2);
      expect((await phone().ask("join", "Sonam")).status).toBe(200);
    });

    it("a lost join answer that the captain already allowed: pressing again says the phone is in", async () => {
      const captain = await seatedCaptain();
      const guest = phone();
      await guest.askAndLose("join", "Dorji");
      await allow(captain, await onlyAsk());
      expect((await guest.ask("join", "Dorji")).json.reason).toBe("already_member");
      expect(await guest.view()).toMatchObject({ state: "member" });
      expect(await count("table_session_devices")).toBe(2);
    });

    it("asking again after a No, with the new answer lost: the phone is recognised under its new ask, not the old one", async () => {
      const captain = await seatedCaptain();
      const guest = phone();
      const first = await guest.ask("join", "Dorji");
      await allow(captain, first.json.requestId, "decline");
      await guest.askAndLose("join", "Dorji");
      expect(await guest.view()).toMatchObject({ state: "visitor", waiting: true, guestNumber: 3 });
      await allow(captain, await onlyAsk());
      expect(await guest.view()).toMatchObject({ state: "member", you: { guestNumber: 3 } });
    });

    it("a returning phone, still holding an old visit's cookie for this table, is recognised after a lost answer", async () => {
      const returning = phone();
      await returning.ask("draft", "Old visit");
      await db.query(`UPDATE public.table_sessions SET status = 'closed', closed_at = now(), close_reason = 'owner_closed'`);
      const old = returning.jar.get(`tzs_table_${T1}`);
      await seatedCaptain();
      await returning.askAndLose("join", "Back again");
      expect(returning.jar.get(`tzs_table_${T1}`)).toBe(old); // the old cookie is still there, and must not win
      expect(await returning.view()).toMatchObject({ state: "visitor", waiting: true, nickname: "Back again" });
      await returning.identify(); // a new token under a new name: nothing the phone holds is written over
      expect(returning.jar.get(`tzs_table_${T1}`)).toBe(old);
      expect(issuedIn(returning.jar)).toHaveLength(2);
      expect(await returning.view()).toMatchObject({ state: "visitor", waiting: true, nickname: "Back again" });
    });

    it("a retry that arrives while the first try is still running makes one device (join)", async () => {
      await seatedCaptain();
      const guest = phone();
      await guest.identify();
      const tries = await Promise.all([1, 2].map(() => guest.send("join", "POST", { body: { nickname: "Dorji" } })));
      expect(tries.map((t) => t.json.reason ?? "ok").sort()).toEqual(["already_waiting", "ok"]);
      expect(await pendingAsks()).toBe(1);
      expect(await count("table_session_devices")).toBe(2);
    });

    it("a retry that arrives while the first try is still running makes one device (start)", async () => {
      const captain = phone();
      await captain.identify();
      const tries = await Promise.all([1, 2].map(() => captain.send("draft", "POST", { body: { nickname: "Pema" } })));
      expect(tries.map((t) => t.json.reason ?? "ok").sort()).toEqual(["already_member", "ok"]);
      expect(await count("table_session_devices")).toBe(1);
    });

    // The lookup before the lock cannot see a device that is not committed yet, so the one after the lock has to.
    it.each(["join", "draft"] as const)("a %s that waited for the lock behind its own earlier try sees what that try made", async (route) => {
      if (route === "join") await seatedCaptain();
      const guest = phone();
      await guest.identify();
      const issuedTokens = issuedIn(guest.jar).map(([, token]) => token);
      const sessions = await import("@/lib/sessions/service");
      const table = { businessId: BIZ_A, tableId: T1, nickname: "Dorji", issuedTokens };
      const [a, b] = await Promise.all(
        route === "join" ? [sessions.requestJoin(table), sessions.requestJoin(table)] : [sessions.startDraft(table), sessions.startDraft(table)],
      );
      expect([a, b].map((r) => (r.ok ? "ok" : r.reason)).sort()).toEqual([route === "join" ? "already_waiting" : "already_member", "ok"]);
    });

    // Removal is not a ban (the guest may ask again), but recovering an identity must never give the place back.
    it("a removed guest is not let back in by the issued token: only a new Allow does that", async () => {
      const captain = await seatedCaptain();
      const guest = phone();
      await guest.askAndLose("join", "Dorji");
      await allow(captain, await onlyAsk());
      expect((await captain.get("remove", "POST", { params: { guestNumber: "2" }, body: {} })).status).toBe(200);
      expect(await guest.view()).toMatchObject({ state: "visitor", waiting: false, answer: "removed" });
      expect((await guest.get("basket", "POST", { body: { menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 } })).status).toBe(401);
      expect((await guest.ask("join", "Dorji")).status).toBe(200);
      expect(await guest.view()).toMatchObject({ state: "visitor", waiting: true });
    });

    it("a blocked phone stays blocked through the identity step", async () => {
      await seatedCaptain();
      const guest = phone();
      await guest.askAndLose("join", "Dorji");
      await db.query(`UPDATE public.table_session_devices SET blocked_until = now() + interval '1 hour' WHERE role = 'visitor'`);
      expect((await guest.ask("join", "Dorji")).json.reason).toBe("blocked");
      expect(await count("table_session_devices")).toBe(2);
    });

    it("a lost answer from an ended party opens nothing of the next party's", async () => {
      const guest = phone();
      await guest.askAndLose("draft", "First party");
      await db.query(`UPDATE public.table_sessions SET status = 'closed', closed_at = now(), close_reason = 'draft_ended'`);
      await seatedCaptain();
      expect(await guest.view()).toEqual({ state: "none" });
      expect((await guest.get("basket", "POST", { body: { menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 } })).status).toBe(401);
      expect((await guest.ask("join", "First party")).status).toBe(200);
    });

    it("only a token of the issued shape is used for a new device", async () => {
      const captain = phone();
      captain.jar.set(`tzs_next_${T1}_000000000000`, "chosen-by-someone");
      expect((await captain.get("draft", "POST", { body: { nickname: "Pema" } })).status).toBe(200);
      expect(captain.jar.get(`tzs_table_${T1}`)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("the identity step refuses a form post from another site", async () => {
      const refused = await call("identity", "POST", { raw: "{}", contentType: "text/plain", params: { token: tableToken } });
      expect(refused.status).toBe(400);
      expect(refused.setCookies).toEqual([]);
    });

    it("where cookies are secure, only a cookie this host set over HTTPS is read as issued", async () => {
      vi.stubEnv("NODE_ENV", "production");
      try {
        const captain = phone();
        // a cookie without the prefix could have been planted by another subdomain or a plain-HTTP page
        captain.jar.set(`tzs_next_${T1}_000000000000`, "P".repeat(43));
        const given = await captain.identify();
        expect(given.setCookies[0]).toMatch(new RegExp(`^__Host-tzs_next_${T1}_[0-9a-f]{12}=`));
        const issued = given.setCookies[0].split(";")[0].split("=")[1];
        const started = await captain.get("draft", "POST", { body: { nickname: "Pema" } });
        expect(captain.jar.get(`tzs_table_${T1}`)).toBe(issued);
        const dropped = started.setCookies.find((line: string) => line.startsWith("__Host-tzs_next_"))!;
        // a browser ignores a __Host- cookie, even its removal, without Secure and Path=/
        expect(dropped.toLowerCase()).toContain("max-age=0");
        expect(dropped.toLowerCase()).toContain("secure");
        expect(dropped.toLowerCase()).toContain("path=/");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    // Codex review, finding 1: two tabs of a browser with no cookie yet each ask for an identity before either answer
    // is in. The two answers can arrive in either order, before or after the start or join.
    describe("two tabs that ask for an identity at the same time", () => {
      const cases = (["draft", "join"] as const).flatMap((route) => [0, 1].map((first) => ({ route, first })));
      const recognised = (route: "draft" | "join") =>
        route === "draft" ? { state: "member", you: { isCaptain: true } } : { state: "visitor", waiting: true };
      async function twoIdentities(route: "draft" | "join") {
        if (route === "join") await seatedCaptain();
        const browser = phone();
        const answers = await Promise.all([1, 2].map(() => browser.send("identity", "POST", { body: {} })));
        return { browser, answers, before: await count("table_session_devices") };
      }

      it.each(cases)("a lost $route made before the other tab's answer arrives is still this browser's (answer $first first)", async ({ route, first }) => {
        const { browser, answers, before } = await twoIdentities(route);
        browser.receive(answers[first]);
        expect((await browser.send(route, "POST", { body: { nickname: "Pema" } })).status).toBe(200); // lost
        browser.receive(answers[1 - first]); // the delayed answer must not take the proof away
        expect(await browser.view()).toMatchObject(recognised(route));
        // and the other tab, asking now, is told the browser already has its place
        const again = await browser.ask(route, "Pema");
        expect(again.json.reason).toBe(route === "draft" ? "already_member" : "already_waiting");
        expect(await count("table_session_devices")).toBe(before + 1);
      });

      // The tab that asked first sent one token; the tab that asks later sends both. Whichever the server carries out
      // first, they end as one device.
      it.each(cases)("a $route from each tab makes one device (the server takes the $first request first)", async ({ route, first }) => {
        const { browser, answers, before } = await twoIdentities(route);
        const request = () => {
          const cookies = [...browser.jar].map(([name, value]) => `${name}=${value}`).join("; ");
          return () => browser.send(route, "POST", { cookies, body: { nickname: "Pema" } });
        };
        browser.receive(answers[0]);
        const early = request();
        browser.receive(answers[1]);
        const late = request();
        const order = first === 0 ? [early, late] : [late, early];
        const results = [await order[0](), await order[1]()];
        expect(results.map((r) => r.status)).toEqual([200, 409]);
        expect(results[1].json.reason).toBe(route === "draft" ? "already_member" : "already_waiting");
        expect(await count("table_session_devices")).toBe(before + 1);
        expect(await browser.view()).toMatchObject(recognised(route));
      });

      it("an identity answer never sets or removes any cookie but the one it issues", async () => {
        const captain = phone();
        await captain.askAndLose("draft", "Pema");
        const held = [...captain.jar];
        const answer = await captain.identify();
        expect(answer.setCookies).toHaveLength(1);
        expect(held.map(([name]) => name).some((name) => answer.setCookies[0].startsWith(`${name}=`))).toBe(false);
        for (const [name, value] of held) expect(captain.jar.get(name)).toBe(value);
      });
    });

    it("a captain who allows one of two asks from the same browser lets that browser in", async () => {
      const captain = await seatedCaptain();
      const guest = phone();
      // two tabs whose requests do not share a token (a tab on a page from before this step existed has none)
      await guest.askAndLose("join", "Dorji");
      const old = await call("join", "POST", { tableId: T1, params: { token: tableToken }, body: { nickname: "Dorji" } });
      guest.jar.set(`tzs_table_${T1}`, old.setCookies[0].split(";")[0].split("=")[1]);
      const asks = (await db.query(`SELECT id FROM public.table_access_requests WHERE status = 'pending' ORDER BY created_at`)).rows;
      await allow(captain, asks[0].id); // the older one
      expect(await guest.view()).toMatchObject({ state: "member" });
    });
  });

  // #101 (F02): staff move an order from T1 to T2. The database moves the party's phones with it, but a phone's
  // cookie is named for the table it joined (tzs_table_<T1>). The party must find its way to T2 on its own.
  describe("when staff move the table's order", () => {
    const T2 = "33333333-1111-0000-0000-000000000002";
    const T3 = "33333333-1111-0000-0000-000000000003";
    let token2 = "";
    const asT1 = (cookie: string) => `tzs_table_${T1}=${cookie}`;
    const cookieOf = (setCookie: string | null) => /tzs_table_[^=]+=([^;]+)/.exec(setCookie ?? "")![1];
    const publicToken = async (id: string) => (await db.query(`SELECT public_token FROM public.restaurant_tables WHERE id = $1`, [id])).rows[0].public_token as string;

    beforeEach(async () => {
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T2'), ($2, $3, 'T3')`, [T2, T3, BIZ_A]);
      token2 = await publicToken(T2);
    });
    // what the owner's "move this table's order" does: the order's table changes and the database trigger follows
    const moveOrder = (to: string) => db.query(`UPDATE public.orders SET table_id = $1 WHERE table_id = $2 AND payment_status = 'pending'`, [to, T1]);

    // A guest whose join answer was lost, then allowed: all it holds is the cookie issued for T1.
    async function allowedWithoutAnswer(prefix = "tzs_next_") {
      const { cookie } = await openTable();
      const given = await call("identity", "POST", { tableId: T1, params: { token: tableToken }, body: {} });
      const issued = given.setCookies[0].split(";")[0];
      expect(issued.startsWith(`${prefix}${T1}_`)).toBe(true);
      const lost = await call("join", "POST", { cookies: issued, tableId: T1, params: { token: tableToken }, body: { nickname: "Dorji" } });
      expect(lost.status).toBe(200);
      await call("respond", "POST", { cookie, params: { id: lost.json.requestId }, body: { decision: "allow" } });
      return { issued, captain: cookie };
    }

    it("a phone that never got its join answer still finds its party after a move", async () => {
      const { issued } = await allowedWithoutAnswer();
      await moveOrder(T2);
      const old = await call("state", "GET", { cookies: issued, tableId: T1 });
      expect(old.json.view).toEqual({ state: "moved", tableNumber: "T2", tableToken: token2 });
      expect(cookieOf(old.setCookie)).toBe(issued.split("=")[1]);
    });

    // Codex review, finding 2
    it("scanning the new table's QR first finds a phone that holds only its issued cookie", async () => {
      const { issued } = await allowedWithoutAnswer();
      await moveOrder(T2);
      const there = await call("state", "GET", { cookies: issued, tableId: T2 });
      expect(there.json.view).toMatchObject({ state: "member", tableId: T2 });
      expect((await call("basket", "POST", { cookies: issued, tableId: T2, body: { menuItemId: TEA, sizeId: TEA_R, quantity: 1 } })).status).toBe(200);
    });

    it("the same with the secure cookie name", async () => {
      vi.stubEnv("NODE_ENV", "production");
      try {
        const { issued } = await allowedWithoutAnswer("__Host-tzs_next_");
        await moveOrder(T2);
        expect((await call("state", "GET", { cookies: issued, tableId: T2 })).json.view).toMatchObject({ state: "member", tableId: T2 });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("an issued cookie opens no table its device is not at", async () => {
      const { issued } = await allowedWithoutAnswer();
      // the party did not move: another table's QR gives nothing
      const other = await call("state", "GET", { cookies: issued, tableId: T2 });
      expect(other.json.view).toEqual({ state: "none" });
      expect(other.json.basket).toBeUndefined();
      expect(other.setCookie).toBeNull();
      await moveOrder(T2);
      // and after the move, only the table it moved to
      expect((await call("state", "GET", { cookies: issued, tableId: T3 })).json.view).toEqual({ state: "none" });
      // a token no device has opens nothing anywhere
      const unused = `tzs_next_${T1}_000000000000=${"Q".repeat(43)}`;
      expect((await call("state", "GET", { cookies: unused, tableId: T2 })).json.view).toEqual({ state: "none" });
    });

    it("after the moved party's table is closed, its issued cookie opens nothing of the next party's", async () => {
      const { issued } = await allowedWithoutAnswer();
      await moveOrder(T2);
      await db.query(`UPDATE public.table_sessions SET status = 'closed', closed_at = now(), close_reason = 'owner_closed'`);
      await call("draft", "POST", { tableId: T2, params: { token: token2 }, body: { nickname: "Next party" } });
      expect((await call("state", "GET", { cookies: issued, tableId: T2 })).json.view).toEqual({ state: "none" });
      expect((await call("basket", "POST", { cookies: issued, tableId: T2, body: { menuItemId: TEA, sizeId: TEA_R, quantity: 1 } })).status).toBe(401);
    });

    // What a phone holds from an earlier visit must not stand in the way of where its party is now.
    async function earlierVisitAt(table: string, publicTokenOfTable: string) {
      const old = await call("draft", "POST", { tableId: table, params: { token: publicTokenOfTable }, body: { nickname: "Old visit" } });
      await db.query(`UPDATE public.table_sessions SET status = 'closed', closed_at = now(), close_reason = 'owner_closed' WHERE table_id = $1`, [table]);
      return `tzs_table_${table}=${cookieOf(old.setCookie)}`;
    }

    it("an old visit's cookie for the new table does not hide the party that moved there", async () => {
      const old = await earlierVisitAt(T2, token2);
      const { issued } = await allowedWithoutAnswer();
      await moveOrder(T2);
      expect((await call("state", "GET", { cookies: `${old}; ${issued}`, tableId: T2 })).json.view).toMatchObject({ state: "member", tableId: T2 });
    });

    it("an old visit's cookie for the old table does not hide where the party went", async () => {
      const old = await earlierVisitAt(T1, tableToken);
      const { issued } = await allowedWithoutAnswer();
      await moveOrder(T2);
      const there = await call("state", "GET", { cookies: `${old}; ${issued}`, tableId: T1 });
      expect(there.json.view).toEqual({ state: "moved", tableNumber: "T2", tableToken: token2 });
    });

    it("before the move the phone is a member at T1", async () => {
      const { cookie } = await openTable();
      expect((await call("state", "GET", { cookies: asT1(cookie), tableId: T1 })).json.view).toMatchObject({ state: "member", tableId: T1 });
    });

    it("the old table's page tells the phone its party moved to T2 and where, and gives it the T2 cookie", async () => {
      const { cookie } = await openTable();
      await moveOrder(T2);
      const old = await call("state", "GET", { cookies: asT1(cookie), tableId: T1 });
      expect(old.status).toBe(200);
      expect(old.json.view).toEqual({ state: "moved", tableNumber: "T2", tableToken: token2 });
      expect(old.json.basket).toBeUndefined(); // nothing of the party's list is shown on the table it left
      expect(old.setCookie).toContain(`tzs_table_${T2}=${cookie}`);
    });

    it("the new table's page lets the phone straight in with the cookie it already holds, and keeps its list and bill", async () => {
      const { cookie } = await openTable();
      await moveOrder(T2);
      const fresh = await call("state", "GET", { cookies: asT1(cookie), tableId: T2 });
      expect(fresh.json.view).toMatchObject({ state: "member", tableId: T2, tableNumber: "T2" });
      expect(fresh.json.order).toBeTruthy(); // the same bill follows the party
      expect(fresh.setCookie).toContain(`tzs_table_${T2}=${cookie}`); // the cookie is renamed for the new table
      // and once it has the new name it needs nothing else
      const again = await call("state", "GET", { cookies: `tzs_table_${T2}=${cookie}`, tableId: T2 });
      expect(again.json.view).toMatchObject({ state: "member", tableId: T2 });
      expect(again.setCookie).toBeNull();
    });

    it("every phone of the party finds the new table by itself, a guest as well as the captain", async () => {
      const { cookie: captain } = await openTable();
      const joined = await call("join", "POST", { tableId: T1, params: { token: tableToken }, body: { nickname: "Dorji" } });
      const guest = cookieOf(joined.setCookie);
      await call("respond", "POST", { cookies: asT1(captain), tableId: T1, params: { id: joined.json.requestId }, body: { decision: "allow" } });
      await moveOrder(T2);
      for (const [name, cookie, isCaptain] of [["captain", captain, true], ["guest", guest, false]] as const) {
        const moved = await call("state", "GET", { cookies: asT1(cookie), tableId: T1 });
        expect(moved.json.view, name).toMatchObject({ state: "moved", tableNumber: "T2" });
        const there = await call("state", "GET", { cookies: asT1(cookie), tableId: T2 });
        expect(there.json.view, name).toMatchObject({ state: "member", tableId: T2, you: { isCaptain } });
      }
    });

    it("the moved phone can keep ordering at T2 with its old cookie", async () => {
      const { cookie } = await openTable();
      await moveOrder(T2);
      const add = await call("basket", "POST", { cookies: asT1(cookie), tableId: T2, body: { menuItemId: TEA, sizeId: TEA_R, quantity: 1 } });
      expect(add.status).toBe(200);
    });

    it("only a phone that is really part of the party: a stranger scanning either QR gets nothing", async () => {
      await openTable();
      await moveOrder(T2);
      for (const tableId of [T1, T2]) {
        const stranger = await call("state", "GET", { tableId });
        expect(stranger.json.view).toEqual({ state: "none" });
        expect(stranger.setCookie).toBeNull();
      }
      // a made-up cookie is a stranger too
      expect((await call("state", "GET", { cookies: `tzs_table_${T1}=${"x".repeat(40)}`, tableId: T2 })).json.view).toEqual({ state: "none" });
    });

    it("keeps tables apart: a phone at another table is not pulled into T2, and keeps its own table", async () => {
      const { cookie } = await openTable();
      const other = await call("draft", "POST", { tableId: T3, params: { token: await publicToken(T3) }, body: { nickname: "Karma" } });
      const otherCookie = cookieOf(other.setCookie);
      await moveOrder(T2);
      // T3's phone at T2: not a member, not "moved" (it was never at T1 or T2)
      expect((await call("state", "GET", { cookies: `tzs_table_${T3}=${otherCookie}`, tableId: T2 })).json.view).toEqual({ state: "none" });
      expect((await call("state", "GET", { cookies: `tzs_table_${T3}=${otherCookie}`, tableId: T3 })).json.view).toMatchObject({ state: "member", tableId: T3 });
      // a phone holding BOTH cookies keeps both tables apart
      const both = `${asT1(cookie)}; tzs_table_${T3}=${otherCookie}`;
      expect((await call("state", "GET", { cookies: both, tableId: T3 })).json.view).toMatchObject({ state: "member", tableId: T3 });
      expect((await call("state", "GET", { cookies: both, tableId: T2 })).json.view).toMatchObject({ state: "member", tableId: T2, tableNumber: "T2" });
    });

    it("says nothing once the party's table is closed", async () => {
      const { cookie } = await openTable();
      await moveOrder(T2);
      await db.query(`UPDATE public.table_sessions SET status = 'closed', closed_at = now(), close_reason = 'owner_closed'`);
      expect((await call("state", "GET", { cookies: asT1(cookie), tableId: T1 })).json.view).toEqual({ state: "none" });
      expect((await call("state", "GET", { cookies: asT1(cookie), tableId: T2 })).json.view).toEqual({ state: "none" });
    });

    it("does not point a phone at a table of another restaurant", async () => {
      const { cookie } = await openTable();
      await moveOrder(T2);
      const bizB = "22222222-0000-0000-0000-00000000000b";
      const userB = "11111111-0000-0000-0000-00000000000b";
      const tB = "33333333-2222-0000-0000-000000000001";
      await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'b@example.test', 'x')`, [userB]);
      await db.query(`INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, 'Cafe b', '17000001', 'restaurant-owner', 'approved', false)`, [userB]);
      await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Paro', 0, 0)`, [bizB, userB]);
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'B1')`, [tB, bizB]);
      expect((await call("state", "GET", { cookies: `tzs_table_${tB}=${cookie}`, tableId: tB })).json.view).toEqual({ state: "none" });
    });
  });

  it.each(["captain", "member"])("a stale tab cannot replace its %s identity by joining the same table", async (role) => {
    const captain = await call("draft", "POST", { tableId: T1, params: { token: tableToken }, body: { nickname: "Pema" } });
    expect(captain.status).toBe(200);
    const captainCookie = captain.setCookie!.split(";")[0];
    let cookies = captainCookie;
    if (role === "member") {
      const joined = await call("join", "POST", { tableId: T1, params: { token: tableToken }, body: { nickname: "Dorji" } });
      expect(joined.status).toBe(200);
      cookies = joined.setCookie!.split(";")[0];
      const allowed = await call("respond", "POST", { cookies: captainCookie, tableId: T1, params: { id: joined.json.requestId }, body: { decision: "allow" } });
      expect(allowed.status).toBe(200);
    }
    const before = await call("state", "GET", { cookies, tableId: T1 });
    expect(before.json.view).toMatchObject({ state: "member", you: { isCaptain: role === "captain" } });
    const devices = (await db.query(`SELECT * FROM public.table_session_devices ORDER BY id`)).rows;
    const requests = (await db.query(`SELECT * FROM public.table_access_requests ORDER BY id`)).rows;
    // The stale tab first tries to start: it is told it is already at this table. (A tab on an older page may still ask to join.)
    const start = await call("draft", "POST", { cookies, tableId: T1, params: { token: tableToken }, body: { nickname: "Stale tab" } });
    expect(start.json).toEqual({ ok: false, reason: "already_member" });
    expect(start.setCookie).toBeNull();
    const join = await call("join", "POST", { cookies, tableId: T1, params: { token: tableToken }, body: { nickname: "Stale tab" } });
    expect(join.status).toBe(409);
    expect(join.json).toEqual({ ok: false, reason: "already_member" });
    expect(join.setCookie).toBeNull();
    expect((await db.query(`SELECT * FROM public.table_session_devices ORDER BY id`)).rows).toEqual(devices);
    expect((await db.query(`SELECT * FROM public.table_access_requests ORDER BY id`)).rows).toEqual(requests);
    const after = await call("state", "GET", { cookies, tableId: T1 });
    expect(after.json.view).toEqual(before.json.view);
    expect((await call("basket", "POST", { cookies, tableId: T1, body: { menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 } })).status).toBe(200);
  });

  describe("the cookie and the answers", () => {
    it("starting a draft sets an httpOnly cookie and never puts the token in the body", async () => {
      const res = await startAt();
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({ ok: true, guestNumber: 1 });
      expect(res.json).not.toHaveProperty("token");
      expect(res.cookie).toBeTruthy();
      expect(res.text).not.toContain(res.cookie!);
      expect(res.setCookie).toMatch(/HttpOnly/i);
      expect(res.setCookie).toMatch(/SameSite=lax/i);
      expect(res.setCookie).toMatch(/Path=\//);
    });

    it("answers are never cached", async () => {
      expect((await startAt()).cacheControl).toBe("no-store");
      expect((await call("state", "GET")).cacheControl).toBe("no-store");
      expect((await call("basket", "POST", { body: {} })).cacheControl).toBe("no-store");
    });

    it("a token that cannot exist, or no table, is a 404 and costs no session", async () => {
      expect((await call("draft", "POST", { body: { nickname: "A" }, params: { token: "short" } })).status).toBe(404);
      expect((await call("draft", "POST", { body: { nickname: "A" }, params: { token: "zzzzzzzzzzzz" } })).status).toBe(404);
      expect((await db.query(`SELECT 1 FROM public.table_sessions`)).rowCount).toBe(0);
    });

    it("refuses a body that is not exactly what the endpoint takes", async () => {
      const at = { params: { token: tableToken } };
      expect((await call("draft", "POST", { raw: "not json", ...at })).status).toBe(400);
      expect((await call("draft", "POST", { body: { nickname: "A", extra: 1 }, ...at })).status).toBe(400);
      expect((await call("draft", "POST", { body: { nickname: 5 }, ...at })).status).toBe(400);
      expect((await call("draft", "POST", { body: { nickname: "A".repeat(20_000) }, ...at })).status).toBe(400);
      expect((await db.query(`SELECT 1 FROM public.table_sessions`)).rowCount).toBe(0);
    });

    it("takes only application/json, so a plain cross-site form post cannot start a draft or a join", async () => {
      const at = { params: { token: tableToken }, body: { nickname: "Pema" } };
      expect((await call("draft", "POST", { ...at, contentType: "text/plain" })).status).toBe(400);
      expect((await call("draft", "POST", { ...at, contentType: "application/x-www-form-urlencoded" })).status).toBe(400);
      expect((await call("draft", "POST", { ...at, contentType: null })).status).toBe(400);
      expect((await call("join", "POST", { ...at, contentType: "text/plain" })).status).toBe(400);
      expect((await db.query(`SELECT 1 FROM public.table_sessions`)).rowCount).toBe(0);
      expect((await call("draft", "POST", { ...at, contentType: "Application/JSON; charset=utf-8" })).status).toBe(200);
    });

    it("cuts a body off at the cap by what arrives, with or without a Content-Length", async () => {
      const at = { params: { token: tableToken } };
      const big = JSON.stringify({ nickname: "A".repeat(40_000) });
      expect((await call("draft", "POST", { raw: big, ...at })).status).toBe(400); // no Content-Length header
      // a body made of many small chunks, never one big one
      const chunk = new TextEncoder().encode("x".repeat(1024));
      let sent = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (sent++ < 64) controller.enqueue(chunk);
          else controller.close();
        },
      });
      const request = new NextRequest("http://localhost/api/x", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: stream,
        duplex: "half",
      } as ConstructorParameters<typeof NextRequest>[1]);
      const response = await routes.draft.POST(request, { params: Promise.resolve({ token: tableToken }) });
      expect(response.status).toBe(400);
      expect(sent).toBeLessThan(40); // it stopped reading once past 16 KB
      expect((await db.query(`SELECT 1 FROM public.table_sessions`)).rowCount).toBe(0);
    });

    it("gives each refusal its status", async () => {
      expect((await startAt("   ")).status).toBe(400); // bad_name
      expect((await call("basket", "POST", { body: { menuItemId: MOMO, sizeId: MOMO_R, quantity: 1 } })).status).toBe(401); // no cookie
      const { cookie } = await captainWithList();
      expect((await call("basket", "POST", { cookie, body: { menuItemId: MOMO, sizeId: MOMO_R, quantity: 0 } })).status).toBe(400); // bad_quantity
      expect((await startAt("Dorji")).status).toBe(409); // session_exists
      expect(http.statusFor("not_found")).toBe(404);
      expect(http.statusFor("not_allowed")).toBe(403);
      expect(http.statusFor("not_captain")).toBe(403);
      expect(http.statusFor("expired")).toBe(410);
      expect(http.statusFor("too_fast")).toBe(429);
      expect(http.statusFor("not_available")).toBe(503);
      expect(http.statusFor("busy")).toBe(503); // nothing was decided: try again
      expect(http.statusFor("list_changed")).toBe(409);
      expect(http.statusFor("something_new")).toBe(409); // an unlisted reason is a conflict, never a 200
    });

    it("kills the endpoints when ordering is switched off for the restaurant", async () => {
      await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = false WHERE business_id = $1`, [BIZ_A]);
      const res = await startAt();
      expect(res.status).toBe(503);
      expect(res.json.reason).toBe("not_available");
      expect(res.cookie).toBeUndefined();
    });
  });

  describe("the list", () => {
    it("adds, changes and removes a row, and the state shows it with the captain's name", async () => {
      const { cookie, rowId } = await captainWithList();
      const patched = await call("basketRow", "PATCH", { cookie, params: { id: rowId }, body: { quantity: 3, note: "no chilli" } });
      expect(patched.status).toBe(200);
      expect(patched.json.version).toBe(2);

      const state = await call("state", "GET", { cookie });
      expect(state.json.view).toMatchObject({ state: "member", status: "draft", you: { nickname: "Pema", isCaptain: true } });
      expect(state.json.basket.rows[0]).toMatchObject({ quantity: 3, note: "no chilli", mine: true });

      expect((await call("basketRow", "DELETE", { cookie, params: { id: rowId } })).status).toBe(200);
      expect((await call("state", "GET", { cookie })).json.basket.rows).toHaveLength(0);
    });

    it("a row id that is not an id is a 404, an empty change is a 400, and a stranger's cookie is a 401", async () => {
      const { cookie, rowId } = await captainWithList();
      expect((await call("basketRow", "PATCH", { cookie, params: { id: "nope" }, body: { quantity: 1 } })).status).toBe(404);
      expect((await call("basketRow", "PATCH", { cookie, params: { id: rowId }, body: {} })).status).toBe(400);
      expect((await call("basketRow", "DELETE", { cookie: "made-up-cookie", params: { id: rowId } })).status).toBe(401);
      expect((await call("basketRow", "DELETE", { params: { id: rowId } })).status).toBe(401);
    });

    it("a browser that is not admitted sees nothing of the table", async () => {
      await captainWithList();
      const none = await call("state", "GET");
      expect(none.json).toMatchObject({ ok: true, view: { state: "none" }, resume: { state: "none" } });
      expect(none.text).not.toContain("Pema");
      const forged = await call("state", "GET", { cookie: "made-up-cookie" });
      expect(forged.json.view).toEqual({ state: "none" });
    });
  });

  describe("sending", () => {
    it("the first send asks the owner and a retry with the same key replays; the next send of the open table goes straight through", async () => {
      const { cookie } = await captainWithList();
      const rows = await listOf(cookie);
      const clientRequestId = key();
      const sent = await call("send", "POST", { cookie, body: { rows, clientRequestId } });
      expect(sent.json).toMatchObject({ ok: true, replayed: false });
      expect(sent.json.requestId).toBeTruthy();
      const again = await call("send", "POST", { cookie, body: { rows, clientRequestId } });
      expect(again.json).toMatchObject({ ok: true, replayed: true, requestId: sent.json.requestId });

      // awaiting the owner: the list stays open, so a dish can be added (it waits for the owner's answer to be sent)
      const added = await call("basket", "POST", { cookie, body: { menuItemId: TEA, sizeId: TEA_R, quantity: 1 } });
      expect(added.status).toBe(200);
      expect(added.json.ok).toBe(true);
      // ...but it cannot be sent until the owner answers
      const early = await call("send", "POST", { cookie, body: { rows: await listOf(cookie), clientRequestId: key() } });
      expect(early.json.ok).toBe(false);

      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.json.requestId, businessId: BIZ_A, userId: USER_A, decision: "accept", expectedTotal: card.total });
      await db.query(`UPDATE public.order_submissions SET created_at = created_at - interval '1 minute'`);

      await call("basket", "POST", { cookie, body: { menuItemId: TEA, sizeId: TEA_R, quantity: 1 } });
      const round = await call("send", "POST", { cookie, body: { rows: await listOf(cookie), clientRequestId: key() } });
      expect(round.status).toBe(200);
      expect(round.json).toMatchObject({ ok: true, status: "placed", undoSeconds: 10 });
    });

    it("refuses a send that names rows twice, no rows, or a bad key", async () => {
      const { cookie } = await captainWithList();
      const [row] = await listOf(cookie);
      expect((await call("send", "POST", { cookie, body: { rows: [], clientRequestId: key() } })).status).toBe(400);
      expect((await call("send", "POST", { cookie, body: { rows: [row], clientRequestId: "short" } })).status).toBe(400);
      expect((await call("send", "POST", { cookie, body: { rows: [{ id: "x", version: 1 }], clientRequestId: key() } })).status).toBe(400);
      expect((await call("send", "POST", { body: { rows: [row], clientRequestId: key() } })).status).toBe(401);
      expect((await db.query(`SELECT 1 FROM public.order_submissions`)).rowCount).toBe(0);
    });

    it("undo and cancel work through HTTP and refuse a browser that does not belong", async () => {
      const { cookie } = await openTable();
      await call("basket", "POST", { cookie, body: { menuItemId: TEA, sizeId: TEA_R, quantity: 1 } });
      const round = await call("send", "POST", { cookie, body: { rows: await listOf(cookie), clientRequestId: key() } });
      expect(round.json.status).toBe("placed");

      expect((await call("undo", "POST", { params: { id: round.json.submissionId } })).status).toBe(401);
      expect((await call("undo", "POST", { cookie, params: { id: "nope" } })).status).toBe(404);
      const undone = await call("undo", "POST", { cookie, params: { id: round.json.submissionId } });
      expect(undone.status).toBe(200);
      expect(undone.json).toMatchObject({ ok: true, undone: "cancelled", returnedRows: 1 });
      expect((await call("undo", "POST", { cookie, params: { id: round.json.submissionId } })).status).toBe(409); // already taken back

      const line = (await db.query(`SELECT id FROM public.order_items WHERE status = 'pending' LIMIT 1`)).rows[0];
      expect((await call("cancel", "POST", { params: { id: line.id } })).status).toBe(401);
      expect((await call("cancel", "POST", { cookie, params: { id: line.id } })).status).toBe(200);
    });
  });

  // Plan next-party 3.8 (PR 7): a tab records the visit it was in and sends it with every read of the table; when that
  // visit ended, the answer says so (and nothing else is read), whatever the cookie says now.
  describe("a tab whose visit ended", () => {
    const visit = (cookie: string | undefined, visitId?: string, tableId = T1) =>
      call("state", "GET", { cookie, tableId, headers: visitId ? { "X-Visit-Id": visitId } : {} });
    const close = (sessionId: string, reason: string) =>
      db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = $2, closed_at = now() WHERE id = $1`, [sessionId, reason]);

    it("the member view carries the visit; once it ended for a reason that ends a visit, the tab is told so", async () => {
      const { cookie } = await captainWithList();
      const seen = await visit(cookie);
      const visitId = seen.json.view.visitId as string;
      expect(seen.json.view).toMatchObject({ state: "member", visitId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect(seen.json).not.toHaveProperty("recordedVisit");
      // while the visit is live, sending it changes nothing
      expect((await visit(cookie, visitId)).json).toMatchObject({ view: { state: "member" } });

      for (const reason of ["paid", "unpaid_walkout", "owner_reset", "owner_closed", "table_replaced", "nobody_there"]) {
        await close(visitId, reason);
        const answer = await visit(cookie, visitId);
        expect(answer.json).toEqual({ ok: true, view: { state: "none" }, recordedVisit: { ended: true, businessId: BIZ_A, tableNumber: "T1" } });
        expect(answer.cacheControl).toBe("no-store");
      }
      // without the tab's visit, the same browser is a fresh entry, as before
      expect((await visit(cookie)).json).not.toHaveProperty("recordedVisit");
    });

    it("a close that does not end the visit is not an ending (the group may still be there)", async () => {
      const { cookie } = await captainWithList();
      const visitId = (await visit(cookie)).json.view.visitId as string;
      for (const reason of ["idle", "draft_ended", "empty_timeout", "declined"]) {
        await close(visitId, reason);
        expect((await visit(cookie, visitId)).json).not.toHaveProperty("recordedVisit");
      }
    });

    it("the same browser, two visits: the old tab leaves its visit, and the new visit is not read for it", async () => {
      const { cookie } = await captainWithList();
      const oldVisit = (await visit(cookie)).json.view.visitId as string;
      await close(oldVisit, "paid");
      // a fresh tab of the same browser starts a new visit (the cookie now belongs to it)
      const fresh = await call("draft", "POST", { cookie, body: { nickname: "Pema again" }, params: { token: tableToken } });
      expect(fresh.status).toBe(200);
      const cookieNow = fresh.cookie ?? cookie;
      const newVisit = (await visit(cookieNow)).json.view.visitId as string;
      expect(newVisit).not.toBe(oldVisit);
      // the old tab, sending its own visit, is told it ended, and learns nothing of the new one
      const oldTab = await visit(cookieNow, oldVisit);
      expect(oldTab.json).toEqual({ ok: true, view: { state: "none" }, recordedVisit: { ended: true, businessId: BIZ_A, tableNumber: "T1" } });
      expect(oldTab.text).not.toContain("Pema again");
      // the new tab carries on
      expect((await visit(cookieNow, newVisit)).json).toMatchObject({ view: { state: "member", visitId: newVisit } });
      expect((await db.query(`SELECT status FROM public.table_sessions WHERE id = $1`, [newVisit])).rows[0].status).toBe("draft");
    });

    it("only a visit of the same restaurant is answered, and junk is not looked up", async () => {
      const visits = await import("@/lib/sessions/visit");
      const { cookie } = await captainWithList();
      const visitId = (await visit(cookie)).json.view.visitId as string;
      await close(visitId, "paid");
      const BIZ_B = "22222222-0000-0000-0000-00000000000b";
      const USER_B = "11111111-0000-0000-0000-00000000000b";
      const TB = "33333333-1111-0000-0000-0000000000b1";
      await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'b@example.test', 'x')`, [USER_B]);
      await db.query(
        `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, 'Cafe b', '17000002', 'restaurant-owner', 'approved', false)`,
        [USER_B],
      );
      await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location) VALUES ($1, $2, 'cafe', 'Paro')`, [BIZ_B, USER_B]);
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'B1')`, [TB, BIZ_B]);
      expect(await visits.readRecordedVisit(visitId, TB)).toBeNull(); // another restaurant's table in the address
      expect(await visits.readRecordedVisit(visitId, T1)).toEqual({ ended: true, businessId: BIZ_A, tableNumber: "T1" });
      expect(await visits.readRecordedVisit("not-a-visit", T1)).toBeNull();
      expect(await visits.readRecordedVisit(visitId, "x")).toBeNull();
      expect(await visits.readRecordedVisit(undefined, T1)).toBeNull();
    });
  });

  // Plan next-party 3.7: a name is shown to the owner only if the page that took it said the restaurant sees it. The page
  // says which words it showed in a header (an older server ignores it); the body is unchanged, so a rollback is safe.
  describe("the name notice header", () => {
    const noticeOf = async (nickname: string) =>
      (await db.query(`SELECT name_notice FROM public.table_session_devices WHERE nickname = $1`, [nickname])).rows[0]?.name_notice ?? null;

    it("is kept with the name on a start and a join, and anything else counts as an older page", async () => {
      const started = await call("draft", "POST", { body: { nickname: "Pema" }, params: { token: tableToken }, headers: { "X-Name-Notice": "2" } });
      expect(started.status).toBe(200);
      expect(await noticeOf("Pema")).toBe(2);
      expect((await call("join", "POST", { body: { nickname: "Karma" }, params: { token: tableToken }, headers: { "X-Name-Notice": "2" } })).status).toBe(200);
      expect(await noticeOf("Karma")).toBe(2);
      expect((await call("join", "POST", { body: { nickname: "Dorji" }, params: { token: tableToken } })).status).toBe(200);
      expect(await noticeOf("Dorji")).toBeNull();
      expect((await call("join", "POST", { body: { nickname: "Sonam" }, params: { token: tableToken }, headers: { "X-Name-Notice": "two" } })).status).toBe(200);
      expect(await noticeOf("Sonam")).toBeNull();
    });

    it("never goes in the body: the body stays exactly what an older server accepts", async () => {
      const refused = await call("draft", "POST", { body: { nickname: "Pema", nameNotice: 2 }, params: { token: tableToken } });
      expect(refused.status).toBe(400);
    });
  });

  describe("joining", () => {
    it("a second phone asks, the captain allows, the guest sees the table, and the captain can remove them again", async () => {
      const { cookie: captain } = await captainWithList();
      const asked = await call("join", "POST", { body: { nickname: "Dorji" }, params: { token: tableToken } });
      expect(asked.status).toBe(200);
      expect(asked.json).not.toHaveProperty("token");
      const guest = asked.cookie!;

      // still waiting: no list and no other guests, only the name of the person whose order it asked to join
      const waiting = await call("state", "GET", { cookie: guest });
      expect(waiting.json.view).toMatchObject({ state: "visitor", waiting: true, captainName: "Pema" });
      expect(waiting.text).not.toContain("Pork Momo");
      expect((await call("basket", "POST", { cookie: guest, body: { menuItemId: TEA, sizeId: TEA_R, quantity: 1 } })).status).toBe(401);

      // the captain's own state lists the request; only the captain may answer it
      const requestId = (await call("state", "GET", { cookie: captain })).json.view.joinRequests[0].requestId;
      expect((await call("respond", "POST", { cookie: guest, params: { id: requestId }, body: { decision: "allow" } })).status).toBe(403);
      expect((await call("respond", "POST", { params: { id: requestId }, body: { decision: "allow" } })).status).toBe(401);
      expect((await call("respond", "POST", { cookie: captain, params: { id: "nope" }, body: { decision: "allow" } })).status).toBe(404);
      expect((await call("respond", "POST", { cookie: captain, params: { id: requestId }, body: { decision: "give_table" } })).status).toBe(400);
      const allowed = await call("respond", "POST", { cookie: captain, params: { id: requestId }, body: { decision: "allow" } });
      expect(allowed.json).toMatchObject({ ok: true, decision: "allow" });
      expect((await call("respond", "POST", { cookie: captain, params: { id: requestId }, body: { decision: "decline" } })).status).toBe(409); // first answer wins

      const joined = await call("state", "GET", { cookie: guest });
      expect(joined.json.view).toMatchObject({ state: "member", you: { guestNumber: 2, nickname: "Dorji", isCaptain: false } });
      expect(joined.json.view.members.map((m: { nickname: string }) => m.nickname)).toEqual(["Pema", "Dorji"]);

      expect((await call("remove", "POST", { cookie: guest, params: { guestNumber: "2" } })).status).toBe(403); // only the captain removes
      expect((await call("remove", "POST", { cookie: captain, params: { guestNumber: "1" } })).status).toBe(404); // the captain is not a member to remove
      expect((await call("remove", "POST", { cookie: captain, params: { guestNumber: "x" } })).status).toBe(404);
      expect((await call("remove", "POST", { params: { guestNumber: "2" } })).status).toBe(401);
      expect((await call("remove", "POST", { cookie: captain, params: { guestNumber: "2" } })).status).toBe(200);
      expect((await call("state", "GET", { cookie: guest })).json.view).toMatchObject({ state: "visitor", waiting: false, answer: "removed" });
    });
  });

  describe("resuming", () => {
    it("a party whose table went idle can ask to continue, with a name given then", async () => {
      const { cookie } = await openTable();
      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'idle', closed_at = now()`);
      const state = await call("state", "GET", { cookie });
      expect(state.json).toMatchObject({ view: { state: "none" }, resume: { state: "can_resume" } });
      const tableId = (state.json.resume as { tableId: string }).tableId;
      expect((await call("resume", "POST", { cookie, body: { nickname: "  ", tableId } })).status).toBe(400);
      expect((await call("resume", "POST", { body: { nickname: "Pema", tableId } })).status).toBe(409); // not eligible without the old cookie
      // a phone looking at another table's menu cannot ask to reopen this one
      const other = await call("resume", "POST", { cookie, body: { nickname: "Pema", tableId: "66666666-0000-0000-0000-00000000ffff" } });
      expect(other.status).toBe(409);
      expect(other.json).toMatchObject({ ok: false, reason: "wrong_table" });
      const asked = await call("resume", "POST", { cookie, body: { nickname: "Pema", tableId } });
      expect(asked.status).toBe(200);
      expect(asked.json).toMatchObject({ ok: true, replayed: false });
      expect((await call("state", "GET", { cookie })).json.resume).toMatchObject({ state: "waiting", requestId: asked.json.requestId });
    });
  });
});
