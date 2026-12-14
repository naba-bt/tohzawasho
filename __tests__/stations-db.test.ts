import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { AuditContext } from "@/lib/audit/envelope";
// Who made the change, as the real actions say it: the restaurant's owner, with the restaurant the record belongs to.
const ownerAudit = (): AuditContext => ({ actorId: USER_A, actorRole: "restaurant-owner", actorLabel: "owner", businessId: BIZ_A, requestId: null, ip: null, userAgent: null });

// Stations against a REAL Postgres: the settings row, its trigger, and effective_station() live in
// SQL (migrations 015 and 016), and the service copies the station onto each line inside its insert
// statement, so a fake would prove nothing. Same harness as order-lines-db.test.ts: the test creates
// its own empty database, applies db/local/*.sql (without the dev seed), and drops it afterwards.
//
// It runs only when TEST_DATABASE_ADMIN_URL points at a Postgres server it may create databases on
// (`npm run test:db`). Without the variable the whole file is skipped.

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

type Service = typeof import("@/lib/orders/service");

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const TABLES = ["t1", "t2", "t3", "t4"].map((_, i) => `33333333-1111-0000-0000-00000000000${i + 1}`);

suite("stations (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: Service;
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

    // The service reads DATABASE_URL when it is first imported, so import it only now.
    service = await import("@/lib/orders/service");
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

  // One food and one drinks category with one dish each, plus a dish whose item overrides its
  // category. The ids are fixed so the helpers below can name them.
  const CAT_FOOD = "66666666-0000-0000-0000-000000000001";
  const CAT_DRINKS = "66666666-0000-0000-0000-000000000002";
  const MOMO = "44444444-1111-0000-0000-000000000001";
  const MOMO_R = "55555555-1111-0000-0000-000000000001";
  const BEER = "44444444-1111-0000-0000-000000000002";
  const BEER_R = "55555555-1111-0000-0000-000000000002";
  const IRISH_COFFEE = "44444444-1111-0000-0000-000000000003"; // on the food category, made by the bar
  const IRISH_R = "55555555-1111-0000-0000-000000000003";

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.order_items, public.order_submissions, public.payments, public.orders,
                public.restaurant_tables, public.menu_items, public.menu_categories,
                public.business_information, public.user_profiles, public.users CASCADE`,
    );
    for (const [user, name] of [
      [USER_A, "a"],
      [USER_B, "b"],
    ]) {
      await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')`, [
        user,
        `${name}@example.test`,
      ]);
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
    for (const [i, id] of TABLES.entries()) {
      await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, $3)`, [
        id,
        BIZ_A,
        `T${i + 1}`,
      ]);
    }
    await db.query(
      `INSERT INTO public.menu_categories (id, business_id, name, station)
       VALUES ($1, $3, 'Food', 'kitchen'), ($2, $3, 'Drinks', 'bar')`,
      [CAT_FOOD, CAT_DRINKS, BIZ_A],
    );
    await db.query(
      `INSERT INTO public.menu_items (id, category_id, name, station)
       VALUES ($1, $4, 'Pork Momo', NULL), ($2, $5, 'Red Panda', NULL), ($3, $4, 'Irish Coffee', 'bar')`,
      [MOMO, BEER, IRISH_COFFEE, CAT_FOOD, CAT_DRINKS],
    );
  });

  const separateBar = (on: boolean) =>
    db.query(`UPDATE public.business_settings SET separate_bar = $1 WHERE business_id = $2`, [on, BIZ_A]);

  const snap = (menu_item_id: string, size_id: string, item_name: string) => ({
    menu_item_id,
    size_id,
    item_name,
    size_name: "Regular",
    unit_price: 100,
  });
  const line = (menu_item_id: string, size_id: string, item_name: string, quantity = 1) => ({
    ...snap(menu_item_id, size_id, item_name),
    quantity,
  });

  async function placed(lines: ReturnType<typeof line>[], table = TABLES[0]) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A,
      userId: USER_A,
      tableId: table,
      lines,
      specialNote: null,
      gstRate: 5,
      serviceChargeRate: 10,
      clientRequestId: `req-${randomUUID()}`,
    });
    if (!result.ok) throw new Error(`place failed: ${result.error}`);
    return result.order;
  }

  const stations = async (orderId: string) =>
    (
      await db.query(
        `SELECT menu_item_id, station FROM public.order_items WHERE order_id = $1 ORDER BY seq`,
        [orderId],
      )
    ).rows as { menu_item_id: string; station: string }[];

  describe("the settings row", () => {
    it("exists with the defaults for every business, created by the trigger", async () => {
      const { rows } = await db.query(
        `SELECT customer_ordering_enabled, separate_bar, batch_window_minutes, undo_seconds
           FROM public.business_settings WHERE business_id = $1`,
        [BIZ_A],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual({
        customer_ordering_enabled: false,
        separate_bar: false,
        batch_window_minutes: 0, // off until an owner chooses a window (024)
        undo_seconds: 10,
      });
    });

    it("refuses a location feature until the location is set, and pay_first entirely", async () => {
      await expect(
        db.query(
          `UPDATE public.business_settings
              SET customer_ordering_enabled = true, table_start_mode = 'location_auto'
            WHERE business_id = $1`,
          [BIZ_A],
        ),
      ).rejects.toThrow(/location_features_need_location/);
      await expect(
        db.query(`UPDATE public.business_settings SET table_start_mode = 'pay_first' WHERE business_id = $1`, [
          BIZ_A,
        ]),
      ).rejects.toThrow(/pay_first_not_available/);
    });
  });

  describe("the station of a placed line", () => {
    it("is kitchen for everything while separate bar is off, drinks categories included", async () => {
      const order = await placed([line(MOMO, MOMO_R, "Pork Momo"), line(BEER, BEER_R, "Red Panda")]);
      expect((await stations(order.id)).map((l) => l.station)).toEqual(["kitchen", "kitchen"]);
    });

    it("follows the category when separate bar is on, and the item's override over that", async () => {
      await separateBar(true);
      const order = await placed([
        line(MOMO, MOMO_R, "Pork Momo"),
        line(BEER, BEER_R, "Red Panda"),
        line(IRISH_COFFEE, IRISH_R, "Irish Coffee"),
      ]);
      expect(await stations(order.id)).toEqual([
        { menu_item_id: MOMO, station: "kitchen" },
        { menu_item_id: BEER, station: "bar" },
        { menu_item_id: IRISH_COFFEE, station: "bar" },
      ]);
    });

    it("falls back to the kitchen for a dish that is not on this restaurant's menu", async () => {
      await separateBar(true);
      const order = await placed([line(randomUUID(), randomUUID(), "Gone Dish")]);
      expect((await stations(order.id)).map((l) => l.station)).toEqual(["kitchen"]);
    });

    it("stays on the line once placed: a later menu change moves only new lines", async () => {
      await separateBar(true);
      const order = await placed([line(BEER, BEER_R, "Red Panda")]);
      await db.query(`UPDATE public.menu_categories SET station = 'kitchen' WHERE id = $1`, [CAT_DRINKS]);

      const edited = await service.editStaffOrder({ audit: ownerAudit(),
        businessId: BIZ_A,
        userId: USER_A,
        orderId: order.id,
        requested: [
          { menu_item_id: BEER, size_id: BEER_R, quantity: 1 },
          { menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 },
        ],
        verifiedDemandKeys: new Set([service.lineKey(BEER, BEER_R), service.lineKey(MOMO, MOMO_R)]),
        snapshots: new Map([
          [service.lineKey(BEER, BEER_R), snap(BEER, BEER_R, "Red Panda")],
          [service.lineKey(MOMO, MOMO_R), snap(MOMO, MOMO_R, "Pork Momo")],
        ]),
        rates: { gstRate: 5, serviceChargeRate: 10 },
      });
      expect(edited.ok).toBe(true);

      expect(await stations(order.id)).toEqual([
        { menu_item_id: BEER, station: "bar" }, // placed before the change, stays where it was
        { menu_item_id: MOMO, station: "kitchen" },
      ]);
    });
  });

  describe("the station queue and its tickets (plan 9.2)", () => {
    const queue = (station: "kitchen" | "bar") => service.readStationQueue(BIZ_A, station);

    it("shows only this station's live lines of unpaid orders, one ticket per table, oldest first", async () => {
      await separateBar(true);
      const first = await placed(
        [line(MOMO, MOMO_R, "Pork Momo"), line(BEER, BEER_R, "Red Panda"), line(IRISH_COFFEE, IRISH_R, "Irish Coffee")],
        TABLES[0],
      );
      const second = await placed([line(MOMO, MOMO_R, "Pork Momo", 2)], TABLES[1]);

      const bar = await queue("bar");
      expect(bar.map((t) => t.order_id)).toEqual([first.id]);
      expect(bar[0].table_number).toBe("T1");
      expect(bar[0].lines.map((l) => l.item_name).sort()).toEqual(["Irish Coffee", "Red Panda"]);

      const kitchen = await service.readStationQueue(BIZ_A, "kitchen");
      expect(kitchen.map((t) => t.order_id)).toEqual([first.id, second.id]);
      expect(kitchen[1].lines).toEqual([
        expect.objectContaining({ item_name: "Pork Momo", quantity: 2, status: "pending" }),
      ]);

      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [first.id]);
      expect((await queue("bar")).length).toBe(0);
    });

    it("Start moves every pending line of this station at once; the second press is told 'Already done'", async () => {
      await separateBar(true);
      const order = await placed([
        line(MOMO, MOMO_R, "Pork Momo"),
        line(BEER, BEER_R, "Red Panda"),
        line(IRISH_COFFEE, IRISH_R, "Irish Coffee"),
      ]);

      const started = await service.advanceStationTicket({
        businessId: BIZ_A,
        orderId: order.id,
        role: "bar",
        station: "bar",
        to: "preparing",
      });
      if (!started.ok) throw new Error(started.error);
      expect(started.movedLineIds).toHaveLength(2);

      const again = await service.advanceStationTicket({
        businessId: BIZ_A,
        orderId: order.id,
        role: "bar",
        station: "bar",
        to: "preparing",
      });
      expect(again).toMatchObject({ ok: false, error: "Already done" });

      // The kitchen's momo was not touched, and a bar login cannot start the kitchen's ticket.
      const kitchen = await service.readStationQueue(BIZ_A, "kitchen");
      expect(kitchen[0].lines[0].status).toBe("pending");
      const wrongStation = await service.advanceStationTicket({
        businessId: BIZ_A,
        orderId: order.id,
        role: "bar",
        station: "kitchen",
        to: "preparing",
      });
      expect(wrongStation.ok).toBe(false);
    });

    it("Undo returns exactly the lines that press moved, and leaves lines that moved on alone", async () => {
      await separateBar(true);
      const order = await placed([line(BEER, BEER_R, "Red Panda"), line(IRISH_COFFEE, IRISH_R, "Irish Coffee")]);
      const started = await service.advanceStationTicket({
        businessId: BIZ_A,
        orderId: order.id,
        role: "bar",
        station: "bar",
        to: "preparing",
      });
      if (!started.ok) throw new Error(started.error);

      // One of the two lines is already ready by the time the undo lands (moved through the
      // service, as a screen would: a raw row update would just be undone by the JSON sync).
      const [stays, returns] = started.movedLineIds;
      const staysRow = (
        await db.query(`SELECT menu_item_id, size_id FROM public.order_items WHERE id = $1`, [stays])
      ).rows[0];
      const moved = await service.setLineStatus({
        businessId: BIZ_A,
        orderId: order.id,
        role: "restaurant-owner",
        lineId: stays,
        menuItemId: staysRow.menu_item_id,
        sizeId: staysRow.size_id,
        status: "ready",
      });
      if (!moved.ok) throw new Error(moved.error);

      const undone = await service.undoStationTicket({ audit: ownerAudit(),
        businessId: BIZ_A,
        orderId: order.id,
        role: "bar",
        station: "bar",
        lineIds: started.movedLineIds,
        undoOf: "preparing",
      });
      expect(undone.ok).toBe(true);
      // the reversal is in the activity log with the dishes it moved, in the same transaction
      const undoLogged = (await db.query(`SELECT * FROM public.audit_log WHERE action = 'station.lines.undo' AND target_id = $1`, [order.id])).rows;
      expect(undoLogged).toHaveLength(1);
      expect(undoLogged[0]).toMatchObject({ actor_id: USER_A, business_id: BIZ_A, target_type: "order" });
      // only the line that was still where the press put it was undone, and only that one is in the record
      expect(undoLogged[0].detail.lines).toEqual(["1 × Irish Coffee (Regular)"]);

      const after = (
        await db.query(`SELECT id, status, preparing_started_at FROM public.order_items WHERE order_id = $1`, [
          order.id,
        ])
      ).rows;
      expect(after.find((l) => l.id === stays)).toMatchObject({ status: "ready" });
      expect(after.find((l) => l.id === returns)).toMatchObject({ status: "pending", preparing_started_at: null });
    });

    it("moves a dish dragged back one column at any time: only its station's lines still there, audited", async () => {
      await separateBar(true);
      const order = await placed([line(BEER, BEER_R, "Red Panda"), line(IRISH_COFFEE, IRISH_R, "Irish Coffee")]);
      const started = await service.advanceStationTicket({ businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", to: "preparing" });
      if (!started.ok) throw new Error(started.error);
      const ready = await service.advanceStationTicket({ businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", to: "ready" });
      if (!ready.ok) throw new Error(ready.error);
      // long after the Undo window: the press's stamps are pushed into the past
      await db.query(`UPDATE public.order_items SET preparing_started_at = now() - interval '20 minutes', ready_at = now() - interval '10 minutes' WHERE order_id = $1`, [order.id]);
      const [first, second] = ready.movedLineIds;

      // the kitchen cannot move the bar's dishes
      const wrong = await service.moveStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "kitchen", station: "bar", lineIds: [first], from: "ready" });
      expect(wrong.ok).toBe(false);

      // Ready back to Preparing keeps the start and clears the finish
      const back = await service.moveStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", lineIds: [first], from: "ready" });
      expect(back).toMatchObject({ ok: true, movedLineIds: [first] });
      let rows = (await db.query(`SELECT id, status, preparing_started_at, ready_at FROM public.order_items WHERE order_id = $1`, [order.id])).rows;
      expect(rows.find((l) => l.id === first)).toMatchObject({ status: "preparing", ready_at: null });
      expect(rows.find((l) => l.id === first).preparing_started_at).not.toBeNull();
      expect(rows.find((l) => l.id === second)).toMatchObject({ status: "ready" });

      // a line no longer where the screen saw it is left alone, and says so
      const stale = await service.moveStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", lineIds: [first], from: "ready" });
      expect(stale.ok).toBe(false);

      // Preparing back to New clears the start
      const toNew = await service.moveStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", lineIds: [first], from: "preparing" });
      expect(toNew.ok).toBe(true);
      rows = (await db.query(`SELECT id, status, preparing_started_at, preparation_group_id FROM public.order_items WHERE order_id = $1`, [order.id])).rows;
      expect(rows.find((l) => l.id === first)).toMatchObject({ status: "pending", preparing_started_at: null, preparation_group_id: null });

      const logged = (await db.query(`SELECT detail FROM public.audit_log WHERE action = 'station.lines.back' AND target_id = $1`, [order.id])).rows;
      expect(logged).toHaveLength(2);
    });

    it("undoes a move back by putting the old times back, so the dish keeps its place; late, moved-on and forged undos are refused", async () => {
      await separateBar(true);
      const order = await placed([line(BEER, BEER_R, "Red Panda"), line(IRISH_COFFEE, IRISH_R, "Irish Coffee")]);
      const started = await service.advanceStationTicket({ businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", to: "preparing" });
      if (!started.ok) throw new Error(started.error);
      const ready = await service.advanceStationTicket({ businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", to: "ready" });
      if (!ready.ok) throw new Error(ready.error);
      // the beer has been ready for 8 minutes, the coffee for 3: the beer is first in the Ready column
      await db.query(`UPDATE public.order_items SET preparing_started_at = now() - interval '12 minutes' WHERE order_id = $1`, [order.id]);
      await db.query(`UPDATE public.order_items SET ready_at = now() - (CASE WHEN item_name = 'Red Panda' THEN interval '8 minutes' ELSE interval '3 minutes' END) WHERE order_id = $1`, [order.id]);
      const times = async () =>
        (await db.query(`SELECT id, item_name, status, preparing_started_at::text AS started, preparation_group_id::text AS grp, ready_at::text AS ready FROM public.order_items WHERE order_id = $1`, [order.id])).rows;
      const before = await times();
      const beer = before.find((l) => l.item_name === "Red Panda");

      // Ready back to Preparing by accident, then Undo: the ready time comes back exactly, not now
      const back = await service.moveStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", lineIds: [beer.id], from: "ready" });
      if (!back.ok) throw new Error(back.error);
      expect(back.restore).toEqual([{ id: beer.id, started: beer.started, group: beer.grp, ready: beer.ready }]);
      const undone = await service.restoreStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", from: "ready", at: back.at, lines: back.restore });
      expect(undone).toMatchObject({ ok: true, restoredLineIds: [beer.id] });
      expect(await times()).toEqual(before);
      const readyColumn = (await queue("bar")).flatMap((t) => t.lines).filter((l) => l.status === "ready").sort((x, y) => (x.ready_at! < y.ready_at! ? -1 : 1));
      expect(readyColumn[0].item_name).toBe("Red Panda");

      // Preparing back to New, then Undo: the start and the press id come back
      const toPrep = await service.moveStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", lineIds: [beer.id], from: "ready" });
      if (!toPrep.ok) throw new Error(toPrep.error);
      const toNew = await service.moveStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", lineIds: [beer.id], from: "preparing" });
      if (!toNew.ok) throw new Error(toNew.error);
      const restarted = await service.restoreStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", from: "preparing", at: toNew.at, lines: toNew.restore });
      expect(restarted.ok).toBe(true);
      expect((await times()).find((l) => l.id === beer.id)).toMatchObject({ status: "preparing", started: beer.started, grp: beer.grp, ready: null });

      // the same Undo again: the dish is no longer where the move left it
      const twice = await service.restoreStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", from: "preparing", at: toNew.at, lines: toNew.restore });
      expect(twice).toMatchObject({ ok: false, error: "Those dishes have already moved on, so there is nothing to undo." });

      // too late: a move stamped 30 seconds ago
      const late = await service.moveStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", lineIds: [beer.id], from: "preparing" });
      if (!late.ok) throw new Error(late.error);
      const old = (await db.query(`SELECT (now() - interval '30 seconds')::text AS at`)).rows[0].at;
      expect(await service.restoreStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", from: "preparing", at: old, lines: late.restore }))
        .toMatchObject({ ok: false, error: "It is too late to undo that." });

      // forged: a start time in the future is refused and changes nothing
      const future = (await db.query(`SELECT (now() + interval '1 hour')::text AS at`)).rows[0].at;
      const forged = await service.restoreStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", from: "preparing", at: late.at,
        lines: [{ id: beer.id, started: future, group: beer.grp, ready: null }] });
      expect(forged.ok).toBe(false);
      expect((await times()).find((l) => l.id === beer.id)).toMatchObject({ status: "pending", started: null });

      // an older Ready line with no ready time: the move back and its Undo both work, and the time stays empty
      const coffee = before.find((l) => l.item_name === "Irish Coffee");
      await db.query(`UPDATE public.order_items SET ready_at = NULL WHERE id = $1`, [coffee.id]);
      const noTime = await service.moveStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", lineIds: [coffee.id], from: "ready" });
      if (!noTime.ok) throw new Error(noTime.error);
      expect(noTime.restore).toEqual([{ id: coffee.id, started: coffee.started, group: coffee.grp, ready: null }]);
      const back2 = await service.restoreStationLinesBack({ audit: ownerAudit(), businessId: BIZ_A, orderId: order.id, role: "bar", station: "bar", from: "ready", at: noTime.at, lines: noTime.restore });
      expect(back2).toMatchObject({ ok: true, restoredLineIds: [coffee.id] });
      expect((await times()).find((l) => l.id === coffee.id)).toMatchObject({ status: "ready", ready: null });
    });

    it("cancels a pending line with a reason and rewrites the bill; a started line is refused", async () => {
      await separateBar(true);
      const order = await placed([line(MOMO, MOMO_R, "Pork Momo"), line(BEER, BEER_R, "Red Panda")]);
      const barLineId = (await queue("bar"))[0].lines[0].id;

      // The bar cannot cancel the kitchen's momo.
      const kitchenLineId = (await queue("kitchen"))[0].lines[0].id;
      const wrong = await service.cancelPendingLine({ audit: ownerAudit(),
        businessId: BIZ_A,
        orderId: order.id,
        userId: USER_A,
        role: "bar",
        lineId: kitchenLineId,
        reason: "out of pork",
      });
      expect(wrong).toMatchObject({ ok: false, error: "This item is made by the kitchen" });

      const cancelled = await service.cancelPendingLine({ audit: ownerAudit(),
        businessId: BIZ_A,
        orderId: order.id,
        userId: USER_A,
        role: "bar",
        lineId: barLineId,
        reason: "keg is empty",
      });
      if (!cancelled.ok) throw new Error(cancelled.error);
      expect(cancelled.order.items).toHaveLength(1);
      expect(Number(cancelled.order.subtotal)).toBe(100);
      const row = (
        await db.query(`SELECT status, cancel_reason, cancelled_by FROM public.order_items WHERE id = $1`, [barLineId])
      ).rows[0];
      expect(row).toEqual({ status: "cancelled", cancel_reason: "keg is empty", cancelled_by: USER_A });

      // Started work cannot be cancelled from the station screen. (Started through the service: a
      // raw row update would just be undone by the JSON sync.)
      const begun = await service.setLineStatus({
        businessId: BIZ_A,
        orderId: order.id,
        role: "kitchen",
        lineId: kitchenLineId,
        menuItemId: MOMO,
        sizeId: MOMO_R,
        status: "preparing",
      });
      if (!begun.ok) throw new Error(begun.error);
      const started = await service.cancelPendingLine({ audit: ownerAudit(),
        businessId: BIZ_A,
        orderId: order.id,
        userId: USER_A,
        role: "restaurant-owner",
        lineId: kitchenLineId,
        reason: "changed their mind",
      });
      expect(started.ok).toBe(false);
    });

    it("a bar login cannot move a kitchen line through the per-line path either", async () => {
      await separateBar(true);
      const order = await placed([line(MOMO, MOMO_R, "Pork Momo")]);
      const refused = await service.setLineStatus({
        businessId: BIZ_A,
        orderId: order.id,
        role: "bar",
        menuItemId: MOMO,
        sizeId: MOMO_R,
        status: "preparing",
      });
      expect(refused).toMatchObject({ ok: false, error: "This item is made by the kitchen" });
    });

    it("an order the old app created during the deploy window appears in the queue (converted on read)", async () => {
      const id = randomUUID();
      await db.query(
        `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
         VALUES ($1, $2, $3, $4::jsonb, 100, 5, 10, 115, 'pending')`,
        [
          id,
          BIZ_A,
          TABLES[2],
          JSON.stringify([
            {
              line_id: "line-1700000000000-abc12345",
              menu_item_id: MOMO,
              size_id: MOMO_R,
              item_name: "Pork Momo",
              size_name: "Regular",
              unit_price: 100,
              quantity: 1,
              subtotal: 100,
              status: "pending",
            },
          ]),
        ],
      );
      const kitchen = await service.readStationQueue(BIZ_A, "kitchen");
      expect(kitchen.map((t) => t.order_id)).toEqual([id]);
      expect(kitchen[0].lines[0]).toMatchObject({ item_name: "Pork Momo", status: "pending" });
    });
  });

  describe("the To serve list (plan 9.2)", () => {
    const toReady = async (orderId: string, station: "kitchen" | "bar") => {
      for (const to of ["preparing", "ready"] as const) {
        const moved = await service.advanceStationTicket({
          businessId: BIZ_A,
          orderId,
          role: "restaurant-owner",
          station,
          to,
        });
        if (!moved.ok) throw new Error(moved.error);
      }
    };

    it("lists ready lines of both stations per table, Served moves them all, Undo brings them back", async () => {
      await separateBar(true);
      const order = await placed([line(MOMO, MOMO_R, "Pork Momo"), line(BEER, BEER_R, "Red Panda")]);
      await toReady(order.id, "kitchen");
      expect(await service.readReadyLines(BIZ_A)).toHaveLength(1); // kitchen ready, bar still pending
      await toReady(order.id, "bar");

      const ready = await service.readReadyLines(BIZ_A);
      expect(ready).toHaveLength(1);
      expect(ready[0].table_number).toBe("T1");
      expect(ready[0].lines.map((l) => l.station).sort()).toEqual(["bar", "kitchen"]);
      // "Ready 3 min ago" counts from the newest ready line, and a queue line carries its own times
      expect(Date.parse(ready[0].ready_at)).toBeGreaterThan(Date.now() - 60_000);
      const kitchenQueue = await service.readStationQueue(BIZ_A, "kitchen");
      expect(Number.isNaN(Date.parse(kitchenQueue[0].lines[0].placed_at))).toBe(false);
      expect(kitchenQueue[0].lines[0].ready_at).not.toBeNull();

      const served = await service.serveReadyLines({
        businessId: BIZ_A,
        orderId: order.id,
        role: "waiter",
      });
      if (!served.ok) throw new Error(served.error);
      expect(served.movedLineIds).toHaveLength(2);
      expect(await service.readReadyLines(BIZ_A)).toHaveLength(0);
      expect(served.order.items.every((i: { status: string }) => i.status === "served")).toBe(true);

      const again = await service.serveReadyLines({ businessId: BIZ_A, orderId: order.id, role: "waiter" });
      expect(again).toMatchObject({ ok: false, error: "Already done" });

      const undone = await service.unserveLines({ audit: ownerAudit(),
        businessId: BIZ_A,
        orderId: order.id,
        role: "waiter",
        lineIds: served.movedLineIds,
      });
      expect(undone.ok).toBe(true);
      const serveUndone = (await db.query(`SELECT * FROM public.audit_log WHERE action = 'order.serve.undo' AND target_id = $1`, [order.id])).rows;
      expect(serveUndone).toHaveLength(1);
      expect(serveUndone[0]).toMatchObject({ actor_id: USER_A, business_id: BIZ_A });
      const back = await service.readReadyLines(BIZ_A);
      expect(back).toHaveLength(1);
      expect(back[0].lines).toHaveLength(2);
      const servedAt = (
        await db.query(`SELECT served_at FROM public.order_items WHERE order_id = $1`, [order.id])
      ).rows;
      expect(servedAt.every((r) => r.served_at === null)).toBe(true);
    });
  });

  describe("what the owner's views read first", () => {
    it("a ready line of an order the old app wrote during the deploy window appears in To serve", async () => {
      const id = randomUUID();
      await db.query(
        `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status)
         VALUES ($1, $2, $3, $4::jsonb, 100, 5, 10, 115, 'pending')`,
        [
          id,
          BIZ_A,
          TABLES[2],
          JSON.stringify([
            {
              line_id: "line-1700000000000-abc12345",
              menu_item_id: MOMO,
              size_id: MOMO_R,
              item_name: "Pork Momo",
              size_name: "Regular",
              unit_price: 100,
              quantity: 1,
              subtotal: 100,
              status: "ready",
            },
          ]),
        ],
      );
      const ready = await service.readReadyLines(BIZ_A);
      expect(ready.map((t) => t.order_id)).toEqual([id]);
      expect(ready[0].lines[0]).toMatchObject({ item_name: "Pork Momo", station: "kitchen" });
    });

    it("counts tickets waiting and open per station, and says whether the bar exists", async () => {
      expect(await service.readStationCounts(BIZ_A)).toEqual({
        separate_bar: false,
        kitchen: { new: 0, open: 0 },
        bar: { new: 0, open: 0 },
      });

      await separateBar(true);
      const first = await placed([line(MOMO, MOMO_R, "Pork Momo"), line(BEER, BEER_R, "Red Panda")], TABLES[0]);
      await placed([line(BEER, BEER_R, "Red Panda")], TABLES[1]);
      // The first table's bar line is started: still open at the bar, no longer waiting there.
      const started = await service.advanceStationTicket({
        businessId: BIZ_A,
        orderId: first.id,
        role: "bar",
        station: "bar",
        to: "preparing",
      });
      if (!started.ok) throw new Error(started.error);

      expect(await service.readStationCounts(BIZ_A)).toEqual({
        separate_bar: true,
        kitchen: { new: 1, open: 1 },
        bar: { new: 1, open: 2 },
      });

      // Turning the bar off keeps its open tickets visible: lines keep the station they were placed with.
      await separateBar(false);
      expect(await service.readStationCounts(BIZ_A)).toMatchObject({
        separate_bar: false,
        bar: { new: 1, open: 2 },
      });
    });
  });

  describe("the migrations", () => {
    it("015 and 016 are safe to run again", async () => {
      for (const file of ["015_business_settings.sql", "016_menu_stations.sql"]) {
        await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
      }
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM public.business_settings`);
      expect(rows[0].n).toBe(2);
    });
  });

  // #100 (F15): an owner's write-off cancels the table's dishes; the station that was making them is told, instead of
  // finding them gone. Only that station's dishes, only a write-off, only for a while. What each dish was doing is
  // read from its cancel reason (set when the write-off ran), not from status columns that keep old values.
  describe("dishes cancelled by a write-off, as the station sees them", () => {
    // the real write-off, as the owner's Cancel-and-write-off runs it
    const writeOff = async (tableId = TABLES[0]) => {
      const { withTransaction } = await import("@/lib/db");
      // the table's one unpaid bill (Reset wipes the group's bill, plan next-party 6.1)
      const bill = await db.query(`SELECT id FROM public.orders WHERE table_id = $1 AND payment_status = 'pending'`, [tableId]);
      return withTransaction((client) => service.cancelBillLines(client, { businessId: BIZ_A, orderId: bill.rows[0].id, reason: "table_reset", cancelledBy: USER_A }));
    };
    const setStatus = async (orderId: string, menuItemId: string, sizeId: string, status: string, lineId?: string) => {
      const r = await service.setLineStatus({ businessId: BIZ_A, orderId, role: "restaurant-owner", lineId, menuItemId, sizeId, status });
      if (!r.ok) throw new Error(r.error);
    };
    const reasons = async (orderId: string) =>
      (await db.query(`SELECT cancel_reason FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [orderId])).rows.map((r) => r.cancel_reason);

    it("lists the table's dishes for the station that makes them, and says which were already being made", async () => {
      await separateBar(true);
      const order = await placed([line(MOMO, MOMO_R, "Pork Momo", 2), line(BEER, BEER_R, "Red Panda", 1)], TABLES[0]);
      await setStatus(order.id, MOMO, MOMO_R, "preparing");
      await writeOff();
      const kitchen = await service.readStationCancellations(BIZ_A, "kitchen");
      expect(kitchen).toHaveLength(1);
      expect(kitchen[0]).toMatchObject({ order_id: order.id, table_number: "T1" });
      expect(kitchen[0].lines).toEqual([expect.objectContaining({ item_name: "Pork Momo", quantity: 2, started: true })]);
      const bar = await service.readStationCancellations(BIZ_A, "bar");
      expect(bar[0].lines).toEqual([expect.objectContaining({ item_name: "Red Panda", quantity: 1, started: false })]);
    });

    // Review of #106 (P2): a dish moved back from Served by the owner keeps its served_at, so the timestamp cannot
    // say it is served. It was Ready when the write-off ran, so the kitchen must be told.
    it("tells the kitchen about a dish that was served, then put back to Ready, then written off", async () => {
      const order = await placed([line(MOMO, MOMO_R, "Pork Momo", 2)], TABLES[0]);
      await setStatus(order.id, MOMO, MOMO_R, "served");
      await setStatus(order.id, MOMO, MOMO_R, "ready");
      expect((await service.readStationQueue(BIZ_A, "kitchen"))[0].lines[0].status).toBe("ready"); // it is on the Ready column
      // the stale timestamp is really still there: the old check ("served_at IS NULL") would have hidden it
      expect((await db.query(`SELECT served_at FROM public.order_items WHERE order_id = $1`, [order.id])).rows[0].served_at).not.toBeNull();
      await writeOff();
      const notice = await service.readStationCancellations(BIZ_A, "kitchen");
      expect(notice).toHaveLength(1);
      expect(notice[0].lines).toEqual([expect.objectContaining({ item_name: "Pork Momo", quantity: 2, started: true })]);
    });

    it("keeps the state each dish was in when it was cancelled: not started, started, served", async () => {
      const order = await placed([line(MOMO, MOMO_R, "Pork Momo", 1), line(MOMO, MOMO_R, "Pork Momo", 2), line(MOMO, MOMO_R, "Pork Momo", 3)], TABLES[0]);
      const idOf = async (quantity: number) => (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1 AND quantity = $2`, [order.id, quantity])).rows[0].id as string;
      await setStatus(order.id, MOMO, MOMO_R, "preparing", await idOf(2));
      await setStatus(order.id, MOMO, MOMO_R, "served", await idOf(3));
      await writeOff();
      expect(await reasons(order.id)).toEqual(["table_reset", "table_reset_started", "table_reset_served"]);
      // the served one is not listed; the other two are, and only the one being made says so
      const lines = (await service.readStationCancellations(BIZ_A, "kitchen"))[0].lines;
      expect(lines.map((l) => [l.quantity, l.started]).sort()).toEqual([[1, false], [2, true]]);
    });

    it("leaves out a served dish, a dish cancelled for another reason, an old write-off and another restaurant", async () => {
      const order = await placed([line(MOMO, MOMO_R, "Pork Momo", 1), line(MOMO, MOMO_R, "Pork Momo", 3)], TABLES[0]);
      const served = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1 AND quantity = 1`, [order.id])).rows[0].id as string;
      await setStatus(order.id, MOMO, MOMO_R, "served", served);
      await writeOff();
      // the served one is not listed; the 3 portions that were still in play are
      expect((await service.readStationCancellations(BIZ_A, "kitchen"))[0].lines.map((l) => l.quantity)).toEqual([3]);
      // not for another restaurant
      expect(await service.readStationCancellations(BIZ_B, "kitchen")).toEqual([]);
      // not once the notice window has passed
      await db.query(`UPDATE public.order_items SET cancelled_at = now() - make_interval(mins => $1)`, [service.CANCELLATION_NOTICE_MINUTES + 1]);
      expect(await service.readStationCancellations(BIZ_A, "kitchen")).toEqual([]);
      // not a dish the owner cancelled one by one
      await db.query(`UPDATE public.order_items SET cancelled_at = now(), cancel_reason = 'owner'`);
      expect(await service.readStationCancellations(BIZ_A, "kitchen")).toEqual([]);
    });

    it("is empty when nothing was written off", async () => {
      await placed([line(MOMO, MOMO_R, "Pork Momo", 1)], TABLES[0]);
      expect(await service.readStationCancellations(BIZ_A, "kitchen")).toEqual([]);
    });

    // The owner's "Write off this bill" (Orders -> Tables) cancels no line: the dishes stay as they were and the bill ends,
    // which hides it from the stations. The cook must still be told, or the card just vanishes while the dish is on the stove.
    describe("a bill written off with Write off this bill", () => {
      const writeOffBill = async (orderId: string) => {
        const { writeOffTab } = await import("@/lib/sessions/tab");
        const r = await writeOffTab({ audit: ownerAudit(), businessId: BIZ_A, userId: USER_A, orderId, note: "walked out" });
        if (!r.ok) throw new Error(r.reason);
      };

      it("tells the station which dishes to stop (being made) and which just left the queue (not started)", async () => {
        const order = await placed([line(MOMO, MOMO_R, "Pork Momo", 2), line(MOMO, MOMO_R, "Pork Momo", 1)], TABLES[0]);
        const first = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1 AND quantity = 2`, [order.id])).rows[0].id as string;
        await setStatus(order.id, MOMO, MOMO_R, "preparing", first);
        await writeOffBill(order.id);
        // nothing was cancelled by the write-off: the lines are as they were
        expect(await reasons(order.id)).toEqual([null, null]);
        const notice = await service.readStationCancellations(BIZ_A, "kitchen");
        expect(notice).toHaveLength(1);
        expect(notice[0]).toMatchObject({ order_id: order.id, table_number: "T1" });
        expect(notice[0].lines.map((l) => [l.quantity, l.started]).sort()).toEqual([[1, false], [2, true]]);
      });

      it("leaves out a served dish, a bill the guests paid, an empty bill, an old write-off and another restaurant", async () => {
        const order = await placed([line(MOMO, MOMO_R, "Pork Momo", 1), line(MOMO, MOMO_R, "Pork Momo", 3)], TABLES[0]);
        const served = (await db.query(`SELECT id FROM public.order_items WHERE order_id = $1 AND quantity = 1`, [order.id])).rows[0].id as string;
        await setStatus(order.id, MOMO, MOMO_R, "served", served);
        await writeOffBill(order.id);
        expect((await service.readStationCancellations(BIZ_A, "kitchen"))[0].lines.map((l) => l.quantity)).toEqual([3]);
        expect(await service.readStationCancellations(BIZ_B, "kitchen")).toEqual([]);
        // only for the notice window
        await db.query(`UPDATE public.orders SET written_off_at = now() - make_interval(mins => $1) WHERE id = $2`, [service.CANCELLATION_NOTICE_MINUTES + 1, order.id]);
        expect(await service.readStationCancellations(BIZ_A, "kitchen")).toEqual([]);
        // a bill that was paid (not written off) tells the kitchen nothing
        await db.query(`UPDATE public.orders SET payment_status = 'completed', written_off_at = NULL, write_off_reason = NULL WHERE id = $1`, [order.id]);
        expect(await service.readStationCancellations(BIZ_A, "kitchen")).toEqual([]);
      });

      it("does not list a table twice when its dishes were cancelled and the then-empty bill was cleared", async () => {
        const order = await placed([line(MOMO, MOMO_R, "Pork Momo", 1), line(MOMO, MOMO_R, "Pork Momo", 2)], TABLES[0]);
        await writeOff(); // Reset / Cancel order: the lines are cancelled
        await writeOffBill(order.id); // nothing live is left: cleared as 'empty', which tells the kitchen nothing more
        const notice = await service.readStationCancellations(BIZ_A, "kitchen");
        expect(notice).toHaveLength(1);
        expect(notice[0].lines.map((l) => l.quantity).sort()).toEqual([1, 2]);
      });
    });
  });
});
