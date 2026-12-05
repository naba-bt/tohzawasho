import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Order lines against a REAL Postgres: the rules that matter here (row locks, unique indexes, the
// composite foreign keys, the conversion of old JSON orders) live in SQL and a fake would prove
// nothing. The test creates its own empty database, applies db/local/*.sql to it (without the dev
// seed), and drops it afterwards.
//
// It runs only when TEST_DATABASE_ADMIN_URL points at a Postgres server it may create databases on.
// `npm run test:db` starts a throwaway Docker container for that and removes it again, so nothing
// touches the dev database. Without the variable the whole file is skipped.

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

type Service = typeof import("@/lib/orders/service");

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const TABLES = ["t1", "t2", "t3", "t4"].map((_, i) => `33333333-0000-0000-0000-00000000000${i + 1}`);
const TABLE_B = "33333333-0000-0000-0000-0000000000b1";

suite("order lines (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let service: Service;
  // Every edit is recorded in its own transaction (plan 5.2), so every edit needs to say who made it.
  type EditInput = Omit<Parameters<Service["editStaffOrder"]>[0], "audit">;
  const editOrder = (input: EditInput) =>
    service.editStaffOrder({
      ...input,
      audit: { actorId: input.userId, actorRole: "restaurant-owner", actorLabel: "owner", businessId: input.businessId, requestId: null, ip: null, userAgent: null },
    });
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

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.order_items, public.order_submissions, public.payments, public.orders,
                public.restaurant_tables, public.business_information, public.user_profiles, public.users CASCADE`,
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
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, 'B1')`, [
      TABLE_B,
      BIZ_B,
    ]);
  });

  // ---- helpers ------------------------------------------------------------------------------
  const MOMO = "44444444-0000-0000-0000-000000000001";
  const MOMO_R = "55555555-0000-0000-0000-000000000001";
  const TEA = "44444444-0000-0000-0000-000000000003";
  const TEA_R = "55555555-0000-0000-0000-000000000003";
  const SOUP = "44444444-0000-0000-0000-000000000004";
  const SOUP_R = "55555555-0000-0000-0000-000000000004";

  const snap = (menu_item_id: string, size_id: string, unit_price: number, item_name: string) => ({
    menu_item_id,
    size_id,
    item_name,
    size_name: "Regular",
    unit_price,
  });
  const momo = (quantity = 1) => ({ ...snap(MOMO, MOMO_R, 100, "Pork Momo"), quantity });
  const tea = (quantity = 1) => ({ ...snap(TEA, TEA_R, 50, "Suja"), quantity });

  async function place(over: Partial<Parameters<Service["placeStaffOrder"]>[0]> = {}) {
    return service.placeStaffOrder({
      businessId: BIZ_A,
      userId: USER_A,
      tableId: TABLES[0],
      lines: [momo(2), tea(1)],
      specialNote: null,
      gstRate: 5,
      serviceChargeRate: 10,
      clientRequestId: `req-${randomUUID()}`,
      ...over,
    });
  }

  async function placed(over: Partial<Parameters<Service["placeStaffOrder"]>[0]> = {}) {
    const result = await place(over);
    if (!result.ok) throw new Error(`place failed: ${result.error}`);
    return result.order;
  }

  const rows = async (orderId: string) =>
    (
      await db.query(
        `SELECT id, menu_item_id, quantity, status, unit_price, subtotal, note, ready_at, preparing_started_at
           FROM public.order_items WHERE order_id = $1 ORDER BY seq`,
        [orderId],
      )
    ).rows;

  const orderRow = async (orderId: string) =>
    (await db.query(`SELECT * FROM public.orders WHERE id = $1`, [orderId])).rows[0];

  // ---- placing an order ---------------------------------------------------------------------
  describe("placing an order", () => {
    it("writes the order, one submission and the line rows, and derives the JSON and totals from them", async () => {
      const order = await placed();

      const lines = await rows(order.id);
      expect(lines.map((l) => [l.menu_item_id, Number(l.quantity), l.status])).toEqual([
        [MOMO, 2, "pending"],
        [TEA, 1, "pending"],
      ]);
      // 2 x 100 + 1 x 50 = 250, + 5% + 10%
      expect(Number(order.subtotal)).toBe(250);
      expect(Number(order.total)).toBeCloseTo(287.5, 5);
      expect(order.payment_status).toBe("pending");

      const stored = await orderRow(order.id);
      expect(stored.items).toHaveLength(2);
      expect(stored.items[0]).toMatchObject({
        line_id: lines[0].id,
        menu_item_id: MOMO,
        item_name: "Pork Momo",
        unit_price: 100,
        quantity: 2,
        subtotal: 200,
        status: "pending",
      });
      expect(stored.items[0]).not.toHaveProperty("note");

      const submissions = await db.query(`SELECT source, status FROM public.order_submissions WHERE order_id = $1`, [
        order.id,
      ]);
      expect(submissions.rows).toEqual([{ source: "staff", status: "accepted" }]);
    });

    it("stores a per-line note on the row and in the JSON", async () => {
      const order = await placed({ lines: [{ ...momo(1), note: "no chilli" }] });

      expect((await rows(order.id))[0].note).toBe("no chilli");
      expect((await orderRow(order.id)).items[0].note).toBe("no chilli");
    });

    it("refuses a second open order on the same table with a plain message", async () => {
      await placed();

      const second = await place();

      expect(second).toMatchObject({ ok: false, code: "conflict" });
      expect(!second.ok && second.error).toBe("This table already has an active order. Use edit instead.");
      expect((await db.query(`SELECT count(*)::int AS n FROM public.orders`)).rows[0].n).toBe(1);
    });

    it("returns the first order when the same request is sent again, and creates nothing new", async () => {
      const key = "retry-key-0001";
      const first = await place({ clientRequestId: key });
      const again = await place({ clientRequestId: key });

      expect(first.ok && again.ok).toBe(true);
      if (!first.ok || !again.ok) return;
      expect(again.replayed).toBe(true);
      expect(again.order.id).toBe(first.order.id);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.orders`)).rows[0].n).toBe(1);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.order_items`)).rows[0].n).toBe(2);
    });

    it("refuses the same request key with a different order", async () => {
      const key = "retry-key-0002";
      await place({ clientRequestId: key });

      const different = await place({ clientRequestId: key, lines: [momo(5)] });

      expect(different).toMatchObject({ ok: false, code: "key_reused" });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.orders`)).rows[0].n).toBe(1);
    });

    it("keeps request keys apart: another staff user and another restaurant may use the same key", async () => {
      const key = "shared-key-0003";
      expect((await place({ clientRequestId: key })).ok).toBe(true);
      // Same user, other table: this is a repeat of the key, so it is refused as a different order.
      expect(await place({ clientRequestId: key, tableId: TABLES[1] })).toMatchObject({ code: "key_reused" });

      const other = await service.placeStaffOrder({
        businessId: BIZ_B,
        userId: USER_B,
        tableId: TABLE_B,
        lines: [momo(1)],
        specialNote: null,
        gstRate: 0,
        serviceChargeRate: 0,
        clientRequestId: key,
      });
      expect(other.ok).toBe(true);
    });

    it("two simultaneous placements for one table: exactly one wins", async () => {
      const results = await Promise.all([place(), place(), place(), place()]);

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.orders`)).rows[0].n).toBe(1);
      // The losers left no half-written lines or submissions behind.
      expect((await db.query(`SELECT count(*)::int AS n FROM public.order_items`)).rows[0].n).toBe(2);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.order_submissions`)).rows[0].n).toBe(1);
    });
  });

  // ---- the lost update this phase exists to fix ---------------------------------------------
  describe("simultaneous changes to one order", () => {
    it("a status change and an edit made at the same moment both survive (F11)", async () => {
      for (let round = 0; round < 15; round++) {
        const order = await placed({ tableId: TABLES[round % TABLES.length], lines: [momo(1)] });
        const [momoLine] = await rows(order.id);

        const [status, edit] = await Promise.all([
          service.setLineStatus({
            businessId: BIZ_A,
            orderId: order.id,
            role: "kitchen",
            lineId: momoLine.id,
            menuItemId: MOMO,
            sizeId: MOMO_R,
            status: "preparing",
          }),
          editOrder({
            businessId: BIZ_A,
            userId: USER_A,
            orderId: order.id,
            requested: [
              { menu_item_id: MOMO, size_id: MOMO_R, quantity: 2 },
              { menu_item_id: TEA, size_id: TEA_R, quantity: 1 },
            ],
            snapshots: new Map([
              [service.lineKey(MOMO, MOMO_R), snap(MOMO, MOMO_R, 100, "Pork Momo")],
              [service.lineKey(TEA, TEA_R), snap(TEA, TEA_R, 50, "Suja")],
            ]),
            verifiedDemandKeys: new Set([service.lineKey(MOMO, MOMO_R), service.lineKey(TEA, TEA_R)]),
            rates: { gstRate: 5, serviceChargeRate: 10 },
          }),
        ]);

        // Whichever ran second saw the other's result: either the edit came first and the status
        // change then found the line, or the line was already preparing when the edit planned.
        expect(status.ok).toBe(true);
        expect(edit.ok).toBe(true);

        const final = await rows(order.id);
        const live = final.filter((l) => l.status !== "cancelled");
        // The kitchen's "preparing" was not overwritten by the edit, and the edit's tea was not lost.
        expect(live.some((l) => l.menu_item_id === MOMO && l.status === "preparing")).toBe(true);
        expect(live.some((l) => l.menu_item_id === TEA)).toBe(true);
        // One momo is already being cooked; the edit asked for 2 in all, so exactly 2 are on the bill.
        expect(live.filter((l) => l.menu_item_id === MOMO).reduce((n, l) => n + Number(l.quantity), 0)).toBe(2);

        // The derived JSON and totals agree with the rows.
        const stored = await orderRow(order.id);
        expect(stored.items).toHaveLength(live.length);
        const subtotal = live.reduce((sum, l) => sum + Number(l.subtotal), 0);
        expect(Number(stored.subtotal)).toBe(subtotal);
        expect(Number(stored.total)).toBeCloseTo(subtotal * 1.15, 5);
        expect(stored.items.find((l: { status: string }) => l.status === "preparing")).toBeTruthy();

        // Free the table for the next round.
        await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [order.id]);
      }
    });

    it("status changes to different lines of one order made together are all kept", async () => {
      const order = await placed({ lines: [momo(1), tea(1), { ...snap(SOUP, SOUP_R, 80, "Thukpa"), quantity: 1 }] });
      const lines = await rows(order.id);

      const results = await Promise.all(
        lines.map((l, i) =>
          service.setLineStatus({
            businessId: BIZ_A,
            orderId: order.id,
            role: "restaurant-owner",
            lineId: l.id,
            menuItemId: l.menu_item_id,
            sizeId: [MOMO_R, TEA_R, SOUP_R][i],
            status: i === 0 ? "preparing" : "ready",
          }),
        ),
      );

      expect(results.every((r) => r.ok)).toBe(true);
      const stored = await orderRow(order.id);
      expect(stored.items.map((l: { status: string }) => l.status).sort()).toEqual(["preparing", "ready", "ready"]);
    });

    it("an edit is refused, not half applied, when it would shrink a line that is already cooking", async () => {
      const order = await placed({ lines: [momo(2)] });
      const [line] = await rows(order.id);
      await service.setLineStatus({
        businessId: BIZ_A,
        orderId: order.id,
        role: "kitchen",
        lineId: line.id,
        menuItemId: MOMO,
        sizeId: MOMO_R,
        status: "preparing",
      });

      const result = await editOrder({
        businessId: BIZ_A,
        userId: USER_A,
        orderId: order.id,
        requested: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }],
        snapshots: new Map(),
        verifiedDemandKeys: new Set(),
        rates: { gstRate: 5, serviceChargeRate: 10 },
      });

      expect(result).toMatchObject({
        ok: false,
        error: "Cannot remove items that are already preparing, ready, or served.",
      });
      const after = await rows(order.id);
      expect(after.map((l) => [Number(l.quantity), l.status])).toEqual([[2, "preparing"]]);
    });
  });

  // ---- editing ------------------------------------------------------------------------------
  describe("editing a pending order", () => {
    it("cancels removed pending lines (kept as history), drops them from the bill and the JSON", async () => {
      const order = await placed({ lines: [momo(2), tea(1)] });

      const result = await editOrder({
        businessId: BIZ_A,
        userId: USER_A,
        orderId: order.id,
        requested: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }],
        snapshots: new Map([[service.lineKey(MOMO, MOMO_R), snap(MOMO, MOMO_R, 100, "Pork Momo")]]),
        verifiedDemandKeys: new Set(),
        rates: { gstRate: 5, serviceChargeRate: 10 },
      });

      expect(result.ok).toBe(true);
      const all = await rows(order.id);
      expect(all.map((l) => [l.menu_item_id, Number(l.quantity), l.status])).toEqual([
        [MOMO, 1, "pending"],
        [TEA, 1, "cancelled"],
      ]);
      const stored = await orderRow(order.id);
      expect(stored.items).toHaveLength(1);
      expect(Number(stored.subtotal)).toBe(100);
      expect(Number(stored.total)).toBeCloseTo(115, 5);
      // the edit is in the activity log, written with it: what came off and the bill before and after
      const logged = (await db.query(`SELECT * FROM public.audit_log WHERE action = 'order.update' AND target_id = $1`, [order.id])).rows;
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ actor_id: USER_A, business_id: BIZ_A, target_type: "order" });
      // one momo off the two, and the tea gone
      expect(logged[0].changes).toMatchObject({ lines_added: 0, lines_removed: 2 });
      expect(logged[0].changes.total.to).toBeCloseTo(115, 5);
      expect(logged[0].changes.total.from).toBeGreaterThan(logged[0].changes.total.to);
      expect(logged[0].detail.removed).toEqual(["1 × Pork Momo (Regular)", "1 × Suja (Regular)"]);
      expect(logged[0].detail.added).toEqual([]);
    });

    it("an edit that cannot be recorded is not made, and a note-only edit is not an event", async () => {
      const order = await placed({ lines: [momo(2), tea(1)] });
      const input = {
        businessId: BIZ_A,
        userId: USER_A,
        orderId: order.id,
        requested: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 }],
        snapshots: new Map([[service.lineKey(MOMO, MOMO_R), snap(MOMO, MOMO_R, 100, "Pork Momo")]]),
        verifiedDemandKeys: new Set<string>(),
        rates: { gstRate: 5, serviceChargeRate: 10 },
      };
      await expect(
        service.editStaffOrder({ ...input, audit: { actorId: "not-a-uuid", actorRole: "restaurant-owner", actorLabel: null, businessId: BIZ_A, requestId: null, ip: null, userAgent: null } }),
      ).rejects.toThrow(/refused/);
      expect((await rows(order.id)).map((l) => [Number(l.quantity), l.status])).toEqual([[2, "pending"], [1, "pending"]]);

      const mark = (await db.query(`SELECT coalesce(max(id), 0)::int AS id FROM public.audit_log`)).rows[0].id as number;
      expect((await editOrder({ businessId: BIZ_A, userId: USER_A, orderId: order.id, specialNote: "no chilli" })).ok).toBe(true);
      expect((await db.query(`SELECT 1 FROM public.audit_log WHERE action = 'order.update' AND id > $1`, [mark])).rowCount).toBe(0);
    });

    it("refuses extra demand the caller did not check, when the order changed after it looked", async () => {
      const order = await placed({ lines: [momo(1)] });

      const result = await editOrder({
        businessId: BIZ_A,
        userId: USER_A,
        orderId: order.id,
        requested: [
          { menu_item_id: MOMO, size_id: MOMO_R, quantity: 1 },
          { menu_item_id: TEA, size_id: TEA_R, quantity: 1 },
        ],
        snapshots: new Map([[service.lineKey(TEA, TEA_R), snap(TEA, TEA_R, 50, "Suja")]]),
        verifiedDemandKeys: new Set(), // the sold-out check never covered tea
        rates: { gstRate: 5, serviceChargeRate: 10 },
      });

      expect(result).toMatchObject({ ok: false, code: "conflict" });
      expect(await rows(order.id)).toHaveLength(1);
    });

    it("a note-only edit changes the note and keeps the rates the order already had", async () => {
      const order = await placed({ gstRate: 3, serviceChargeRate: 4 });

      const result = await editOrder({
        businessId: BIZ_A,
        userId: USER_A,
        orderId: order.id,
        specialNote: "no chilli",
      });

      expect(result.ok).toBe(true);
      const stored = await orderRow(order.id);
      expect(stored.special_note).toBe("no chilli");
      expect(Number(stored.gst_rate)).toBe(3);
      expect(Number(stored.service_charge_rate)).toBe(4);
    });

    it("refuses to change a paid order and an order of another restaurant", async () => {
      const order = await placed();

      const other = await editOrder({
        businessId: BIZ_B,
        userId: USER_B,
        orderId: order.id,
        specialNote: "hijack",
      });
      expect(other).toMatchObject({ ok: false, code: "not_found" });

      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [order.id]);
      const paid = await editOrder({
        businessId: BIZ_A,
        userId: USER_A,
        orderId: order.id,
        specialNote: "late",
      });
      expect(paid).toMatchObject({ ok: false, code: "not_pending", error: "Cannot update a completed order" });
      expect((await orderRow(order.id)).special_note).toBeNull();
    });
    it("keeps two portions of one dish with different notes when an edit leaves the quantity alone", async () => {
      const order = await placed({ lines: [{ ...momo(1), note: "no onions" }, { ...momo(1), note: "no chilli" }] });
      const edit = (quantity: number) =>
        editOrder({
          businessId: BIZ_A,
          userId: USER_A,
          orderId: order.id,
          requested: [{ menu_item_id: MOMO, size_id: MOMO_R, quantity }],
          snapshots: new Map([[service.lineKey(MOMO, MOMO_R), snap(MOMO, MOMO_R, 100, "Pork Momo")]]),
          verifiedDemandKeys: new Set([service.lineKey(MOMO, MOMO_R)]),
          rates: { gstRate: 5, serviceChargeRate: 10 },
        });
      const live = async () =>
        (await rows(order.id)).filter((l) => l.status !== "cancelled").map((l) => [l.note, Number(l.quantity)]);

      expect((await edit(2)).ok).toBe(true);
      expect(await live()).toEqual([["no onions", 1], ["no chilli", 1]]);
      expect((await orderRow(order.id)).items.map((l: { note?: string }) => l.note)).toEqual(["no onions", "no chilli"]);

      // One fewer: the newest line goes, the older instruction stays.
      expect((await edit(1)).ok).toBe(true);
      expect(await live()).toEqual([["no onions", 1]]);

      // One more: a new line without a note, the existing instruction untouched.
      expect((await edit(2)).ok).toBe(true);
      expect(await live()).toEqual([["no onions", 1], [null, 1]]);
    });
  });

  // ---- status changes -----------------------------------------------------------------------
  describe("changing a line's status", () => {
    it("records the time of each step on the row and in the JSON", async () => {
      const order = await placed({ lines: [momo(1)] });
      const [line] = await rows(order.id);
      const step = (status: string, role: "kitchen" | "restaurant-owner" = "kitchen") =>
        service.setLineStatus({
          businessId: BIZ_A,
          orderId: order.id,
          role,
          lineId: line.id,
          menuItemId: MOMO,
          sizeId: MOMO_R,
          status,
        });

      expect((await step("preparing")).ok).toBe(true);
      expect((await step("ready")).ok).toBe(true);
      expect((await step("served", "restaurant-owner")).ok).toBe(true);

      const [after] = await rows(order.id);
      expect(after.status).toBe("served");
      expect(after.preparing_started_at).toBeTruthy();
      expect(after.ready_at).toBeTruthy();
      const stored = await orderRow(order.id);
      expect(stored.items[0]).toMatchObject({ status: "served" });
      expect(stored.items[0].preparing_started_at).toBeTruthy();
      expect(stored.items[0].ready_at).toBeTruthy();
      expect(stored.items[0].served_at).toBeTruthy();
    });

    it("applies the role rule and changes nothing when it refuses", async () => {
      const order = await placed({ lines: [momo(1)] });
      const [line] = await rows(order.id);

      const result = await service.setLineStatus({
        businessId: BIZ_A,
        orderId: order.id,
        role: "kitchen",
        lineId: line.id,
        menuItemId: MOMO,
        sizeId: MOMO_R,
        status: "served",
      });

      expect(result).toMatchObject({ ok: false });
      expect((await rows(order.id))[0].status).toBe("pending");
    });

    it("refuses a status the system does not know and an order that is already paid", async () => {
      const order = await placed({ lines: [momo(1)] });
      const [line] = await rows(order.id);
      const base = { businessId: BIZ_A, orderId: order.id, role: "restaurant-owner" as const, lineId: line.id, menuItemId: MOMO, sizeId: MOMO_R };

      expect(await service.setLineStatus({ ...base, status: "burnt" })).toMatchObject({ ok: false });

      await db.query(`UPDATE public.orders SET payment_status = 'completed' WHERE id = $1`, [order.id]);
      expect(await service.setLineStatus({ ...base, status: "preparing" })).toMatchObject({
        ok: false,
        error: "Cannot update item status on a completed order",
      });
    });
  });

  // ---- the database itself ------------------------------------------------------------------
  describe("the schema", () => {
    it("will not let a line point at another restaurant's order (composite foreign key)", async () => {
      const order = await placed();
      const submission = (await db.query(`SELECT id FROM public.order_submissions WHERE order_id = $1`, [order.id])).rows[0];

      await expect(
        db.query(
          `INSERT INTO public.order_items (business_id, order_id, submission_id, menu_item_id, size_id, item_name, size_name, unit_price, quantity, status)
           VALUES ($1, $2, $3, $4, $5, 'x', 'x', 1, 1, 'pending')`,
          [BIZ_B, order.id, submission.id, MOMO, MOMO_R],
        ),
      ).rejects.toMatchObject({ code: "23503" });
    });

    it("refuses a note over 200 characters and a quantity of zero", async () => {
      const order = await placed();
      const submission = (await db.query(`SELECT id FROM public.order_submissions WHERE order_id = $1`, [order.id])).rows[0];
      const insert = (quantity: number, note: string | null) =>
        db.query(
          `INSERT INTO public.order_items (business_id, order_id, submission_id, menu_item_id, size_id, item_name, size_name, unit_price, quantity, note, status)
           VALUES ($1, $2, $3, $4, $5, 'x', 'x', 1, $6, $7, 'pending')`,
          [BIZ_A, order.id, submission.id, MOMO, MOMO_R, quantity, note],
        );

      await expect(insert(0, null)).rejects.toMatchObject({ code: "23514" });
      await expect(insert(1, "a".repeat(201))).rejects.toMatchObject({ code: "23514" });
    });
  });

  // ---- converting existing orders (migration 013 and the cutover importer) ------------------
  describe("converting orders that only have JSON lines", () => {
    const legacyOrder = async (tableId: string, items: unknown[], extra: Record<string, unknown> = {}) => {
      const id = randomUUID();
      const subtotal = (items as Array<{ unit_price: number; quantity: number }>).reduce(
        (s, i) => s + i.unit_price * i.quantity,
        0,
      );
      await db.query(
        `INSERT INTO public.orders (id, business_id, table_id, items, subtotal, gst_rate, service_charge_rate, total, payment_status, created_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, 5, 10, $6, $7, '2026-01-01T10:00:00Z')`,
        [id, BIZ_A, tableId, JSON.stringify(items), subtotal, subtotal * 1.15, extra.payment_status ?? "completed"],
      );
      return id;
    };
    const jsonLine = (over: Record<string, unknown>) => ({
      menu_item_id: MOMO,
      size_id: MOMO_R,
      item_name: "Pork Momo",
      size_name: "Regular",
      unit_price: 100,
      quantity: 1,
      subtotal: 100,
      status: "served",
      ...over,
    });
    const backfill = async () => (await db.query(`SELECT * FROM public.backfill_order_items()`)).rows[0];
    const problems = async () => (await db.query(`SELECT * FROM public.verify_order_items()`)).rows;

    it("gives every line a fresh UUID and keeps the old id, including a missing one and identical lines", async () => {
      const id = await legacyOrder(TABLES[0], [
        jsonLine({ line_id: "line-1700000000000-abc12345", quantity: 2, subtotal: 200 }),
        jsonLine({ line_id: "line-1700000000001-def67890", quantity: 2, subtotal: 200 }), // identical dish, own id
        jsonLine({ menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", unit_price: 50, subtotal: 50 }), // no line_id at all
      ]);

      const result = await backfill();

      expect(result).toEqual({ orders_converted: 1, lines_created: 3, orders_resynced: 0 });
      const lines = (await db.query(`SELECT id, legacy_line_id, quantity, status FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [id])).rows;
      expect(lines.map((l) => l.legacy_line_id)).toEqual([
        "line-1700000000000-abc12345",
        "line-1700000000001-def67890",
        null,
      ]);
      expect(new Set(lines.map((l) => l.id)).size).toBe(3);
      expect(lines.every((l) => /^[0-9a-f-]{36}$/.test(l.id))).toBe(true);
      expect(lines.map((l) => Number(l.quantity))).toEqual([2, 2, 1]);
      expect(await problems()).toEqual([]);
    });

    it("keeps statuses and timestamps, and the order's own stored totals are not touched", async () => {
      const id = await legacyOrder(TABLES[0], [
        jsonLine({ status: "preparing", preparing_started_at: "2026-01-01T10:05:00.000Z" }),
        jsonLine({ status: "served", preparing_started_at: "2026-01-01T10:05:00.000Z", served_at: "2026-01-01T10:20:00.000Z" }),
      ]);
      const before = await orderRow(id);

      await backfill();

      const lines = (await db.query(`SELECT status, preparing_started_at, served_at FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [id])).rows;
      expect(lines.map((l) => l.status)).toEqual(["preparing", "served"]);
      expect(new Date(lines[1].served_at).toISOString()).toBe("2026-01-01T10:20:00.000Z");
      const after = await orderRow(id);
      expect(after.total).toEqual(before.total);
      expect(after.items).toEqual(before.items);
    });

    it("is safe to run again: orders that already have rows are skipped", async () => {
      await legacyOrder(TABLES[0], [jsonLine({})]);
      expect(await backfill()).toEqual({ orders_converted: 1, lines_created: 1, orders_resynced: 0 });

      expect(await backfill()).toEqual({ orders_converted: 0, lines_created: 0, orders_resynced: 0 });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.order_items`)).rows[0].n).toBe(1);
    });

    it("catches orders the previous app version changed after the first conversion when it is run again", async () => {
      await legacyOrder(TABLES[0], [jsonLine({})]);
      await backfill();
      // A new order made by the old app has JSON only.
      await legacyOrder(TABLES[1], [jsonLine({ quantity: 3, subtotal: 300 })]);

      expect(await backfill()).toEqual({ orders_converted: 1, lines_created: 1, orders_resynced: 0 });
    });

    it("stops with a clear message on a line status it does not know instead of guessing", async () => {
      await legacyOrder(TABLES[0], [jsonLine({ status: "cancelled-by-ghost" })]);

      await expect(backfill()).rejects.toThrow(/unknown line status/);
    });

    it("verify reports a changed line count or sum as an error and an old stored-subtotal gap as a warning", async () => {
      const ok = await legacyOrder(TABLES[0], [jsonLine({})]);
      await backfill();
      expect(await problems()).toEqual([]);

      // Damage the conversion: change a quantity so the sum no longer matches the JSON.
      await db.query(`UPDATE public.order_items SET quantity = 5 WHERE order_id = $1`, [ok]);
      expect((await problems()).map((p) => [p.kind, p.problem])).toEqual([["error", "sum of lines differs"]]);
      await db.query(`UPDATE public.order_items SET quantity = 1 WHERE order_id = $1`, [ok]);

      // An order whose stored subtotal never matched its own lines (already so before the conversion).
      await legacyOrder(TABLES[1], [jsonLine({})]);
      await db.query(`UPDATE public.orders SET subtotal = 999 WHERE table_id = $1`, [TABLES[1]]);
      await backfill();
      expect((await problems()).map((p) => p.kind)).toEqual(["warning"]);

      // A lost line.
      await db.query(`DELETE FROM public.order_items WHERE order_id = $1`, [ok]);
      expect((await problems()).some((p) => p.kind === "error" && p.problem === "line count differs")).toBe(true);
    });


    // ---- the previous app version edits an order that was already converted -------------------
    describe("an order the previous app version changed after it was converted", () => {
      // The old app only ever writes the JSON (and the totals). This does the same.
      const legacyWrite = async (orderId: string, items: unknown[], total: number) =>
        db.query(`UPDATE public.orders SET items = $2::jsonb, subtotal = $3, total = $3 * 1.15 WHERE id = $1`, [
          orderId,
          JSON.stringify(items),
          total,
        ]);
      const converted = async () => {
        const order = await placed({ lines: [momo(1)] });
        return order.id as string;
      };
      const currentJson = async (id: string) => (await orderRow(id)).items as Array<Record<string, unknown>>;

      it("a note-only edit through the new service keeps what the old app wrote (quantity, status, total)", async () => {
        const id = await converted();
        const [line] = await currentJson(id);
        // The old app raises the quantity to 3 and marks it ready, total 300.
        await legacyWrite(id, [{ ...line, quantity: 3, subtotal: 300, status: "ready" }], 300);

        const result = await editOrder({ businessId: BIZ_A, userId: USER_A, orderId: id, specialNote: "later note" });

        expect(result.ok).toBe(true);
        const after = await orderRow(id);
        expect(after.items).toHaveLength(1);
        expect(after.items[0]).toMatchObject({ quantity: 3, status: "ready", subtotal: 300 });
        expect(Number(after.subtotal)).toBe(300);
        expect(Number(after.total)).toBeCloseTo(345, 5);
        const live = (await rows(id)).filter((l) => l.status !== "cancelled");
        expect(live.map((l) => [Number(l.quantity), l.status])).toEqual([[3, "ready"]]);
      });

      it("a status change keeps a line the old app added and drops one it removed", async () => {
        const order = await placed({ lines: [momo(1), tea(1)] });
        const [momoJson] = await currentJson(order.id);
        // The old app removes the tea and adds a soup (with its own old-style id).
        await legacyWrite(
          order.id,
          [
            momoJson,
            {
              menu_item_id: SOUP,
              size_id: SOUP_R,
              item_name: "Thukpa",
              size_name: "Regular",
              unit_price: 80,
              quantity: 1,
              subtotal: 80,
              status: "pending",
              line_id: "line-1700000000000-abc12345",
            },
          ],
          180,
        );

        const result = await service.setLineStatus({
          businessId: BIZ_A,
          orderId: order.id,
          role: "restaurant-owner",
          lineId: (momoJson as { line_id: string }).line_id,
          menuItemId: MOMO,
          sizeId: MOMO_R,
          status: "preparing",
        });

        expect(result.ok).toBe(true);
        const stored = await orderRow(order.id);
        expect(
          stored.items.map((l: { menu_item_id: string; status: string }) => `${l.menu_item_id}:${l.status}`).sort(),
        ).toEqual([`${MOMO}:preparing`, `${SOUP}:pending`].sort());
        expect(Number(stored.subtotal)).toBe(180);
        const all = await rows(order.id);
        expect(all.find((l) => l.menu_item_id === TEA)?.status).toBe("cancelled");
        const soup = await db.query(`SELECT legacy_line_id FROM public.order_items WHERE menu_item_id = $1`, [SOUP]);
        expect(soup.rows[0].legacy_line_id).toBe("line-1700000000000-abc12345");
      });

      it("running the backfill again re-syncs it, and a second run finds nothing to do", async () => {
        const id = await converted();
        const [line] = await currentJson(id);
        await legacyWrite(id, [{ ...line, quantity: 2, subtotal: 200 }], 200);

        expect(await backfill()).toEqual({ orders_converted: 0, lines_created: 0, orders_resynced: 1 });
        expect(await problems()).toEqual([]);
        expect(await backfill()).toEqual({ orders_converted: 0, lines_created: 0, orders_resynced: 0 });
        expect((await rows(id)).filter((l) => l.status !== "cancelled").map((l) => Number(l.quantity))).toEqual([2]);
      });

      it("converts an order the old app created after the backfill before the first change, instead of emptying it", async () => {
        // The backfill has finished. Then the old image (or a rollback) creates an order: JSON only.
        await backfill();
        const id = await legacyOrder(
          TABLES[2],
          [jsonLine({ status: "pending", quantity: 2, subtotal: 200, line_id: "line-1700000000000-abc12345" }), jsonLine({ status: "pending", menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", unit_price: 50, subtotal: 50 })],
          { payment_status: "pending" },
        );
        expect((await rows(id)).length).toBe(0);

        const result = await editOrder({ businessId: BIZ_A, userId: USER_A, orderId: id, specialNote: "later note" });

        expect(result.ok).toBe(true);
        const after = await orderRow(id);
        expect(after.items).toHaveLength(2);
        expect(Number(after.subtotal)).toBe(250);
        expect(Number(after.total)).toBeCloseTo(287.5, 5);
        expect(after.special_note).toBe("later note");
        const live = await rows(id);
        expect(live.map((l) => [l.menu_item_id, Number(l.quantity), l.status])).toEqual([[MOMO, 2, "pending"], [TEA, 1, "pending"]]);
        expect((await db.query(`SELECT legacy_line_id FROM public.order_items WHERE order_id = $1 ORDER BY seq`, [id])).rows[0].legacy_line_id).toBe(
          "line-1700000000000-abc12345",
        );
        expect(await problems()).toEqual([]);
      });

      it("converts such an order before a status change too, and the status change lands", async () => {
        await backfill();
        const id = await legacyOrder(TABLES[2], [jsonLine({ status: "pending", line_id: "line-1700000000000-abc12345" })], { payment_status: "pending" });

        const result = await service.setLineStatus({
          businessId: BIZ_A,
          orderId: id,
          role: "kitchen",
          lineId: "line-1700000000000-abc12345",
          menuItemId: MOMO,
          sizeId: MOMO_R,
          status: "preparing",
        });

        expect(result.ok).toBe(true);
        expect((await orderRow(id)).items).toHaveLength(1);
        expect((await rows(id)).map((l) => l.status)).toEqual(["preparing"]);
      });

      it("an order nobody touched is not rewritten by the new service's check", async () => {
        const id = await converted();
        const before = await rows(id);

        await editOrder({ businessId: BIZ_A, userId: USER_A, orderId: id, specialNote: "x" });

        expect(await rows(id)).toEqual(before);
      });
    });

    it("converts an order with no lines once, and running again neither fails nor duplicates", async () => {
      const id = await legacyOrder(TABLES[0], []);

      expect(await backfill()).toEqual({ orders_converted: 1, lines_created: 0, orders_resynced: 0 });
      expect(await backfill()).toEqual({ orders_converted: 0, lines_created: 0, orders_resynced: 0 });
      const subs = await db.query(`SELECT count(*)::int AS n FROM public.order_submissions WHERE order_id = $1`, [id]);
      expect(subs.rows[0].n).toBe(1);
      expect(await problems()).toEqual([]);
    });

    it("after the conversion the app's own refresh produces the same JSON and total as before", async () => {
      // An order made by the old app, with its stored total, then touched once by the new service.
      const id = await legacyOrder(
        TABLES[0],
        [jsonLine({ status: "pending", quantity: 2, subtotal: 200 }), jsonLine({ status: "pending", menu_item_id: TEA, size_id: TEA_R, item_name: "Suja", unit_price: 50, subtotal: 50 })],
        { payment_status: "pending" },
      );
      await backfill();
      const before = await orderRow(id);

      const touched = await editOrder({
        businessId: BIZ_A,
        userId: USER_A,
        orderId: id,
        specialNote: "same lines, new note",
      });

      expect(touched.ok).toBe(true);
      const after = await orderRow(id);
      expect(Number(after.subtotal)).toBe(Number(before.subtotal));
      expect(Number(after.total)).toBeCloseTo(Number(before.total), 5);
      const strip = (items: Array<Record<string, unknown>>) =>
        items.map((item) => {
          const rest = { ...item };
          delete rest.line_id; // ids are new UUIDs by design
          return rest;
        });
      expect(strip(after.items)).toEqual(strip(before.items));
    });
  });
  // ---- the dev seed after the migrations ----------------------------------------------------
  describe("the dev seed", () => {
    it("leaves its orders with line rows, so the new service can work on them", async () => {
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "002_seed.sql"), "utf8"));

      const counts = (
        await db.query(
          `SELECT count(*)::int AS orders, (SELECT count(*)::int FROM public.order_items) AS lines FROM public.orders`,
        )
      ).rows[0];
      expect(counts.orders).toBeGreaterThan(0);
      expect(counts.lines).toBeGreaterThan(0);
      expect((await db.query(`SELECT * FROM public.verify_order_items() WHERE kind = 'error'`)).rows).toEqual([]);
      const bare = await db.query(
        `SELECT count(*)::int AS n FROM public.orders o
          WHERE jsonb_array_length(o.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = o.id)`,
      );
      expect(bare.rows[0].n).toBe(0);
    });
  });
});
