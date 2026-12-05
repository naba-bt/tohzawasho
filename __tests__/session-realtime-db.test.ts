import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// Part 7 of phase 5a against a REAL Postgres (migrations 013 to 022): the change signals (db/local/022),
// the listener that fans them out, and the member's view of the table's order. A signal carries no
// content, so what is tested is WHEN it fires, that it never fires for the noise (activity timestamps),
// and that the order view shows a member exactly their own party's lines. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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

suite("session change signals and the member's order view (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let listener: pg.Client;
  let closePool: () => Promise<void>;
  let sessions: typeof import("@/lib/sessions/service");
  let basket: typeof import("@/lib/sessions/basket");
  let first: typeof import("@/lib/sessions/first-order");
  let rounds: typeof import("@/lib/sessions/rounds");
  let resume: typeof import("@/lib/sessions/resume");
  let orders: typeof import("@/lib/orders/service");
  let changes: typeof import("@/lib/realtime/sessionChanges");
  let view: typeof import("@/lib/sessions/table-order");
  let stream: typeof import("@/lib/sessions/stream");
  let heard: Array<{ kind: string; business_id: string; table_id: string }> = [];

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
    listener = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await listener.connect();
    await listener.query("LISTEN session_changes");
    listener.on("notification", (m) => {
      if (m.payload) heard.push(JSON.parse(m.payload));
    });
    sessions = await import("@/lib/sessions/service");
    basket = await import("@/lib/sessions/basket");
    first = await import("@/lib/sessions/first-order");
    rounds = await import("@/lib/sessions/rounds");
    resume = await import("@/lib/sessions/resume");
    orders = await import("@/lib/orders/service");
    changes = await import("@/lib/realtime/sessionChanges");
    view = await import("@/lib/sessions/table-order");
    stream = await import("@/lib/sessions/stream");
    closePool = (await import("@/lib/db")).pool.end.bind((await import("@/lib/db")).pool);
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await listener?.end();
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
    await db.query(`INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $3, 'Regular', 100), ($2, $4, 'Cup', 40)`, [MOMO_R, TEA_R, MOMO, TEA]);
    await db.query(`UPDATE public.business_settings SET customer_ordering_enabled = true WHERE business_id = $1`, [BIZ_A]);
    heard = [];
  });

  const owner = { businessId: BIZ_A, userId: USER_A };
  let keySeq = 0;
  const key = () => `rt-key-${String(++keySeq).padStart(6, "0")}`;
  const settle = () => new Promise((r) => setTimeout(r, 150)); // notifications arrive after the statement returns
  const kinds = () => [...new Set(heard.map((h) => h.kind))].sort();
  const quiet = async () => {
    await settle();
    heard = [];
  };

  const add = async (token: string, menuItemId = MOMO, sizeId = MOMO_R, quantity = 1, note?: string) => {
    const r = await basket.addToBasket({ cookieToken: token, menuItemId, sizeId, quantity, note });
    if (!r.ok) throw new Error(r.reason);
    return r.rowId;
  };
  const rowsOf = async (token: string) => (await basket.readBasket(token))!.rows.map((r) => ({ id: r.id, version: r.version }));
  const age = () => db.query(`UPDATE public.order_submissions SET created_at = created_at - interval '1 minute'`);

  async function startTable() {
    const started = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Pema" });
    if (!started.ok) throw new Error(started.reason);
    await add(started.token, MOMO, MOMO_R, 2);
    return started;
  }
  async function openTable() {
    const captain = await startTable();
    const sent = await first.sendFirstOrder({ cookieToken: captain.token, rows: await rowsOf(captain.token), clientRequestId: key() });
    if (!sent.ok) throw new Error(sent.reason);
    const card = (await first.listFirstOrderCards(BIZ_A))[0];
    const accepted = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
    if (!accepted.ok) throw new Error(accepted.reason);
    await age();
    return { captain, orderId: accepted.orderId! };
  }
  async function guest(captainToken: string, nickname = "Dorji") {
    const joined = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname });
    if (!joined.ok) throw new Error(joined.reason);
    const decided = await sessions.decideJoinRequest({ requestId: joined.requestId, decision: "allow", by: { kind: "guest", cookieToken: captainToken } });
    if (!decided.ok) throw new Error(decided.reason);
    return joined;
  }
  const sendAll = async (token: string) => rounds.sendRound({ cookieToken: token, rows: await rowsOf(token), clientRequestId: key() });

  describe("the signals (migration 022)", () => {
    it("applies again without error", async () => {
      const file = readFileSync(path.join(process.cwd(), "db", "local", "022_session_notify.sql"), "utf8");
      await db.query(file);
      await db.query(file);
      const found = await db.query(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE '%_notify_change'`);
      expect(found.rows[0].n).toBeGreaterThanOrEqual(6); // the five new ones and orders_notify_change
    });

    it("carries only the kind, the restaurant and the table: no row id, no name, no content", async () => {
      await startTable();
      await settle();
      expect(heard.length).toBeGreaterThan(0);
      for (const h of heard) {
        expect(Object.keys(h).sort()).toEqual(["business_id", "kind", "table_id"]);
        expect(h).toMatchObject({ business_id: BIZ_A, table_id: T1 });
      }
      expect(JSON.stringify(heard)).not.toContain("Pema");
      expect(kinds()).toEqual(["basket_items", "table_session_devices", "table_sessions"]);
    });

    it("fires for the list, the request, the answer and the lines, and says which table", async () => {
      const captain = await startTable();
      await quiet();

      await add(captain.token, TEA, TEA_R, 1);
      await settle();
      expect(kinds()).toEqual(["basket_items"]);
      await quiet();

      const sent = await first.sendFirstOrder({ cookieToken: captain.token, rows: await rowsOf(captain.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      await settle();
      expect(kinds()).toEqual(expect.arrayContaining(["basket_items", "table_access_requests", "table_sessions"]));
      await quiet();

      const card = (await first.listFirstOrderCards(BIZ_A))[0];
      await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: card.total });
      await settle();
      expect(kinds()).toEqual(expect.arrayContaining(["order_items", "table_access_requests", "table_sessions"]));
      expect(new Set(heard.map((h) => h.table_id))).toEqual(new Set([T1]));
    });

    it("stays silent for activity timestamps, which move on every tap", async () => {
      const captain = await startTable();
      await quiet();
      await db.query(`UPDATE public.table_sessions SET last_activity_at = now()`);
      await db.query(`UPDATE public.table_session_devices SET last_seen_at = now()`);
      await settle();
      expect(heard).toEqual([]);
      // reading a member's view does not make a signal either (it would feed a refetch loop)
      await sessions.readMemberView(captain.token);
      await basket.readBasket(captain.token);
      await settle();
      expect(heard).toEqual([]);
    });

    it("tells the right table when a list row is deleted, and when the session closes", async () => {
      const captain = await startTable();
      const [row] = await rowsOf(captain.token);
      await quiet();
      await basket.removeBasketRow({ cookieToken: captain.token, rowId: row.id });
      await settle();
      expect(heard).toEqual([{ kind: "basket_items", business_id: BIZ_A, table_id: T1 }]);
      await quiet();
      await sessions.closeTableSession({ audit: ownerAudit(), businessId: BIZ_A, tableId: T1, reason: "owner_closed", userId: USER_A } as never);
      await settle();
      expect(kinds()).toContain("table_sessions");
      expect(heard.every((h) => h.table_id === T1)).toBe(true);
    });
  });

  describe("the listener", () => {
    it("delivers to the table it was asked about and the kinds it was asked about, and to no other restaurant", async () => {
      const mine: string[] = [];
      const staff: string[] = [];
      const other: string[] = [];
      const offT1 = changes.subscribeToSessionChanges({ businessId: BIZ_A, tableId: T1 }, (c) => mine.push(c.kind));
      const offStaff = changes.subscribeToSessionChanges({ businessId: BIZ_A, kinds: ["table_sessions", "table_access_requests"] }, (c) => staff.push(c.kind));
      const offT2 = changes.subscribeToSessionChanges({ businessId: BIZ_A, tableId: T2 }, (c) => other.push(c.kind));
      const offForeign = changes.subscribeToSessionChanges({ businessId: "22222222-0000-0000-0000-0000000000ff", tableId: T1 }, (c) => other.push(c.kind));
      await new Promise((r) => setTimeout(r, 400)); // the shared connection is up

      await startTable();
      await settle();
      await settle();
      expect(new Set(mine)).toEqual(new Set(["basket_items", "table_session_devices", "table_sessions"]));
      expect(new Set(staff)).toEqual(new Set(["table_sessions"])); // a list row or a device is not the owner's business
      expect(other).toEqual([]);

      offT1();
      offStaff();
      offT2();
      offForeign();
      mine.length = 0;
      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'owner_closed', closed_at = now()`);
      await settle();
      expect(mine).toEqual([]); // unsubscribed
    });

    it("merges a burst into one call", async () => {
      let calls = 0;
      const merged = changes.coalesce(() => calls++, 40);
      for (let i = 0; i < 10; i++) merged.call();
      await new Promise((r) => setTimeout(r, 120));
      expect(calls).toBe(1);
      merged.call();
      merged.cancel();
      await new Promise((r) => setTimeout(r, 120));
      expect(calls).toBe(1);
    });
  });

  describe("who may hold the stream", () => {
    it("an admitted member does; a stranger, a visitor, a removed member and a closed session do not", async () => {
      const captain = await startTable();
      const target = await stream.streamTarget(captain.token);
      expect(target).toMatchObject({ businessId: BIZ_A, tableId: T1, sessionId: captain.sessionId });
      expect(await stream.streamTarget(undefined)).toBeNull();
      expect(await stream.streamTarget("made-up-cookie")).toBeNull();

      const asked = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Dorji" });
      if (!asked.ok) throw new Error(asked.reason);
      expect(await stream.streamTarget(asked.token)).toBeNull(); // still only asking
      await sessions.decideJoinRequest({ requestId: asked.requestId, decision: "allow", by: { kind: "guest", cookieToken: captain.token } });
      expect(await stream.streamTarget(asked.token)).toMatchObject({ tableId: T1 });
      await sessions.removeMember({ sessionId: captain.sessionId, guestNumber: 2, by: { kind: "guest", cookieToken: captain.token } });
      expect(await stream.streamTarget(asked.token)).toBeNull();

      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'owner_closed', closed_at = now()`);
      expect(await stream.streamTarget(captain.token)).toBeNull();
    });
  });

  describe("the customer stream", () => {
    it("refuses a browser that is not a member, and tells a member only that something changed", async () => {
      const route = await import("@/app/api/table-session/stream/route");
      expect((await route.GET(new NextRequest("http://localhost/api/table-session/stream"))).status).toBe(401);
      expect((await route.GET(new NextRequest("http://localhost/api/table-session/stream", { headers: { cookie: "tzs_table=made-up" } }))).status).toBe(401);

      const captain = await startTable();
      const abort = new AbortController();
      const response = await route.GET(
        new NextRequest("http://localhost/api/table-session/stream", { headers: { cookie: `tzs_table=${captain.token}` }, signal: abort.signal }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const readUntil = async (needle: string) => {
        const deadline = Date.now() + 3000;
        while (!text.includes(needle) && Date.now() < deadline) {
          const chunk = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((r) => setTimeout(() => r({ done: true, value: undefined }), 500))]);
          if (chunk.value) text += decoder.decode(chunk.value);
        }
        return text.includes(needle);
      };
      expect(await readUntil("event: connected")).toBe(true);

      await add(captain.token, TEA, TEA_R, 1);
      expect(await readUntil("event: changed")).toBe(true);
      // the signal itself says nothing about the table
      expect(text).not.toContain("Pema");
      expect(text).not.toContain("Suja");
      expect(text).not.toContain(T1);

      // a change at another table does not wake this stream
      text = "";
      const other = await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Karma" });
      if (!other.ok) throw new Error(other.reason);
      await add(other.token, TEA, TEA_R, 1);
      expect(await readUntil("event: changed")).toBe(false);
      abort.abort();
      await reader.cancel().catch(() => undefined);
    }, 20_000);
  });

  describe("how many streams one browser may hold", () => {
    it("closes the oldest when a browser opens more than its share, and counts each one only while it is open", async () => {
      const captain = await startTable();
      const route = await import("@/app/api/table-session/stream/route");
      const open = async () => {
        const abort = new AbortController();
        const response = await route.GET(
          new NextRequest("http://localhost/api/table-session/stream", { headers: { cookie: `tzs_table=${captain.token}` }, signal: abort.signal }),
        );
        return { abort, reader: response.body!.getReader() };
      };
      const text = async (reader: ReadableStreamDefaultReader<Uint8Array>, ms = 400) => {
        let out = "";
        const decoder = new TextDecoder();
        const end = Date.now() + ms;
        while (Date.now() < end) {
          const chunk = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((r) => setTimeout(() => r({ done: true, value: undefined }), 100))]);
          if (chunk.value) out += decoder.decode(chunk.value);
          if (chunk.done && out.includes("ended")) break;
        }
        return out;
      };

      const deviceId = (await stream.streamTarget(captain.token))!.deviceId;
      const streams = [];
      for (let i = 0; i < stream.MAX_STREAMS_PER_DEVICE; i++) streams.push(await open());
      expect(stream.openStreamCount(deviceId)).toBe(stream.MAX_STREAMS_PER_DEVICE);

      const extra = await open(); // one more than its share
      expect(stream.openStreamCount(deviceId)).toBe(stream.MAX_STREAMS_PER_DEVICE);
      expect(await text(streams[0].reader)).toContain("event: ended"); // the oldest was let go
      expect(await text(extra.reader, 200)).not.toContain("event: ended");

      for (const s of [...streams.slice(1), extra]) {
        s.abort.abort();
        await s.reader.cancel().catch(() => undefined);
      }
      await new Promise((r) => setTimeout(r, 100));
      expect(stream.openStreamCount(deviceId)).toBe(0);
    }, 20_000);
  });

  describe("our order (what this party has sent)", () => {
    it("is nothing for a browser that is not an admitted member", async () => {
      const captain = await startTable();
      expect(await view.readTableOrder(undefined)).toBeNull();
      expect(await view.readTableOrder("made-up-cookie")).toBeNull();
      const asked = await sessions.requestJoin({ businessId: BIZ_A, tableId: T1, nickname: "Dorji" });
      if (!asked.ok) throw new Error(asked.reason);
      expect(await view.readTableOrder(asked.token)).toBeNull();
      expect(await view.readTableOrder(captain.token)).toEqual({ rounds: [], subtotal: null, total: null });
    });

    it("shows the first order waiting for the owner, with its lines and no bill yet", async () => {
      const captain = await startTable();
      const sent = await first.sendFirstOrder({ cookieToken: captain.token, rows: await rowsOf(captain.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const order = (await view.readTableOrder(captain.token))!;
      expect(order.total).toBeNull();
      expect(order.rounds).toHaveLength(1);
      expect(order.rounds[0]).toMatchObject({
        state: "waiting_owner", waitingFor: "first_order", mine: true, canWithdraw: false, undoSecondsLeft: null,
        sentBy: { guestNumber: 1, nickname: "Pema" },
      });
      expect(order.rounds[0].lines).toEqual([
        expect.objectContaining({ menuItemId: MOMO, itemName: "Pork Momo", sizeName: "Regular", quantity: 2, unitPrice: 100, subtotal: 200, status: "waiting", mine: true, canCancel: false }),
      ]);
    });

    it("shows placed lines with their status, the bill at the tab's own rates, the undo time and who may cancel what", async () => {
      const { captain, orderId } = await openTable();
      const dorji = await guest(captain.token);
      await add(dorji.token, TEA, TEA_R, 3, "no sugar");
      const sent = await sendAll(dorji.token);
      expect(sent).toMatchObject({ ok: true, status: "placed" });

      const theirs = (await view.readTableOrder(dorji.token))!;
      expect(theirs.rounds).toHaveLength(2);
      const [firstRound, secondRound] = theirs.rounds;
      expect(firstRound).toMatchObject({ state: "placed", mine: false, sentBy: { guestNumber: 1, nickname: "Pema" }, undoSecondsLeft: null });
      expect(firstRound.lines[0]).toMatchObject({ menuItemId: MOMO, itemName: "Pork Momo", status: "sent", mine: false, canCancel: false });
      expect(secondRound).toMatchObject({ mine: true, sentBy: { guestNumber: 2, nickname: "Dorji" } });
      expect(secondRound.undoSecondsLeft).toBeGreaterThan(0);
      expect(secondRound.undoSecondsLeft).toBeLessThanOrEqual(10);
      expect(secondRound.lines[0]).toMatchObject({ menuItemId: TEA, itemName: "Suja", quantity: 3, note: "no sugar", status: "sent", mine: true, canCancel: true });
      // subtotal 2 x 100 + 3 x 40 = 320; the restaurant's 5% and 10% were stored on the tab
      expect(theirs.subtotal).toBe(320);
      expect(theirs.total).toBeCloseTo(320 * 1.15, 6);

      // the captain may cancel a guest's line and undo a guest's round; the guest cannot cancel the captain's line
      const mineAsCaptain = (await view.readTableOrder(captain.token))!;
      expect(mineAsCaptain.rounds[1].lines[0]).toMatchObject({ mine: false, canCancel: true });
      expect(mineAsCaptain.rounds[1].undoSecondsLeft).toBeGreaterThan(0);

      // once the kitchen starts a line, nothing is offered on that round and the line shows its status
      await db.query(`UPDATE public.order_submissions SET decided_at = decided_at - interval '1 minute' WHERE id = $1`, [(sent as { submissionId: string }).submissionId]);
      const started = await orders.setLineStatus({ businessId: BIZ_A, orderId, role: "kitchen", menuItemId: TEA, sizeId: TEA_R, status: "preparing" });
      expect(started).toMatchObject({ ok: true });
      const after = (await view.readTableOrder(dorji.token))!;
      expect(after.rounds[1].undoSecondsLeft).toBeNull();
      expect(after.rounds[1].lines[0]).toMatchObject({ status: "preparing", canCancel: false });
    });

    it("hides a taken-back round and a cancelled line, and drops the bill with them", async () => {
      const { captain } = await openTable();
      await add(captain.token, TEA, TEA_R, 1);
      const sent = (await sendAll(captain.token)) as { submissionId: string };
      expect((await view.readTableOrder(captain.token))!.rounds).toHaveLength(2);
      expect(await rounds.undoRound({ cookieToken: captain.token, submissionId: sent.submissionId })).toMatchObject({ ok: true });
      const order = (await view.readTableOrder(captain.token))!;
      expect(order.rounds).toHaveLength(1);
      expect(order.subtotal).toBe(200);

      const line = order.rounds[0].lines[0];
      expect(await rounds.cancelMyLine({ cookieToken: captain.token, lineId: line.id })).toMatchObject({ ok: true });
      const empty = (await view.readTableOrder(captain.token))!;
      expect(empty.rounds[0].lines).toEqual([]);
      expect(empty.subtotal).toBe(0);
    });

    it("shows a large order held for the owner as waiting, with Withdraw for its sender or the captain, and not on the bill", async () => {
      const { captain } = await openTable();
      await db.query(`UPDATE public.business_settings SET large_order_value = 50 WHERE business_id = $1`, [BIZ_A]);
      const dorji = await guest(captain.token);
      await add(dorji.token, MOMO, MOMO_R, 2);
      const sent = await sendAll(dorji.token);
      expect(sent).toMatchObject({ ok: true, status: "waiting" });

      const theirs = (await view.readTableOrder(dorji.token))!;
      expect(theirs.rounds[1]).toMatchObject({ state: "waiting_owner", waitingFor: "large_order", canWithdraw: true, mine: true });
      expect(theirs.rounds[1].lines[0]).toMatchObject({ status: "waiting", itemName: "Pork Momo", quantity: 2 });
      expect(theirs.subtotal).toBe(200); // only the first order is billed
      const asCaptain = (await view.readTableOrder(captain.token))!;
      expect(asCaptain.rounds[1].canWithdraw).toBe(true);
    });

    it("keeps names to this session: after a close nothing is returned, and the view never mixes in another table", async () => {
      const { captain } = await openTable();
      const other = await sessions.startDraft({ businessId: BIZ_A, tableId: T2, nickname: "Karma" });
      if (!other.ok) throw new Error(other.reason);
      await add(other.token, TEA, TEA_R, 4);
      const sent = await first.sendFirstOrder({ cookieToken: other.token, rows: await rowsOf(other.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);

      const order = (await view.readTableOrder(captain.token))!;
      expect(JSON.stringify(order)).not.toContain("Karma");
      expect(JSON.stringify(order)).not.toContain("Suja");

      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'paid', closed_at = now() WHERE table_id = $1`, [T1]);
      expect(await view.readTableOrder(captain.token)).toBeNull();
    });

    it("a resumed party still sees what it sent before the table went idle; a party the owner continues an unpaid tab for does not", async () => {
      const { captain } = await openTable();
      await db.query(
        `UPDATE public.table_sessions SET status = 'closed', close_reason = 'idle', closed_at = now(), last_activity_at = now() - interval '3 hours'`,
      );
      const asked = await resume.requestResume({ cookieToken: captain.token, nickname: "Pema" });
      if (!asked.ok) throw new Error(asked.reason);
      const card = (await resume.listResumeCards(BIZ_A))[0];
      const accepted = await resume.decideResume({ audit: ownerAudit(), requestId: asked.requestId, ...owner, decision: "accept", expectedTotal: card.tab_total });
      expect(accepted).toMatchObject({ ok: true });

      const resumed = (await view.readTableOrder(captain.token))!;
      expect(resumed.rounds).toHaveLength(1);
      expect(resumed.rounds[0].lines[0]).toMatchObject({ itemName: "Pork Momo", quantity: 2 });
      expect(resumed.rounds[0]).toMatchObject({ mine: true });
      expect(resumed.total).toBeCloseTo(200 * 1.15, 6);

      // another party at the same table over the same unpaid tab: the tab's lines are not theirs to read
      await db.query(`UPDATE public.table_sessions SET status = 'closed', close_reason = 'owner_closed', closed_at = now() WHERE status <> 'closed'`);
      const next = await sessions.startDraft({ businessId: BIZ_A, tableId: T1, nickname: "Sonam" });
      if (!next.ok) throw new Error(next.reason);
      await add(next.token, TEA, TEA_R, 1);
      const sent = await first.sendFirstOrder({ cookieToken: next.token, rows: await rowsOf(next.token), clientRequestId: key() });
      if (!sent.ok) throw new Error(sent.reason);
      const newCard = (await first.listFirstOrderCards(BIZ_A))[0];
      const decided = await first.decideFirstOrder({ audit: ownerAudit(), requestId: sent.requestId, ...owner, decision: "accept", expectedTotal: newCard.total_if_continued ?? newCard.total, unpaidTab: "continue" });
      expect(decided).toMatchObject({ ok: true });
      const theirs = (await view.readTableOrder(next.token))!;
      expect(theirs.rounds).toHaveLength(1);
      expect(theirs.rounds[0].lines.map((l) => l.itemName)).toEqual(["Suja"]);
    });
  });
});
