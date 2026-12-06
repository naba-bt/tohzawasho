import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// What a station press moves, and the batch bookkeeping behind the bulk groups, against a REAL Postgres
// (migration 026): Start and Ready for named lines (one dish of a table, or a bulk group across tables), a
// batch closing early, becoming history, and the retention of old rows. The decisions live in SQL, so a fake
// would prove nothing. Same harness as batches-db.test.ts. Runs only with TEST_DATABASE_ADMIN_URL
// (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-1111-0000-0000-000000000001";
const T2 = "33333333-1111-0000-0000-000000000002";
const CAT_FOOD = "66666666-0000-0000-0000-000000000001";
const CAT_DRINKS = "66666666-0000-0000-0000-000000000002";
const MOMO = "44444444-1111-0000-0000-000000000001";
const MOMO_R = "55555555-1111-0000-0000-000000000001";
const BEER = "44444444-1111-0000-0000-000000000002";
const BEER_R = "55555555-1111-0000-0000-000000000002";

suite("station line moves and batch bookkeeping (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: typeof import("@/lib/orders/service");
  let lineMoves: typeof import("@/lib/orders/line-moves");
  let outbox: typeof import("@/lib/jobs/outbox");
  let events: typeof import("@/lib/realtime/stationEvents");
  let tick: typeof import("@/lib/jobs/tick");
  let closePool: () => Promise<void>;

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
    // These suites are about the batch announcements, which share the outbox with the "new order" announcements
    // of migration 029 (tested in push-db.test.ts). Those are switched off here so the counts below stay about batches.
    await db.query(`ALTER TABLE public.order_items DISABLE TRIGGER order_items_announce_new_lines_insert, DISABLE TRIGGER order_items_announce_new_lines_update`);
    service = await import("@/lib/orders/service");
    lineMoves = await import("@/lib/orders/line-moves");
    outbox = await import("@/lib/jobs/outbox");
    events = await import("@/lib/realtime/stationEvents");
    tick = await import("@/lib/jobs/tick");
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
      `TRUNCATE public.notification_outbox, public.order_items, public.order_submissions, public.payments, public.orders,
                public.restaurant_tables, public.menu_items, public.menu_categories,
                public.business_information, public.user_profiles, public.users CASCADE`,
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
    await db.query(
      `INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $3, 'Food', 'kitchen'), ($2, $3, 'Drinks', 'bar')`,
      [CAT_FOOD, CAT_DRINKS, BIZ_A],
    );
    await db.query(
      `INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $3, 'Pork Momo', NULL), ($2, $4, 'Red Panda', NULL)`,
      [MOMO, BEER, CAT_FOOD, CAT_DRINKS],
    );
    // Batching ships switched off (the column default is 0); these tests need a window on.
    await db.query(`UPDATE public.business_settings SET batch_window_minutes = 5 WHERE business_id = $1`, [BIZ_A]);
  });

  const line = (menu_item_id: string, size_id: string, item_name: string, quantity = 1, note: string | null = null) => ({
    menu_item_id, size_id, item_name, size_name: "Regular", unit_price: 100, quantity, note,
  });
  async function place(lines: ReturnType<typeof line>[], table = T1) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A, userId: USER_A, tableId: table, lines, specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
    });
    if (!result.ok) throw new Error(`place failed: ${result.error}`);
    return result.order;
  }
  const momo = (q = 1, note: string | null = null) => line(MOMO, MOMO_R, "Pork Momo", q, note);
  const beer = (q = 1) => line(BEER, BEER_R, "Red Panda", q);
  const separateBar = () => db.query(`UPDATE public.business_settings SET separate_bar = true WHERE business_id = $1`, [BIZ_A]);
  const owner = { businessId: BIZ_A, role: "restaurant-owner" as const };
  // Closes the station's open batch early (the announcement and the next batch are the database's).
  const sendNow = async (input: { station: "kitchen" | "bar" }) => {
    const { rows } = await db.query<{ id: string | null }>(`SELECT public.close_batch_now($1, $2) AS id`, [BIZ_A, input.station]);
    return { ok: true as const, batchId: rows[0].id };
  };
  const lineIdsOf = async (orderId: string, itemName?: string) =>
    (await db.query<{ id: string }>(
      `SELECT id FROM public.order_items WHERE order_id = $1 AND ($2::text IS NULL OR item_name = $2) ORDER BY seq`,
      [orderId, itemName ?? null],
    )).rows.map((r) => r.id);
  const statuses = async () => (await db.query(`SELECT status FROM public.order_items ORDER BY seq`)).rows.map((r) => r.status as string);
  const batchStatus = async () => (await db.query(`SELECT status FROM public.batches ORDER BY opened_at, id`)).rows.map((r) => r.status as string);

  describe("closing a batch early", () => {
    it("closes the open batch and queues one announcement, and a second press is harmless", async () => {
      await place([momo(1)]);
      const first = await sendNow({ station: "kitchen" });
      expect(first.batchId).toBeTruthy();
      expect(await batchStatus()).toEqual(["sent"]);
      const queued = (await db.query(`SELECT kind, station, status, dedupe_key FROM public.notification_outbox`)).rows;
      expect(queued).toEqual([{ kind: "batch_ready", station: "kitchen", status: "pending", dedupe_key: `batch_ready:${first.batchId}` }]);

      expect(await sendNow({ station: "kitchen" })).toEqual({ ok: true, batchId: null });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.notification_outbox`)).rows[0].n).toBe(1);
    });

    it("lets the next line open the next batch", async () => {
      await place([momo(1)], T1);
      await sendNow({ station: "kitchen" });
      await place([momo(1)], T2);
      expect(await batchStatus()).toEqual(["sent", "open"]);
    });

    it("closes only the station asked for", async () => {
      await separateBar();
      await place([momo(1), beer(1)]);
      await sendNow({ station: "bar" });
      const rows = (await db.query(`SELECT station, status FROM public.batches ORDER BY station`)).rows;
      expect(rows).toEqual([{ station: "bar", status: "sent" }, { station: "kitchen", status: "open" }]);
    });
  });

  describe("Start and Ready for named lines", () => {
    it("moves only the lines it names, and the table's other dishes stay where they are", async () => {
      const order = await place([momo(1), beer(1)], T1);
      const started = await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves: [{ orderId: order.id, lineIds: await lineIdsOf(order.id, "Pork Momo") }] });
      expect(started.ok && started.moves).toHaveLength(1);
      expect(await statuses()).toEqual(["preparing", "pending"]);
    });

    it("lets a restaurant admin work either station, the way the owner does, and a kitchen login only its own", async () => {
      const order = await place([momo(1), beer(1)], T1);
      const admin = { businessId: BIZ_A, role: "restaurant-admin" as const };
      const kitchenLine = { orderId: order.id, lineIds: await lineIdsOf(order.id, "Pork Momo") };
      const started = await lineMoves.advanceLines({ ...admin, station: "kitchen", to: "preparing", moves: [kitchenLine] });
      expect(started.ok && started.moves).toHaveLength(1);
      expect(await statuses()).toEqual(["preparing", "pending"]);
      const undone = await lineMoves.undoLineMoves({ audit: ownerAudit(), ...admin, station: "kitchen", undoOf: "preparing", moves: started.ok ? started.moves : [] });
      expect(undone.ok).toBe(true);
      expect(await statuses()).toEqual(["pending", "pending"]);

      const kitchen = { businessId: BIZ_A, role: "kitchen" as const };
      expect(await lineMoves.advanceLines({ ...kitchen, station: "bar", to: "preparing", moves: [kitchenLine] })).toMatchObject({ ok: false });
    });

    it("a table that has just sent (inside its customer's undo time) starts with the others, so one press is one group", async () => {
      const T3 = "33333333-1111-0000-0000-000000000003";
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'T3')`, [T3, BIZ_A]);
      const a = await place([momo(2)], T1);
      const b = await place([momo(2)], T2);
      const c = await place([momo(1)], T3);
      // T3's order is a customer's, decided just now
      await db.query(`UPDATE public.order_submissions SET source='customer', actor_user_id=NULL, actor_device_id=gen_random_uuid(), decided_at=now() WHERE order_id=$1`, [c.id]);
      const moves = await Promise.all([a, b, c].map(async (o) => ({ orderId: o.id, lineIds: await lineIdsOf(o.id, "Pork Momo") })));
      const started = await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves });
      expect(started).toMatchObject({ ok: true, skipped: 0 });
      const groups = (await db.query(`SELECT DISTINCT preparation_group_id FROM public.order_items WHERE status = 'preparing'`)).rows;
      expect(groups).toHaveLength(1);
      expect(await statuses()).toEqual(["preparing", "preparing", "preparing"]);
    });

    it("starts one dish across tables together, and then marks it ready together", async () => {
      const t1 = await place([momo(2), beer(1)], T1);
      const t2 = await place([momo(3)], T2);
      const moves = [
        { orderId: t1.id, lineIds: await lineIdsOf(t1.id, "Pork Momo") },
        { orderId: t2.id, lineIds: await lineIdsOf(t2.id, "Pork Momo") },
      ];
      const started = await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves });
      expect(started.ok && started.moves).toHaveLength(2);
      expect(await statuses()).toEqual(["preparing", "pending", "preparing"]); // T1's Red Panda is not part of it
      const ready = await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "ready", moves });
      expect(ready.ok && ready.moves).toHaveLength(2);
      expect(await statuses()).toEqual(["ready", "pending", "ready"]);
    });

    it("leaves a table that moved on meanwhile alone, says how many it skipped, and still moves the rest", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      const moves = [
        { orderId: t1.id, lineIds: await lineIdsOf(t1.id) },
        { orderId: t2.id, lineIds: await lineIdsOf(t2.id) },
      ];
      await service.advanceStationTicket({ ...owner, orderId: t1.id, station: "kitchen", to: "preparing" });
      const started = await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves });
      expect(started.ok && started.moves).toHaveLength(1); // only T2 was still waiting
      expect(started.ok && started.skipped).toBe(1);
      expect(await statuses()).toEqual(["preparing", "preparing"]);
    });

    it("says 'Already done' when there is nothing left to move, instead of pretending", async () => {
      const order = await place([momo(1)]);
      const moves = [{ orderId: order.id, lineIds: await lineIdsOf(order.id) }];
      await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves });
      expect(await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves })).toMatchObject({ ok: false, error: "Already done" });
      expect(await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves: [] })).toMatchObject({ ok: false });
    });

    it("ignores a line id that belongs to another order, so a press can only move what it names for that order", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      const result = await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves: [{ orderId: t1.id, lineIds: await lineIdsOf(t2.id) }] });
      expect(result).toMatchObject({ ok: false });
      expect(await statuses()).toEqual(["pending", "pending"]);
    });

    it("refuses another station's lines and another restaurant's lines", async () => {
      await separateBar();
      const order = await place([momo(1), beer(1)]);
      const kitchenLines = [{ orderId: order.id, lineIds: await lineIdsOf(order.id, "Pork Momo") }];
      expect(await lineMoves.advanceLines({ businessId: BIZ_A, role: "bar", station: "kitchen", to: "preparing", moves: kitchenLines })).toMatchObject({ ok: false });
      expect(await lineMoves.advanceLines({ businessId: BIZ_A, role: "bar", station: "bar", to: "preparing", moves: kitchenLines })).toMatchObject({ ok: false }); // not a bar line
      expect(await lineMoves.advanceLines({ businessId: BIZ_B, role: "restaurant-owner", station: "kitchen", to: "preparing", moves: kitchenLines })).toMatchObject({ ok: false, code: "not_found" });
      expect(await statuses()).toEqual(["pending", "pending"]);
    });

    it("undoes exactly what the press moved, and leaves newer work alone", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      const started = await lineMoves.advanceLines({
        ...owner,
        station: "kitchen",
        to: "preparing",
        moves: [
          { orderId: t1.id, lineIds: await lineIdsOf(t1.id) },
          { orderId: t2.id, lineIds: await lineIdsOf(t2.id) },
        ],
      });
      if (!started.ok) throw new Error("start failed");
      // T2 is then marked ready before the undo is pressed
      await service.advanceStationTicket({ ...owner, orderId: t2.id, station: "kitchen", to: "ready" });
      const undone = await lineMoves.undoLineMoves({ audit: ownerAudit(), ...owner, station: "kitchen", undoOf: "preparing", moves: started.moves });
      expect(undone.ok).toBe(true);
      const byOrder = (await db.query(`SELECT order_id, status FROM public.order_items`)).rows as { order_id: string; status: string }[];
      expect(byOrder.find((r) => r.order_id === t1.id)?.status).toBe("pending");
      expect(byOrder.find((r) => r.order_id === t2.id)?.status).toBe("ready");
    });

    it("does not start a line a paid order still has (the order is no longer pending)", async () => {
      const order = await place([momo(1)]);
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [order.id]);
      const started = await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves: [{ orderId: order.id, lineIds: await lineIdsOf(order.id) }] });
      expect(started.ok).toBe(false);
      expect(await statuses()).toEqual(["pending"]);
    });
  });

  // #104 (F10): every Start press stamps one preparation-group id (migration 032) on exactly the lines it moved, so
  // the Preparing column groups by press and not by how close together the start times are.
  describe("the preparation-group id a Start press stamps", () => {
    const groups = async () =>
      (await db.query<{ table: string; item: string; status: string; gid: string | null }>(
        `SELECT t.table_number AS "table", i.item_name AS item, i.status, i.preparation_group_id AS gid
           FROM public.order_items i JOIN public.orders o ON o.id = i.order_id JOIN public.restaurant_tables t ON t.id = o.table_id
          ORDER BY t.table_number, i.seq`,
      )).rows;
    const gidOf = async (table: string, item = "Pork Momo") => (await groups()).find((r) => r.table === table && r.item === item)?.gid ?? null;
    const startMoves = (moves: Array<{ orderId: string; lineIds: string[] }>) => lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves });
    const onlyOk = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
      if (!r.ok) throw new Error(JSON.stringify(r));
      return r as Extract<T, { ok: true }>;
    };
    const dish = async (order: { id: string }, item = "Pork Momo") => ({ orderId: order.id, lineIds: await lineIdsOf(order.id, item) });

    it("puts one id on every line a press moved, across tables, and none on the dishes it did not name", async () => {
      const t1 = await place([momo(2), beer(1)], T1);
      const t2 = await place([momo(3)], T2);
      onlyOk(await startMoves([await dish(t1), await dish(t2)]));
      const rows = await groups();
      const one = rows.find((r) => r.table === "T1" && r.item === "Pork Momo")!.gid;
      expect(one).toMatch(/^[0-9a-f-]{36}$/);
      expect(rows.find((r) => r.table === "T2")!.gid).toBe(one);
      expect(rows.find((r) => r.item === "Red Panda")).toMatchObject({ status: "pending", gid: null });
    });

    it("gives two presses of the same dish different ids, even when they come straight after each other", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      onlyOk(await startMoves([await dish(t1)]));
      onlyOk(await startMoves([await dish(t2)]));
      const [a, b] = [await gidOf("T1"), await gidOf("T2")];
      expect(a).toBeTruthy();
      expect(b).toBeTruthy();
      expect(a).not.toBe(b);
    });

    it("leaves a dish that arrives after the press out of it, and gives it its own id when it is started", async () => {
      const t1 = await place([momo(1)], T1);
      onlyOk(await startMoves([await dish(t1)]));
      const t2 = await place([momo(1)], T2);
      expect(await groups()).toEqual([
        { table: "T1", item: "Pork Momo", status: "preparing", gid: expect.any(String) },
        { table: "T2", item: "Pork Momo", status: "pending", gid: null },
      ]);
      onlyOk(await startMoves([await dish(t2)]));
      expect(await gidOf("T2")).not.toBe(await gidOf("T1"));
    });

    it("on a partly failed press, stamps only the lines that moved and says how many tables it skipped", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      // someone else started T1 a moment ago, in a press of its own
      onlyOk(await startMoves([await dish(t1)]));
      const earlier = await gidOf("T1");
      const result = onlyOk(await startMoves([await dish(t1), await dish(t2)]));
      expect(result).toMatchObject({ skipped: 1 });
      expect(result.moves).toEqual([{ orderId: t2.id, lineIds: await lineIdsOf(t2.id), at: expect.any(String) }]); // T1 was not moved again
      expect(await gidOf("T1")).toBe(earlier); // and keeps the press that did start it
      expect(await gidOf("T2")).toBeTruthy();
      expect(await gidOf("T2")).not.toBe(earlier);
    });

    it("a Ready for one group leaves the other group Preparing, and keeps the ids", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      const first = onlyOk(await startMoves([await dish(t1)]));
      onlyOk(await startMoves([await dish(t2)]));
      const [a, b] = [await gidOf("T1"), await gidOf("T2")];
      onlyOk(await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "ready", moves: first.moves }));
      expect(await groups()).toEqual([
        { table: "T1", item: "Pork Momo", status: "ready", gid: a },
        { table: "T2", item: "Pork Momo", status: "preparing", gid: b },
      ]);
    });

    it("the station queue carries each line's id, and null for a line started before there were ids", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      onlyOk(await startMoves([await dish(t1), await dish(t2)]));
      await db.query(`UPDATE public.order_items SET preparation_group_id = NULL WHERE order_id = $1`, [t2.id]);
      const queue = await service.readStationQueue(BIZ_A, "kitchen");
      const idOf = (orderId: string) => queue.find((t) => t.order_id === orderId)!.lines[0].preparation_group_id;
      expect(idOf(t1.id)).toBe(await gidOf("T1"));
      expect(idOf(t2.id)).toBeNull();
    });

    it("an Undo takes the id away, and starting the line again gives it a new one", async () => {
      const t1 = await place([momo(1)], T1);
      const started = onlyOk(await startMoves([await dish(t1)]));
      const first = await gidOf("T1");
      onlyOk(await lineMoves.undoLineMoves({ audit: ownerAudit(), ...owner, station: "kitchen", undoOf: "preparing", moves: started.moves }));
      expect(await groups()).toEqual([{ table: "T1", item: "Pork Momo", status: "pending", gid: null }]);
      onlyOk(await startMoves([await dish(t1)]));
      expect(await gidOf("T1")).toBeTruthy();
      expect(await gidOf("T1")).not.toBe(first);
    });

    it("the owner moving one dish by hand, and a whole-ticket Start, are presses of their own too", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(2)], T2);
      const [line1] = await lineIdsOf(t1.id);
      const set = await service.setLineStatus({ businessId: BIZ_A, orderId: t1.id, role: "restaurant-owner", lineId: line1, menuItemId: MOMO, sizeId: MOMO_R, status: "preparing" });
      expect(set.ok).toBe(true);
      onlyOk(await service.advanceStationTicket({ ...owner, orderId: t2.id, station: "kitchen", to: "preparing" }));
      const [a, b] = [await gidOf("T1"), await gidOf("T2")];
      expect(a).toBeTruthy();
      expect(b).toBeTruthy();
      expect(a).not.toBe(b);
    });

    it("survives the order being brought up to date from the previous app version's copy", async () => {
      const order = await place([momo(1), momo(2, "no onions")], T1);
      onlyOk(await startMoves([{ orderId: order.id, lineIds: (await lineIdsOf(order.id)).slice(0, 1) }]));
      const before = await gidOf("T1");
      await db.query(`UPDATE public.orders SET items = jsonb_set(items, '{1,quantity}', '5') WHERE id = $1`, [order.id]);
      await service.resyncStaleOrders(BIZ_A);
      expect((await db.query(`SELECT quantity FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [order.id])).rows.map((r) => r.quantity)).toEqual([1, 5]);
      expect(await gidOf("T1")).toBe(before);
    });
  });

  // #117 (F11): the Undo limit is the server's, not only the screen's. A request that arrives late, or one that
  // belongs to an older press than the dish's current state, is refused and says why.
  describe("the Undo of a press, enforced by the server (F11)", () => {
    const start = async (moves: Array<{ orderId: string; lineIds: string[] }>) => {
      const r = await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "preparing", moves });
      if (!r.ok) throw new Error(JSON.stringify(r));
      return r;
    };
    const ready = async (moves: Array<{ orderId: string; lineIds: string[] }>) => {
      const r = await lineMoves.advanceLines({ ...owner, station: "kitchen", to: "ready", moves });
      if (!r.ok) throw new Error(JSON.stringify(r));
      return r;
    };
    const undo = (undoOf: "preparing" | "ready" | "served", moves: Array<{ orderId: string; lineIds: string[]; at?: string }>) =>
      lineMoves.undoLineMoves({ audit: ownerAudit(), ...owner, station: "kitchen", undoOf, moves });
    const dish = async (order: { id: string }) => ({ orderId: order.id, lineIds: await lineIdsOf(order.id, "Pork Momo") });
    // a press made this long ago, as the database sees it (the stamp the Undo must then name is the aged one)
    const makeOld = async (orderId: string, column: "preparing_started_at" | "ready_at" | "served_at", seconds: number) => {
      await db.query(`UPDATE public.order_items SET ${column} = ${column} - make_interval(secs => $2) WHERE order_id = $1`, [orderId, seconds]);
      return (await db.query(`SELECT ${column}::text AS at FROM public.order_items WHERE order_id = $1 LIMIT 1`, [orderId])).rows[0].at as string;
    };

    it("hands back the stamp of the press with each order's moved lines", async () => {
      const order = await place([momo(1)], T1);
      const started = await start([await dish(order)]);
      expect(started.moves[0].at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+[+-]\d{2}/);
      expect(started.moves[0].at).toBe((await db.query(`SELECT preparing_started_at::text AS at FROM public.order_items WHERE order_id = $1`, [order.id])).rows[0].at);
    });

    it("undoes inside the window, with the stamp and without it (a page from before this change)", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      const a = await start([await dish(t1)]);
      expect(await undo("preparing", a.moves)).toEqual({ ok: true, skipped: 0 });
      const b = await start([await dish(t2)]);
      expect(await undo("preparing", b.moves.map(({ orderId, lineIds }) => ({ orderId, lineIds })))).toEqual({ ok: true, skipped: 0 });
      expect(await statuses()).toEqual(["pending", "pending"]);
    });

    // The audit's reproduction ("station undo works five minutes after start"), turned round.
    it("refuses an Undo that arrives after the window, changes nothing, and says it is too late", async () => {
      const order = await place([momo(2)], T1);
      const started = await start([await dish(order)]);
      const at = await makeOld(order.id, "preparing_started_at", 300); // five minutes ago
      const late = await undo("preparing", [{ ...started.moves[0], at }]);
      expect(late).toMatchObject({ ok: false, error: "It is too late to undo that." });
      expect(await undo("preparing", [{ orderId: started.moves[0].orderId, lineIds: started.moves[0].lineIds }])).toMatchObject({ ok: false, error: "It is too late to undo that." }); // with no stamp too
      expect(await statuses()).toEqual(["preparing"]);
      expect((await db.query(`SELECT preparation_group_id FROM public.order_items`)).rows[0].preparation_group_id).not.toBeNull(); // still in its press's group
    });

    it("allows a little time for the request to travel, and no more", async () => {
      const order = await place([momo(1)], T1);
      const started = await start([await dish(order)]);
      const at = await makeOld(order.id, "preparing_started_at", 12); // 10 s on the screen, 5 s of grace
      expect(await undo("preparing", [{ ...started.moves[0], at }])).toMatchObject({ ok: true });
      const again = await start([await dish(order)]);
      const atLate = await makeOld(order.id, "preparing_started_at", 16);
      expect(await undo("preparing", [{ ...again.moves[0], at: atLate }])).toMatchObject({ ok: false, error: "It is too late to undo that." });
    });

    it("a late Undo of an earlier Start cannot undo a later Start of the same dish", async () => {
      const order = await place([momo(1)], T1);
      const first = await start([await dish(order)]);
      expect(await undo("preparing", first.moves)).toMatchObject({ ok: true }); // the cook undid it, then started again
      const second = await start([await dish(order)]);
      const groupOfSecond = (await db.query(`SELECT preparation_group_id FROM public.order_items`)).rows[0].preparation_group_id;
      expect(second.moves[0].at).not.toBe(first.moves[0].at);
      // the first press's Undo is sent again (a double tap, a retry, a request that was slow)
      expect(await undo("preparing", first.moves)).toMatchObject({ ok: false, error: "Those dishes have already moved on, so there is nothing to undo." });
      expect(await statuses()).toEqual(["preparing"]);
      expect((await db.query(`SELECT preparation_group_id FROM public.order_items`)).rows[0].preparation_group_id).toBe(groupOfSecond);
      // the second press's own Undo still works
      expect(await undo("preparing", second.moves)).toMatchObject({ ok: true });
      expect(await statuses()).toEqual(["pending"]);
    });

    it("the same for Ready: the Undo of an earlier Ready cannot undo a later one", async () => {
      const order = await place([momo(1)], T1);
      await start([await dish(order)]);
      const first = await ready([await dish(order)]);
      expect(await undo("ready", first.moves)).toMatchObject({ ok: true });
      const second = await ready([await dish(order)]);
      expect(await undo("ready", first.moves)).toMatchObject({ ok: false, error: "Those dishes have already moved on, so there is nothing to undo." });
      expect(await statuses()).toEqual(["ready"]);
      expect(await undo("ready", second.moves)).toMatchObject({ ok: true });
      expect(await statuses()).toEqual(["preparing"]);
    });

    it("refuses an Undo when the dish moved on (served, cancelled) since the press", async () => {
      const order = await place([momo(1)], T1);
      await start([await dish(order)]);
      const readied = await ready([await dish(order)]);
      await service.serveReadyLines({ businessId: BIZ_A, orderId: order.id, role: "restaurant-owner" });
      expect(await undo("ready", readied.moves)).toMatchObject({ ok: false, error: "Those dishes have already moved on, so there is nothing to undo." });
      expect(await statuses()).toEqual(["served"]);
    });

    it("several orders in one press: the ones that can be undone are, and it says how many could not", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      const started = await start([await dish(t1), await dish(t2)]);
      await ready([await dish(t2)]); // T2's dish moved on after the press
      expect(await undo("preparing", started.moves)).toEqual({ ok: true, skipped: 1 });
      expect(await statuses()).toEqual(["pending", "ready"]);
      // nothing left to undo at all: said, not pretended
      expect(await undo("preparing", started.moves)).toMatchObject({ ok: false });
    });

    it("still refuses another station's dishes and another restaurant's order", async () => {
      await separateBar();
      const order = await place([momo(1), beer(1)], T1);
      const started = await start([{ orderId: order.id, lineIds: await lineIdsOf(order.id, "Pork Momo") }]);
      expect(await lineMoves.undoLineMoves({ audit: ownerAudit(), businessId: BIZ_A, role: "bar", station: "kitchen", undoOf: "preparing", moves: started.moves })).toMatchObject({ ok: false });
      expect(await lineMoves.undoLineMoves({ audit: ownerAudit(), businessId: BIZ_B, role: "restaurant-owner", station: "kitchen", undoOf: "preparing", moves: started.moves })).toMatchObject({ ok: false, code: "not_found" });
      expect(await statuses()).toEqual(["preparing", "pending"]);
    });

    describe("the station's own Served", () => {
      const served = async (moves: Array<{ orderId: string; lineIds: string[] }>, role: "kitchen" | "bar" | "restaurant-owner" = "restaurant-owner", station: "kitchen" | "bar" = "kitchen") =>
        lineMoves.advanceLines({ businessId: BIZ_A, role, station, to: "served", moves });
      const readyDish = async (order: { id: string }) => {
        await start([await dish(order)]);
        await ready([await dish(order)]);
      };

      it("serves the station's ready dishes, stamps served_at, and its Undo puts them back to ready", async () => {
        const order = await place([momo(1)], T1);
        await readyDish(order);
        const r = await served([await dish(order)], "kitchen");
        if (!r.ok) throw new Error(JSON.stringify(r));
        expect(await statuses()).toEqual(["served"]);
        expect(r.moves[0].at).toBe((await db.query(`SELECT served_at::text AS at FROM public.order_items WHERE order_id = $1`, [order.id])).rows[0].at);
        expect(await lineMoves.undoLineMoves({ audit: ownerAudit(), businessId: BIZ_A, role: "kitchen", station: "kitchen", undoOf: "served", moves: r.moves })).toEqual({ ok: true, skipped: 0 });
        expect((await db.query(`SELECT status, served_at FROM public.order_items WHERE order_id = $1`, [order.id])).rows[0]).toEqual({ status: "ready", served_at: null });
      });

      it("serves only what is ready: a dish still being made stays where it is", async () => {
        const order = await place([momo(1), beer(1)], T1);
        await start([await dish(order)]);
        await ready([await dish(order)]);
        const ids = await lineIdsOf(order.id);
        const r = await served([{ orderId: order.id, lineIds: ids }], "kitchen");
        expect(r.ok).toBe(true);
        expect((await statuses()).filter((x) => x === "served")).toHaveLength(1);
      });

      it("refuses after the undo window, and a bar cannot serve the kitchen's dish", async () => {
        await separateBar();
        const order = await place([momo(1), beer(1)], T1);
        await readyDish(order);
        const lineIds = await lineIdsOf(order.id, "Pork Momo");
        expect(await served([{ orderId: order.id, lineIds }], "bar", "kitchen")).toMatchObject({ ok: false });
        expect(await statuses()).toEqual(["ready", "pending"]);
        const r = await served([{ orderId: order.id, lineIds }], "kitchen");
        if (!r.ok) throw new Error(JSON.stringify(r));
        const at = await makeOld(order.id, "served_at", 300);
        expect(await undo("served", [{ orderId: order.id, lineIds, at }])).toMatchObject({ ok: false, error: "It is too late to undo that." });
      });

      it("never serves a takeaway: the owner or a waiter hands it over", async () => {
        const order = await place([momo(1)], T1);
        await readyDish(order);
        await db.query(`UPDATE public.orders SET kind = 'takeaway', table_id = NULL, customer_name = 'Pema', customer_phone = '17123456', handover = 'pickup' WHERE id = $1`, [order.id]);
        expect(await served([await dish(order)], "kitchen")).toMatchObject({ ok: false, error: "A takeaway is handed over by the owner or a waiter" });
        expect(await served([await dish(order)])).toMatchObject({ ok: false });
        expect(await statuses()).toEqual(["ready"]);
      });

      it("a second press finds nothing and says so", async () => {
        const order = await place([momo(1)], T1);
        await readyDish(order);
        expect((await served([await dish(order)])).ok).toBe(true);
        expect(await served([await dish(order)])).toMatchObject({ ok: false, error: "Already done" });
      });
    });

    describe("the waiter's Serve and its Undo", () => {
      const serve = async (orderId: string) => {
        const r = await service.serveReadyLines({ businessId: BIZ_A, orderId, role: "waiter" });
        if (!r.ok) throw new Error(JSON.stringify(r));
        return r;
      };
      const readyDish = async (order: { id: string }) => {
        await start([await dish(order)]);
        await ready([await dish(order)]);
      };
      const unserve = (orderId: string, lineIds: string[], at?: string) =>
        service.unserveLines({ audit: ownerAudit(), businessId: BIZ_A, orderId, role: "waiter", lineIds, at });

      it("undoes inside the window, with the stamp and without it", async () => {
        const order = await place([momo(1)], T1);
        await readyDish(order);
        const served = await serve(order.id);
        expect(served.at).toMatch(/^\d{4}-\d{2}-\d{2} /);
        expect(await unserve(order.id, served.movedLineIds, served.at)).toMatchObject({ ok: true });
        expect(await statuses()).toEqual(["ready"]);
        const again = await serve(order.id);
        expect(await unserve(order.id, again.movedLineIds)).toMatchObject({ ok: true });
      });

      it("refuses after the window", async () => {
        const order = await place([momo(1)], T1);
        await readyDish(order);
        const served = await serve(order.id);
        const at = await makeOld(order.id, "served_at", 300);
        expect(await unserve(order.id, served.movedLineIds, at)).toMatchObject({ ok: false, error: "It is too late to undo that." });
        expect(await unserve(order.id, served.movedLineIds)).toMatchObject({ ok: false, error: "It is too late to undo that." });
        expect(await statuses()).toEqual(["served"]);
      });

      it("an Undo of an earlier Serve cannot undo a later Serve of the same dish", async () => {
        const order = await place([momo(1)], T1);
        await readyDish(order);
        const first = await serve(order.id);
        expect(await unserve(order.id, first.movedLineIds, first.at)).toMatchObject({ ok: true });
        const second = await serve(order.id);
        expect(await unserve(order.id, first.movedLineIds, first.at)).toMatchObject({ ok: false, error: "Those dishes have already moved on, so there is nothing to undo." });
        expect(await statuses()).toEqual(["served"]);
        expect(await unserve(order.id, second.movedLineIds, second.at)).toMatchObject({ ok: true });
      });
    });
  });

  describe("a batch becomes history", () => {
    it("is done when no line is left to make, and not before", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      await sendNow({ station: "kitchen" });
      expect((await db.query(`SELECT public.finish_done_batches() AS n`)).rows[0].n).toBe(0);
      await service.advanceStationTicket({ ...owner, orderId: t1.id, station: "kitchen", to: "preparing" });
      await service.advanceStationTicket({ ...owner, orderId: t1.id, station: "kitchen", to: "ready" });
      expect((await db.query(`SELECT public.finish_done_batches() AS n`)).rows[0].n).toBe(0); // T2 still waits
      await service.advanceStationTicket({ ...owner, orderId: t2.id, station: "kitchen", to: "preparing" });
      await service.advanceStationTicket({ ...owner, orderId: t2.id, station: "kitchen", to: "ready" });
      expect((await db.query(`SELECT public.finish_done_batches() AS n`)).rows[0].n).toBe(1);
      expect(await batchStatus()).toEqual(["done"]);
    });

    it("never finishes an open batch, even an empty-looking one", async () => {
      await place([momo(1)]);
      expect((await db.query(`SELECT public.finish_done_batches() AS n`)).rows[0].n).toBe(0);
      expect(await batchStatus()).toEqual(["open"]);
    });

    it("finishes a closed batch whose lines were all cancelled", async () => {
      const order = await place([momo(1)]);
      await sendNow({ ...owner, station: "kitchen" });
      const [l] = await service.readOrderLines(BIZ_A, order.id);
      await service.cancelPendingLine({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, userId: USER_A, role: "restaurant-owner", lineId: l.id, reason: "x" });
      expect((await db.query(`SELECT public.finish_done_batches() AS n`)).rows[0].n).toBe(1);
    });
  });

  describe("retention", () => {
    const outboxRow = (status: string, ageDays: number, key: string) =>
      db.query(
        `INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key, status, created_at, sent_at)
         VALUES ($1, 'batch_ready', 'kitchen', '{}', $2, $3, now() - make_interval(days => $4), CASE WHEN $3 = 'sent' THEN now() - make_interval(days => $4) END)`,
        [BIZ_A, key, status, ageDays],
      );

    it("deletes sent announcements after 7 days and failed ones after 30, and keeps the rest", async () => {
      await outboxRow("sent", 8, "old-sent");
      await outboxRow("sent", 2, "recent-sent");
      await outboxRow("failed", 31, "old-failed");
      await outboxRow("failed", 10, "recent-failed");
      await outboxRow("pending", 40, "old-pending"); // never deleted: it has not been delivered
      const pruned = (await db.query(`SELECT * FROM public.prune_batch_history()`)).rows[0];
      expect(pruned.outbox_rows).toBe(2);
      const left = (await db.query(`SELECT dedupe_key FROM public.notification_outbox ORDER BY dedupe_key`)).rows.map((r) => r.dedupe_key);
      expect(left).toEqual(["old-pending", "recent-failed", "recent-sent"]);
    });

    it("deletes done batches after 7 days and leaves their lines, which just forget the batch", async () => {
      const order = await place([momo(1)]);
      await sendNow({ station: "kitchen" });
      await service.advanceStationTicket({ ...owner, orderId: order.id, station: "kitchen", to: "preparing" });
      await service.advanceStationTicket({ ...owner, orderId: order.id, station: "kitchen", to: "ready" });
      await db.query(`SELECT public.finish_done_batches()`);

      expect((await db.query(`SELECT * FROM public.prune_batch_history()`)).rows[0].batches).toBe(0); // closed just now
      await db.query(`UPDATE public.batches SET closed_at = now() - interval '8 days'`);
      expect((await db.query(`SELECT * FROM public.prune_batch_history()`)).rows[0].batches).toBe(1);
      expect(await batchStatus()).toEqual([]);
      const lines = (await db.query(`SELECT status, batch_id FROM public.order_items WHERE order_id = $1`, [order.id])).rows;
      expect(lines).toEqual([{ status: "ready", batch_id: null }]);
    });

    it("never deletes an open or a sent batch, however old", async () => {
      await place([momo(1)], T1);
      await sendNow({ ...owner, station: "kitchen" });
      await place([momo(1)], T2);
      await db.query(`UPDATE public.batches SET opened_at = now() - interval '40 days', closed_at = CASE WHEN status = 'sent' THEN now() - interval '40 days' END`);
      expect((await db.query(`SELECT * FROM public.prune_batch_history()`)).rows[0].batches).toBe(0);
      expect((await batchStatus()).sort()).toEqual(["open", "sent"]);
    });

    it("removes at most the limit it is given per call", async () => {
      for (let i = 0; i < 5; i++) await outboxRow("sent", 9, `old-${i}`);
      expect((await db.query(`SELECT * FROM public.prune_batch_history(2)`)).rows[0].outbox_rows).toBe(2);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.notification_outbox`)).rows[0].n).toBe(3);
    });

    it("runs in the tick, which reports what it did", async () => {
      await outboxRow("sent", 9, "old");
      const result = await tick.runTick();
      expect(result).toMatchObject({ ran: true, finishedBatches: 0, pruned: { outbox: 1, batches: 0 } });
    });
  });

  describe("an open screen hears the announcement", () => {
    const settle = () => new Promise((r) => setTimeout(r, 300)); // the notification arrives after the statement returns

    it("the closed batch reaches its own station's screen and the owner's, not the other station or another restaurant", async () => {
      await separateBar();
      const heard: Record<string, Array<{ id: string; kind: string; batchId: string | null }>> = { kitchen: [], bar: [], owner: [], other: [] };
      const stops = [
        events.subscribeToStationEvents({ businessId: BIZ_A, station: "kitchen" }, (e) => heard.kitchen.push(e)),
        events.subscribeToStationEvents({ businessId: BIZ_A, station: "bar" }, (e) => heard.bar.push(e)),
        events.subscribeToStationEvents({ businessId: BIZ_A, station: null }, (e) => heard.owner.push(e)),
        events.subscribeToStationEvents({ businessId: BIZ_B, station: null }, (e) => heard.other.push(e)),
      ];
      try {
        await settle(); // the listener connection is made on the first subscription
        await place([momo(1)]);
        const sent = await sendNow({ ...owner, station: "kitchen" });
        const delivered = await outbox.deliverOutbox();
        expect(delivered).toMatchObject({ claimed: 1, sent: 1 });
        await settle();
        expect(heard.kitchen).toHaveLength(1);
        expect(heard.kitchen[0]).toMatchObject({ kind: "batch_ready", batchId: sent.batchId });
        expect(heard.owner).toHaveLength(1);
        expect(heard.bar).toEqual([]);
        expect(heard.other).toEqual([]);
        // at-least-once: the same row delivered again carries the same id, which is what screens deduplicate by
        expect(heard.kitchen[0].id).toBe(`batch_ready:${heard.kitchen[0].batchId}`);
      } finally {
        for (const stop of stops) stop();
      }
    });
  });

  describe("no deadlock with the placement of lines", () => {
    it("Send now for both stations while orders for both stations are placed", async () => {
      await separateBar();
      for (let round = 0; round < 8; round++) {
        const outcomes = await Promise.allSettled([
          place([momo(1), beer(1)], round % 2 ? T1 : T2).catch((e) => {
            // a table that still has its previous order open is not what this test is about
            if (/already has an active order/.test(String(e))) return null;
            throw e;
          }),
          sendNow({ ...owner, station: "kitchen" }),
          sendNow({ ...owner, station: "bar" }),
          sendNow({ ...owner, station: "kitchen" }),
        ]);
        for (const o of outcomes) expect(o.status).toBe("fulfilled");
        await db.query(`UPDATE public.orders SET payment_status = 'completed'`);
      }
    }, 30_000);
  });

  describe("how it ships", () => {
    it("can be applied again without harm", async () => {
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "026_batch_actions.sql"), "utf8"));
      await place([momo(1)]);
      expect((await sendNow({ ...owner, station: "kitchen" })).ok).toBe(true);
    });

    it("a restaurant that never chose a window has batching off, and placing an order opens no batch", async () => {
      await db.query(`DELETE FROM public.business_settings WHERE business_id = $1`, [BIZ_A]);
      await place([momo(1)]);
      expect(await db.query(`SELECT 1 FROM public.batches`).then((r) => r.rowCount)).toBe(0);
      const { rows } = await db.query(
        `SELECT column_default FROM information_schema.columns WHERE table_name = 'business_settings' AND column_name = 'batch_window_minutes'`,
      );
      expect(rows[0].column_default).toBe("0");
    });
  });
});
