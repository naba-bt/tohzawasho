import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The prep list and the actions on a batch against a REAL Postgres (migration 026): what a station has to
// make added up across tables, Start batch / Mark all ready / Send now, a batch becoming history and the
// retention of old rows. The decisions live in SQL, so a fake would prove nothing. Same harness as
// batches-db.test.ts. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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

suite("the prep list and batch actions (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: typeof import("@/lib/orders/service");
  let batchesService: typeof import("@/lib/orders/batches");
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
    service = await import("@/lib/orders/service");
    batchesService = await import("@/lib/orders/batches");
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
    // Batching ships switched off (the column default is 0) until the prep list exists; these tests need it on.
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
  const prep = (station: "kitchen" | "bar" = "kitchen") => batchesService.readPrepList(BIZ_A, station);
  const statuses = async () => (await db.query(`SELECT status FROM public.order_items ORDER BY seq`)).rows.map((r) => r.status as string);
  const batchStatus = async () => (await db.query(`SELECT status FROM public.batches ORDER BY opened_at, id`)).rows.map((r) => r.status as string);

  describe("the prep list", () => {
    it("adds a dish up across tables, with the tables behind the number", async () => {
      await place([momo(2)], T1);
      await place([momo(3)], T2);
      const [batch] = await prep();
      expect(batch).toMatchObject({ status: "open", portions: 5, dishes: 1, tables: 2, just_sent: 0, removed: [] });
      expect(batch.groups).toHaveLength(1);
      expect(batch.groups[0]).toMatchObject({ item_name: "Pork Momo", size_name: "Regular", quantity: 5, started: 0, note: null });
      expect(batch.groups[0].tables).toEqual([{ table_number: "T1", quantity: 2 }, { table_number: "T2", quantity: 3 }]);
    });

    it("keeps a different note as its own row (E43)", async () => {
      await place([momo(2), momo(1, "no onions")], T1);
      await place([momo(3)], T2);
      const [batch] = await prep();
      expect(batch.groups.map((g) => [g.note, g.quantity])).toEqual([[null, 5], ["no onions", 1]]);
      expect(batch).toMatchObject({ portions: 6, dishes: 1, tables: 2 });
    });

    it("shows a station only its own lines and its own batch", async () => {
      await separateBar();
      await place([momo(1), beer(2)], T1);
      const kitchen = await prep("kitchen");
      const bar = await prep("bar");
      expect(kitchen).toHaveLength(1);
      expect(kitchen[0].groups.map((g) => g.item_name)).toEqual(["Pork Momo"]);
      expect(bar).toHaveLength(1);
      expect(bar[0].groups.map((g) => g.item_name)).toEqual(["Red Panda"]);
      expect(bar[0].id).not.toBe(kitchen[0].id);
    });

    it("is empty when nothing is waiting, and never shows another restaurant's lines", async () => {
      expect(await prep()).toEqual([]);
      await place([momo(1)]);
      expect(await batchesService.readPrepList(BIZ_B, "kitchen")).toEqual([]);
    });

    it("counts a started portion in the total and in 'started'", async () => {
      const order = await place([momo(2)]);
      const [batch] = await prep();
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      await service.advanceStationTicket({ ...owner, orderId: order.id, station: "kitchen", to: "preparing" });
      const [after] = await prep();
      expect(after.id).toBe(batch.id);
      expect(after.groups[0]).toMatchObject({ quantity: 2, started: 2 });
    });

    it("drops a batch once every line is ready, and brings it back when a Ready is taken back", async () => {
      const order = await place([momo(1)]);
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      await service.advanceStationTicket({ ...owner, orderId: order.id, station: "kitchen", to: "preparing" });
      const ready = await service.advanceStationTicket({ ...owner, orderId: order.id, station: "kitchen", to: "ready" });
      expect(ready.ok).toBe(true);
      expect(await prep()).toEqual([]);
      if (!ready.ok) return;
      await service.undoStationTicket({ ...owner, orderId: order.id, station: "kitchen", lineIds: ready.movedLineIds, undoOf: "ready" });
      expect(await prep()).toHaveLength(1);
    });

    it("tells the kitchen about a line cancelled after its batch was sent, and not about one cancelled before", async () => {
      const t1 = await place([momo(2)], T1);
      const t2 = await place([momo(1)], T2);
      const [lineT1] = (await service.readOrderLines(BIZ_A, t1.id)).filter((l) => l.menu_item_id === MOMO);
      const [lineT2] = (await service.readOrderLines(BIZ_A, t2.id)).filter((l) => l.menu_item_id === MOMO);
      const cancel = (orderId: string, lineId: string) =>
        service.cancelPendingLine({ businessId: BIZ_A, orderId, userId: USER_A, role: "restaurant-owner", lineId, reason: "customer changed their mind" });

      expect((await cancel(t2.id, lineT2.id)).ok).toBe(true); // before the batch closes: the count just drops
      expect((await prep())[0]).toMatchObject({ portions: 2, removed: [] });

      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      expect((await cancel(t1.id, lineT1.id)).ok).toBe(true); // after: a notice
      const rows = await prep();
      expect(rows).toEqual([]); // nothing left to make in it, so the batch is off the list
      // (the notice shows while the batch still has other lines: see the next test)
    });

    it("keeps the notice 'minus 2 Pork Momo, T1' beside the lines still to make", async () => {
      const t1 = await place([momo(2)], T1);
      await place([momo(1)], T2);
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      const [lineT1] = (await service.readOrderLines(BIZ_A, t1.id)).filter((l) => l.menu_item_id === MOMO);
      const cancelled = await service.cancelPendingLine({ businessId: BIZ_A, orderId: t1.id, userId: USER_A, role: "restaurant-owner", lineId: lineT1.id, reason: "sold out" });
      expect(cancelled.ok).toBe(true);
      const [batch] = await prep();
      expect(batch).toMatchObject({ portions: 1, tables: 1 });
      expect(batch.removed).toEqual([{ item_name: "Pork Momo", size_name: "Regular", quantity: 2, table_number: "T1" }]);
    });
  });

  describe("Send now", () => {
    it("closes the open batch and queues one announcement, and a second press is harmless", async () => {
      await place([momo(1)]);
      const first = await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      expect(first.ok && first.batchId).toBeTruthy();
      expect(await batchStatus()).toEqual(["sent"]);
      const queued = (await db.query(`SELECT kind, station, status, dedupe_key FROM public.notification_outbox`)).rows;
      expect(queued).toEqual([{ kind: "batch_ready", station: "kitchen", status: "pending", dedupe_key: `batch_ready:${first.ok && first.batchId}` }]);

      const second = await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      expect(second).toEqual({ ok: true, batchId: null });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.notification_outbox`)).rows[0].n).toBe(1);
    });

    it("lets the next line open the next batch", async () => {
      await place([momo(1)], T1);
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      await place([momo(1)], T2);
      expect(await batchStatus()).toEqual(["sent", "open"]);
    });

    it("closes only the station asked for, and only for the right role", async () => {
      await separateBar();
      await place([momo(1), beer(1)]);
      expect((await batchesService.sendBatchNow({ businessId: BIZ_A, role: "bar", station: "kitchen" })).ok).toBe(false);
      expect((await batchesService.sendBatchNow({ businessId: BIZ_A, role: "bar", station: "bar" })).ok).toBe(true);
      const rows = (await db.query(`SELECT station, status FROM public.batches ORDER BY station`)).rows;
      expect(rows).toEqual([{ station: "bar", status: "sent" }, { station: "kitchen", status: "open" }]);
    });
  });

  describe("Start batch and Mark all ready", () => {
    it("moves every table of the batch, and only that batch", async () => {
      await place([momo(1)], T1);
      const [first] = await prep();
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      await place([momo(1)], T2); // the next batch
      const started = await batchesService.advanceBatch({ ...owner, batchId: first.id, station: "kitchen", to: "preparing" });
      expect(started.ok && started.moves).toHaveLength(1);
      expect(await statuses()).toEqual(["preparing", "pending"]);
    });

    it("moves only the lines of the batch when one table has lines in two batches", async () => {
      const order = await place([momo(1)], T1); // batch 1
      const [first] = await prep();
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      // the table orders a drink later: the same order, a line in the next batch
      const edited = await service.editStaffOrder({
        businessId: BIZ_A,
        userId: USER_A,
        orderId: order.id,
        requested: [
          { menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 },
          { menu_item_id: BEER, size_id: BEER_R, quantity: 1 },
        ],
        snapshots: new Map([
          [service.lineKey(MOMO, MOMO_R), { menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100 }],
          [service.lineKey(BEER, BEER_R), { menu_item_id: BEER, size_id: BEER_R, item_name: "Red Panda", size_name: "Regular", unit_price: 100 }],
        ]),
        verifiedDemandKeys: new Set([service.lineKey(MOMO, MOMO_R), service.lineKey(BEER, BEER_R)]),
        rates: { gstRate: 5, serviceChargeRate: 10 },
      });
      expect(edited.ok).toBe(true);
      expect((await batchStatus()).sort()).toEqual(["open", "sent"]);

      const started = await batchesService.advanceBatch({ ...owner, batchId: first.id, station: "kitchen", to: "preparing" });
      expect(started.ok).toBe(true);
      const lines = (await db.query(`SELECT item_name, status FROM public.order_items ORDER BY seq`)).rows;
      expect(lines).toEqual([
        { item_name: "Pork Momo", status: "preparing" },
        { item_name: "Red Panda", status: "pending" }, // the later batch's line is not started by the earlier batch's button
      ]);
    });

    it("starts the tables together, then marks them ready, and each table's status is its own", async () => {
      await place([momo(2)], T1);
      await place([momo(3)], T2);
      const [batch] = await prep();
      const started = await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "preparing" });
      expect(started.ok && started.moves).toHaveLength(2);
      expect(await statuses()).toEqual(["preparing", "preparing"]);
      const ready = await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "ready" });
      expect(ready.ok && ready.moves).toHaveLength(2);
      expect(await statuses()).toEqual(["ready", "ready"]);
    });

    it("leaves a table that moved on meanwhile alone and still moves the rest", async () => {
      const t1 = await place([momo(1)], T1);
      await place([momo(1)], T2);
      const [batch] = await prep();
      await service.advanceStationTicket({ ...owner, orderId: t1.id, station: "kitchen", to: "preparing" });
      const started = await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "preparing" });
      expect(started.ok && started.moves).toHaveLength(1); // only T2 was still waiting
      expect(await statuses()).toEqual(["preparing", "preparing"]);
    });

    it("says 'Already done' when there is nothing left to move, instead of pretending", async () => {
      await place([momo(1)]);
      const [batch] = await prep();
      await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "preparing" });
      const again = await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "preparing" });
      expect(again).toMatchObject({ ok: false, error: "Already done" });
    });

    it("refuses another station's batch, another restaurant's batch and an unknown one", async () => {
      await separateBar();
      await place([momo(1), beer(1)]);
      const [kitchen] = await prep("kitchen");
      expect(await batchesService.advanceBatch({ businessId: BIZ_A, role: "bar", batchId: kitchen.id, station: "kitchen", to: "preparing" })).toMatchObject({ ok: false });
      expect(await batchesService.advanceBatch({ businessId: BIZ_B, role: "restaurant-owner", batchId: kitchen.id, station: "kitchen", to: "preparing" })).toMatchObject({ ok: false, code: "not_found" });
      expect(await batchesService.advanceBatch({ ...owner, batchId: randomUUID(), station: "kitchen", to: "preparing" })).toMatchObject({ ok: false, code: "not_found" });
      expect(await statuses()).toEqual(["pending", "pending"]);
    });

    it("undoes exactly what the press moved, and leaves newer work alone", async () => {
      const t1 = await place([momo(1)], T1);
      const t2 = await place([momo(1)], T2);
      const [batch] = await prep();
      const started = await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "preparing" });
      if (!started.ok) throw new Error("start failed");
      // T2 is then marked ready on its ticket before the undo is pressed
      await service.advanceStationTicket({ ...owner, orderId: t2.id, station: "kitchen", to: "ready" });
      const undone = await batchesService.undoBatchMoves({ ...owner, station: "kitchen", undoOf: "preparing", moves: started.moves });
      expect(undone.ok).toBe(true);
      const byOrder = (await db.query(`SELECT order_id, status FROM public.order_items`)).rows as { order_id: string; status: string }[];
      expect(byOrder.find((r) => r.order_id === t1.id)?.status).toBe("pending");
      expect(byOrder.find((r) => r.order_id === t2.id)?.status).toBe("ready");
    });

    it("does not start a line a paid order still has (the order is no longer pending)", async () => {
      const order = await place([momo(1)]);
      const [batch] = await prep();
      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [order.id]);
      const started = await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "preparing" });
      expect(started.ok).toBe(false);
      expect(await statuses()).toEqual(["pending"]);
    });
  });

  describe("a batch becomes history", () => {
    it("is done when no line is left to make, and not before", async () => {
      const t1 = await place([momo(1)], T1);
      await place([momo(1)], T2);
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      expect((await db.query(`SELECT public.finish_done_batches() AS n`)).rows[0].n).toBe(0);
      await service.advanceStationTicket({ ...owner, orderId: t1.id, station: "kitchen", to: "preparing" });
      await service.advanceStationTicket({ ...owner, orderId: t1.id, station: "kitchen", to: "ready" });
      expect((await db.query(`SELECT public.finish_done_batches() AS n`)).rows[0].n).toBe(0); // T2 still waits
      const [batch] = await prep();
      await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "preparing" });
      await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "ready" });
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
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      const [l] = await service.readOrderLines(BIZ_A, order.id);
      await service.cancelPendingLine({ businessId: BIZ_A, orderId: order.id, userId: USER_A, role: "restaurant-owner", lineId: l.id, reason: "x" });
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
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
      const [batch] = await prep();
      await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "preparing" });
      await batchesService.advanceBatch({ ...owner, batchId: batch.id, station: "kitchen", to: "ready" });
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
      await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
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
        const sent = await batchesService.sendBatchNow({ ...owner, station: "kitchen" });
        const delivered = await outbox.deliverOutbox();
        expect(delivered).toMatchObject({ claimed: 1, sent: 1 });
        await settle();
        expect(heard.kitchen).toHaveLength(1);
        expect(heard.kitchen[0]).toMatchObject({ kind: "batch_ready", batchId: sent.ok ? sent.batchId : null });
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
          batchesService.sendBatchNow({ ...owner, station: "kitchen" }),
          batchesService.sendBatchNow({ ...owner, station: "bar" }),
          batchesService.sendBatchNow({ ...owner, station: "kitchen" }),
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
      expect((await batchesService.sendBatchNow({ ...owner, station: "kitchen" })).ok).toBe(true);
    });

    it("027 turns batching on for a restaurant created after it, at 5 minutes", async () => {
      const { rows } = await db.query(
        `SELECT column_default FROM information_schema.columns WHERE table_name = 'business_settings' AND column_name = 'batch_window_minutes'`,
      );
      expect(rows[0].column_default).toBe("5");
    });

    it("027 moves the switched-off rows to 5 on the run that turns it on, and keeps a window an owner chose", async () => {
      // the world just before 027: default 0, every row 0 except one chosen value
      await db.query(`ALTER TABLE public.business_settings ALTER COLUMN batch_window_minutes SET DEFAULT 0`);
      await db.query(`UPDATE public.business_settings SET batch_window_minutes = 0 WHERE business_id = $1`, [BIZ_A]);
      await db.query(`UPDATE public.business_settings SET batch_window_minutes = 10 WHERE business_id = $1`, [BIZ_B]);
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "027_batching_on.sql"), "utf8"));
      const rows = (await db.query(`SELECT business_id, batch_window_minutes FROM public.business_settings`)).rows;
      expect(rows.find((r) => r.business_id === BIZ_A)?.batch_window_minutes).toBe(5);
      expect(rows.find((r) => r.business_id === BIZ_B)?.batch_window_minutes).toBe(10);
    });

    it("running 027 again leaves an owner's Off alone", async () => {
      await db.query(`UPDATE public.business_settings SET batch_window_minutes = 0 WHERE business_id = $1`, [BIZ_A]); // the owner chose Off
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "027_batching_on.sql"), "utf8"));
      const { rows } = await db.query(`SELECT batch_window_minutes FROM public.business_settings WHERE business_id = $1`, [BIZ_A]);
      expect(rows[0].batch_window_minutes).toBe(0);
    });
  });
});
