import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Batches and the notification outbox against a REAL Postgres (migration 024): which window a line
// falls in, who closes it, and that the announcement survives a crash. The decisions live in SQL
// (assign_batch, close_due_batches, the trigger on order_items) and in short statements of the worker,
// so a fake would prove nothing. Same harness as stations-db.test.ts. Runs only with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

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

suite("batches and the outbox (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let listener: pg.Client;
  let heard: Array<Record<string, unknown>> = [];
  let service: typeof import("@/lib/orders/service");
  let outbox: typeof import("@/lib/jobs/outbox");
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
    listener = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await listener.connect();
    await listener.query("LISTEN station_events");
    listener.on("notification", (m) => {
      if (m.payload) heard.push(JSON.parse(m.payload));
    });
    service = await import("@/lib/orders/service");
    outbox = await import("@/lib/jobs/outbox");
    tick = await import("@/lib/jobs/tick");
    const dbModule = await import("@/lib/db");
    closePool = () => dbModule.pool.end();
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await listener?.end();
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
    heard = [];
  });

  const line = (menu_item_id: string, size_id: string, item_name: string, quantity = 1) => ({
    menu_item_id, size_id, item_name, size_name: "Regular", unit_price: 100, quantity,
  });
  async function place(lines: ReturnType<typeof line>[], table = T1) {
    const result = await service.placeStaffOrder({
      businessId: BIZ_A, userId: USER_A, tableId: table, lines, specialNote: null,
      gstRate: 5, serviceChargeRate: 10, clientRequestId: `req-${randomUUID()}`,
    });
    if (!result.ok) throw new Error(`place failed: ${result.error}`);
    return result.order;
  }
  const momo = (q = 1) => line(MOMO, MOMO_R, "Pork Momo", q);
  const beer = (q = 1) => line(BEER, BEER_R, "Red Panda", q);
  const batches = async () => (await db.query(`SELECT id, station, status, closes_at, opened_at FROM public.batches ORDER BY opened_at, id`)).rows;
  const lineBatches = async () => (await db.query(`SELECT station, batch_id FROM public.order_items ORDER BY seq`)).rows as { station: string; batch_id: string | null }[];
  const outboxRows = async () => (await db.query(`SELECT * FROM public.notification_outbox ORDER BY id`)).rows;
  const overdue = (id?: string) =>
    db.query(`UPDATE public.batches SET closes_at = now() - interval '1 second' WHERE status = 'open' AND ($1::uuid IS NULL OR id = $1)`, [id ?? null]);
  const settle = () => new Promise((r) => setTimeout(r, 150)); // a notification arrives after the statement returns

  describe("how it ships", () => {
    it("starts a new restaurant at 5 minutes: 024 shipped batching off and 027 turned it on with the prep list", async () => {
      // beforeEach turned the window on for BIZ_A; a business created now gets the column default
      const user = randomUUID();
      await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, 'c@example.test', 'x')`, [user]);
      await db.query(`INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, 'Cafe c', '17000000', 'restaurant-owner', 'approved', false)`, [user]);
      const biz = randomUUID();
      await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 0, 0)`, [biz, user]);
      const { rows } = await db.query(`SELECT batch_window_minutes FROM public.business_settings WHERE business_id = $1`, [biz]);
      expect(rows[0].batch_window_minutes).toBe(5);
    });

    it("running 024 again leaves a window an owner chose, and the default the prep list set, alone", async () => {
      // what the world looks like after the prep list shipped (027): default 5, an owner on 5 by choice
      await db.query(`ALTER TABLE public.business_settings ALTER COLUMN batch_window_minutes SET DEFAULT 5`);
      await db.query(`UPDATE public.business_settings SET batch_window_minutes = 5 WHERE business_id = $1`, [BIZ_A]);
      try {
        await db.query(readFileSync(path.join(process.cwd(), "db", "local", "024_batches_outbox.sql"), "utf8"));
        const { rows } = await db.query(`SELECT batch_window_minutes FROM public.business_settings WHERE business_id = $1`, [BIZ_A]);
        expect(rows[0].batch_window_minutes).toBe(5);
        const def = await db.query(
          `SELECT column_default FROM information_schema.columns WHERE table_name = 'business_settings' AND column_name = 'batch_window_minutes'`,
        );
        expect(def.rows[0].column_default).toBe("5");
      } finally {
        await db.query(`ALTER TABLE public.business_settings ALTER COLUMN batch_window_minutes SET DEFAULT 5`);
      }
    });

    it("has its foreign key from order_items to batches, checked for the existing rows too", async () => {
      const { rows } = await db.query(`SELECT convalidated FROM pg_constraint WHERE conname = 'order_items_batch_fk'`);
      expect(rows).toEqual([{ convalidated: true }]);
    });
  });

  describe("which window a line falls in", () => {
    it("opens a batch with the first line and puts the next lines of that station in it", async () => {
      await place([momo(2)], T1);
      await place([momo(1)], T2);
      const open = await batches();
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ station: "kitchen", status: "open" });
      const minutes = (new Date(open[0].closes_at).getTime() - new Date(open[0].opened_at).getTime()) / 60000;
      expect(minutes).toBeCloseTo(5, 0);
      expect((await lineBatches()).map((l) => l.batch_id)).toEqual([open[0].id, open[0].id]);
    });

    it("keeps a bar batch and a kitchen batch apart, one open of each", async () => {
      await db.query(`UPDATE public.business_settings SET separate_bar = true WHERE business_id = $1`, [BIZ_A]);
      await place([momo(), beer()]);
      const open = await batches();
      expect(open.map((b) => b.station).sort()).toEqual(["bar", "kitchen"]);
      const lines = await lineBatches();
      expect(lines.find((l) => l.station === "bar")!.batch_id).not.toBe(lines.find((l) => l.station === "kitchen")!.batch_id);
    });

    it("makes no batch at all when the window is off", async () => {
      await db.query(`UPDATE public.business_settings SET batch_window_minutes = 0 WHERE business_id = $1`, [BIZ_A]);
      await place([momo()]);
      expect(await batches()).toHaveLength(0);
      expect((await lineBatches())[0].batch_id).toBeNull();
    });

    it("opens the next batch for a line placed after the window, and announces the old one, with no tick", async () => {
      await place([momo()]);
      const [first] = await batches();
      await overdue();
      await place([momo()], T2);
      const all = await batches();
      expect(all).toHaveLength(2);
      expect(all.find((b) => b.id === first.id)).toMatchObject({ status: "sent" });
      expect(all.find((b) => b.id !== first.id)).toMatchObject({ status: "open" });
      const rows = await outboxRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: "batch_ready", station: "kitchen", dedupe_key: `batch_ready:${first.id}`, status: "pending" });
      expect((await lineBatches()).map((l) => l.batch_id)).toEqual([first.id, all.find((b) => b.id !== first.id)!.id]);
    });

    it("batches a held line when it is accepted, and keeps a line's batch when it goes back to pending", async () => {
      await place([momo()]);
      const [{ batch_id: original }] = await lineBatches();
      await db.query(`UPDATE public.order_items SET status = 'preparing'`);
      await db.query(`UPDATE public.order_items SET status = 'pending'`); // an undo
      expect((await lineBatches())[0].batch_id).toBe(original);

      await db.query(`UPDATE public.order_items SET status = 'held', batch_id = NULL`);
      expect((await lineBatches())[0].batch_id).toBeNull();
      await db.query(`UPDATE public.order_items SET status = 'pending'`); // the owner's Accept
      expect((await lineBatches())[0].batch_id).toBe(original); // the same open window
    });
  });

  describe("two orders placing both stations at once", () => {
    // Each transaction places a kitchen line and a bar line, in opposite orders, with a pause between so the
    // two really interleave. Taking the two batches in different orders would be a deadlock, and Postgres
    // aborts one order's placement: a customer would lose an order.
    async function bothWays() {
      const pool = (await import("@/lib/db")).pool;
      const run = async (stations: string[]) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          for (const station of stations) {
            await client.query(`SELECT public.assign_batch($1, $2)`, [BIZ_A, station]);
            await client.query(`SELECT pg_sleep(0.02)`);
          }
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          throw error;
        } finally {
          client.release();
        }
      };
      await Promise.all([run(["bar", "kitchen"]), run(["kitchen", "bar"]), run(["bar", "kitchen"]), run(["kitchen", "bar"])]);
    }

    it("never deadlocks when both stations need a new batch", async () => {
      for (let round = 0; round < 10; round++) {
        await db.query(`DELETE FROM public.batches`);
        await bothWays();
      }
      expect((await batches()).map((b) => b.station).sort()).toEqual(["bar", "kitchen"]);
    }, 30_000);

    it("never deadlocks when both stations' windows have just run out", async () => {
      for (let round = 0; round < 10; round++) {
        await db.query(`DELETE FROM public.batches`);
        await db.query(`INSERT INTO public.batches (business_id, station, closes_at) VALUES ($1, 'kitchen', now() - interval '1 second'), ($1, 'bar', now() - interval '1 second')`, [BIZ_A]);
        await bothWays();
        expect((await batches()).filter((b) => b.status === "open")).toHaveLength(2);
      }
    }, 30_000);
  });

  describe("who closes a batch", () => {
    it("closes it from the tick when no line came, once, with one announcement", async () => {
      await place([momo()]);
      await overdue();
      const result = await tick.runTick();
      expect(result).toMatchObject({ ran: true, closedBatches: 1 });
      expect((await batches())[0]).toMatchObject({ status: "sent" });
      expect(await outboxRows()).toHaveLength(1);
      expect(await tick.runTick()).toMatchObject({ ran: true, closedBatches: 0 });
      expect(await outboxRows()).toHaveLength(1);
    });

    it("lets only one of many callers close it, whatever their number", async () => {
      await place([momo()]);
      await overdue();
      const pool = (await import("@/lib/db")).pool;
      const counts = await Promise.all(Array.from({ length: 6 }, () => pool.query<{ closed: number }>(`SELECT public.close_due_batches() AS closed`)));
      expect(counts.reduce((sum, r) => sum + r.rows[0].closed, 0)).toBe(1);
      expect(await outboxRows()).toHaveLength(1);
    });

    it("catches up after missed ticks: an old overdue batch is closed by the next one", async () => {
      await place([momo()]);
      await db.query(`UPDATE public.batches SET opened_at = now() - interval '3 hours', closes_at = now() - interval '2 hours 55 minutes'`);
      expect(await tick.runTick()).toMatchObject({ closedBatches: 1 });
      expect((await batches())[0].status).toBe("sent");
    });

    it("never closes a batch before its time, or another restaurant's batch", async () => {
      await place([momo()]);
      expect(await tick.runTick()).toMatchObject({ closedBatches: 0 });
      expect((await batches())[0].status).toBe("open");
      const { rows } = await db.query<{ closed: number }>(`SELECT public.close_due_batches($1) AS closed`, [BIZ_B]);
      expect(rows[0].closed).toBe(0);
    });
  });

  describe("the outbox", () => {
    async function closedBatchRow() {
      await place([momo()]);
      await overdue();
      await db.query(`SELECT public.close_due_batches()`);
      return (await outboxRows())[0];
    }

    it("announces a closed batch to the screens once, with ids only and its event id", async () => {
      const row = await closedBatchRow();
      expect(await outbox.deliverOutbox()).toEqual({ claimed: 1, sent: 1, retried: 0, failed: 0 });
      await settle();
      expect(heard).toHaveLength(1);
      expect(heard[0]).toMatchObject({ id: row.dedupe_key, kind: "batch_ready", business_id: BIZ_A, station: "kitchen", batch_id: row.payload.batch_id });
      expect(Object.keys(heard[0]).sort()).toEqual(["batch_id", "business_id", "id", "kind", "station"]);
      expect((await outboxRows())[0]).toMatchObject({ status: "sent" });
      expect(await outbox.deliverOutbox()).toMatchObject({ claimed: 0 });
      await settle();
      expect(heard).toHaveLength(1);
    });

    it("closes quietly a batch whose lines were all cancelled before it closed", async () => {
      await closedBatchRow();
      await db.query(`UPDATE public.order_items SET status = 'cancelled'`);
      expect(await outbox.deliverOutbox()).toMatchObject({ claimed: 1, sent: 1 });
      await settle();
      expect(heard).toHaveLength(0);
      expect((await outboxRows())[0]).toMatchObject({ status: "sent" });
    });

    it("cannot queue the same event twice", async () => {
      const row = await closedBatchRow();
      await expect(
        db.query(`INSERT INTO public.notification_outbox (business_id, kind, payload, dedupe_key) VALUES ($1, 'batch_ready', '{}', $2)`, [BIZ_A, row.dedupe_key]),
      ).rejects.toThrow(/duplicate key/);
    });

    it("leases rows: a second worker gets nothing while the first holds them, and the row returns when the lease runs out", async () => {
      await closedBatchRow();
      const first = await outbox.claimOutbox();
      expect(first).toHaveLength(1);
      expect(first[0].attempts).toBe(1);
      expect(await outbox.claimOutbox()).toHaveLength(0); // the crashed worker's row is not stolen early
      await db.query(`UPDATE public.notification_outbox SET next_attempt_at = now() - interval '1 second'`); // the lease ran out
      const again = await outbox.claimOutbox();
      expect(again.map((r) => r.id)).toEqual(first.map((r) => r.id));
      expect(again[0].attempts).toBe(2);
    });

    it("a crash after the claim loses nothing: the next tick delivers it", async () => {
      await closedBatchRow();
      await outbox.claimOutbox(); // claimed, then the process died: never sent, never marked
      await db.query(`UPDATE public.notification_outbox SET next_attempt_at = now() - interval '1 second'`);
      expect(await tick.runTick()).toMatchObject({ outbox: { claimed: 1, sent: 1 } });
      await settle();
      expect(heard).toHaveLength(1);
    });

    it("a slow worker that lost its lease cannot overwrite the newer claim", async () => {
      await closedBatchRow();
      let later: Awaited<ReturnType<typeof outbox.claimOutbox>> = [];
      const result = await outbox.deliverOutbox(async () => {
        // while this worker is still sending, its lease runs out and a later tick claims the row
        await db.query(`UPDATE public.notification_outbox SET next_attempt_at = now() - interval '1 second'`);
        later = await outbox.claimOutbox();
      });
      expect(result).toMatchObject({ claimed: 1, sent: 0 }); // its completion no longer matches the claim
      expect(later).toHaveLength(1);
      expect((await outboxRows())[0]).toMatchObject({ status: "pending", attempts: 2 });
      // the newer claim finishes the row
      expect(await outbox.deliverOutbox()).toMatchObject({ claimed: 0 }); // still leased by the later claim
    });

    it("retries a failed send with a longer wait each time, then leaves it failed", async () => {
      await closedBatchRow();
      const boom = async () => {
        throw new Error("no way through");
      };
      expect(await outbox.deliverOutbox(boom)).toEqual({ claimed: 1, sent: 0, retried: 1, failed: 0 });
      const waits: number[] = [];
      for (let attempt = 1; attempt < outbox.MAX_ATTEMPTS; attempt++) {
        const [row] = await outboxRows();
        expect(row).toMatchObject({ status: "pending", attempts: attempt });
        const { rows } = await db.query<{ wait: number }>(`SELECT extract(epoch FROM next_attempt_at - now())::float8 AS wait FROM public.notification_outbox`);
        waits.push(rows[0].wait);
        await db.query(`UPDATE public.notification_outbox SET next_attempt_at = now() - interval '1 second'`);
        await outbox.deliverOutbox(boom);
      }
      expect(waits[1]).toBeGreaterThan(waits[0]);
      expect(waits.every((w) => w <= 900)).toBe(true);
      expect((await outboxRows())[0]).toMatchObject({ status: "failed", attempts: outbox.MAX_ATTEMPTS });
      expect(await outbox.deliverOutbox()).toMatchObject({ claimed: 0 }); // a failed row is not retried
    });
  });
});
