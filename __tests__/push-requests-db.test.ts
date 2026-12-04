import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Push for the owner's requests and the outbox worker, against a REAL Postgres (migration 037; plan "staff
// notifications", PR 1): the trigger that announces a table's request, the wake-up signal, who each row is pushed
// to, and the worker that sends at once instead of at the minute's tick. The push service is a fake client, so
// nothing leaves the machine. Runs only with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const USER_A = "11111111-0000-0000-0000-00000000000a";
const USER_B = "11111111-0000-0000-0000-00000000000b";
const T1 = "33333333-2222-0000-0000-000000000001";
const T2 = "33333333-2222-0000-0000-000000000002";
const CAT_FOOD = "66666666-2222-0000-0000-000000000001";
const MOMO = "44444444-2222-0000-0000-000000000001";
const MOMO_R = "55555555-2222-0000-0000-000000000001";

const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

suite("push for requests and the outbox worker (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let push: typeof import("@/lib/push/service");
  let outbox: typeof import("@/lib/jobs/outbox");
  let workers: typeof import("@/lib/jobs/outbox-worker");
  let listen: typeof import("@/lib/realtime/listen");
  let events: typeof import("@/lib/realtime/stationEvents");
  let service: typeof import("@/lib/orders/service");
  let closePool: () => Promise<void>;

  const migrationFiles = () =>
    readdirSync(path.join(process.cwd(), "db", "local")).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();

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
    for (const file of migrationFiles()) await db.query(readFileSync(path.join(process.cwd(), "db", "local", file), "utf8"));
    push = await import("@/lib/push/service");
    outbox = await import("@/lib/jobs/outbox");
    workers = await import("@/lib/jobs/outbox-worker");
    listen = await import("@/lib/realtime/listen");
    events = await import("@/lib/realtime/stationEvents");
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
  }, 30_000);

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.business_role_permissions, public.notification_outbox, public.push_subscriptions, public.table_access_requests, public.table_session_devices,
                public.table_sessions, public.order_items, public.order_submissions, public.payments, public.orders,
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
       VALUES ($1, $2, 'cafe', 'Thimphu', 0, 0), ($3, $4, 'cafe', 'Paro', 0, 0)`,
      [BIZ_A, USER_A, BIZ_B, USER_B],
    );
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $3, 'T1'), ($2, $3, 'T2')`, [T1, T2, BIZ_A]);
    await db.query(`INSERT INTO public.menu_categories (id, business_id, name, station) VALUES ($1, $2, 'Food', 'kitchen')`, [CAT_FOOD, BIZ_A]);
    await db.query(`INSERT INTO public.menu_items (id, category_id, name, station) VALUES ($1, $2, 'Pork Momo', NULL)`, [MOMO, CAT_FOOD]);
    await db.query(`INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $2, 'Regular', 100)`, [MOMO_R, MOMO]);
  });

  const CONFIG = { publicKey: "pub", privateKey: "priv", subject: "mailto:test@example.com" };
  const FCM = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;
  // A fake push service: records who was sent what.
  function fakeClient() {
    const calls: Array<{ endpoint: string; payload: string }> = [];
    const client = async (target: { endpoint: string }, payload: string) => {
      calls.push({ endpoint: target.endpoint, payload });
    };
    return { calls, client };
  }
  // A device, saved as the app saves it; `legacy` leaves role empty, as rows saved before 037 are.
  const device = async (name: string, station: "kitchen" | "bar" | null, role: "restaurant-owner" | "restaurant-admin" | "waiter" | "kitchen" | "bar" | null) => {
    await db.query(
      `INSERT INTO public.push_subscriptions (user_id, business_id, endpoint, p256dh, auth, station, role)
       VALUES ($1, $2, $3, 'p256dh-key-for-test', 'auth-key-for-test', $4, $5)`,
      [USER_A, BIZ_A, FCM(name), station, role],
    );
    return FCM(name);
  };

  // A table session with one phone, and a request from it, as the session services write them.
  const session = async (table = T1, isTest = false) => {
    const s = await db.query<{ id: string }>(
      `INSERT INTO public.table_sessions (business_id, table_id, status, start_mode, is_test)
       VALUES ($1, $2, 'awaiting_staff', 'staff_accept', $3) RETURNING id`,
      [BIZ_A, table, isTest],
    );
    const d = await db.query<{ id: string }>(
      `INSERT INTO public.table_session_devices (business_id, table_id, session_id, token_hash, role)
       VALUES ($1, $2, $3, $4, 'captain') RETURNING id`,
      [BIZ_A, table, s.rows[0].id, `hash-${randomUUID()}`],
    );
    return { sessionId: s.rows[0].id, deviceId: d.rows[0].id, table };
  };
  const ask = async (at: { sessionId: string; deviceId: string; table: string }, kind: string, status = "pending") => {
    const r = await db.query<{ id: string }>(
      `INSERT INTO public.table_access_requests (business_id, table_id, session_id, device_id, kind, payload_hash, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'h', $6, now() + interval '10 minutes') RETURNING id`,
      [BIZ_A, at.table, at.sessionId, at.deviceId, kind, status],
    );
    return r.rows[0].id;
  };
  const outboxRows = async (kind?: string) =>
    (
      await db.query(
        `SELECT id::text, business_id, kind, station, payload, dedupe_key, status, attempts FROM public.notification_outbox
          ${kind ? "WHERE kind = $1" : ""} ORDER BY id`,
        kind ? [kind] : [],
      )
    ).rows;
  // An outbox row as the worker hands it over (after a claim).
  const claimedRow = (r: Record<string, unknown>) => ({ ...r, attempts: 1 }) as unknown as Parameters<typeof push.pushOutboxRow>[0];
  // Plain outbox rows that announce nothing, for the worker tests.
  const writeRows = async (n: number) =>
    db.query(
      `INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key)
       SELECT $1, 'test_row', NULL, '{}'::jsonb, 'test:' || gen_random_uuid() FROM generate_series(1, $2)`,
      [BIZ_A, n],
    );
  const pendingCount = async () =>
    Number((await db.query(`SELECT count(*) FROM public.notification_outbox WHERE status = 'pending'`)).rows[0].count);

  describe("announcing a table's request", () => {
    it("writes one row for a first order, a large order and a party continuing its tab, with ids only", async () => {
      const at = await session();
      const first = await ask(at, "first_order");
      const large = await ask(at, "large_order");
      const resume = await ask(at, "resume");
      const rows = await outboxRows("request");
      expect(rows.map((r) => r.dedupe_key)).toEqual([`request:${first}`, `request:${large}`, `request:${resume}`]);
      expect(rows[0]).toMatchObject({ business_id: BIZ_A, station: null, status: "pending" });
      expect(rows[0].payload).toEqual({ request_id: first, request_kind: "first_order", table_id: T1 });
    });

    it("does not announce a join (the captain answers it), a practice table, or a request that is not waiting", async () => {
      await ask(await session(T1), "join");
      await ask(await session(T2, true), "first_order");
      expect(await outboxRows("request")).toEqual([]);
    });

    it("does not announce a request inserted already answered", async () => {
      await ask(await session(), "first_order", "approved");
      expect(await outboxRows("request")).toEqual([]);
    });
  });

  describe("the wake-up signal", () => {
    it("is sent once per commit, however many rows it wrote, and not before the commit", async () => {
      const listener = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await listener.connect();
      const heard: string[] = [];
      listener.on("notification", (m) => {
        if (m.channel === "outbox_new") heard.push(m.payload ?? "");
      });
      await listener.query("LISTEN outbox_new");
      try {
        const writer = new pg.Client({ connectionString: process.env.DATABASE_URL });
        await writer.connect();
        try {
          await writer.query("BEGIN");
          await writer.query(
            `INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key)
             SELECT $1, 'test_row', NULL, '{}'::jsonb, 'test:' || gen_random_uuid() FROM generate_series(1, 21)`,
            [BIZ_A],
          );
          await writer.query(
            `INSERT INTO public.notification_outbox (business_id, kind, station, payload, dedupe_key) VALUES ($1, 'test_row', NULL, '{}', 'test:one')`,
            [BIZ_A],
          );
          await settle();
          expect(heard).toEqual([]);
          await writer.query("COMMIT");
          await settle();
          expect(heard).toEqual([""]);
        } finally {
          await writer.end();
        }
      } finally {
        await listener.end();
      }
    });
  });

  describe("who a request is pushed to", () => {
    it("reaches the owner's devices only (a device saved before 037 counts as the owner's), and names the table", async () => {
      const owner = await device("owner", null, "restaurant-owner");
      const legacy = await device("legacy-owner", null, null);
      await device("kitchen", "kitchen", "kitchen");
      await device("bar", "bar", "bar");
      await device("waiter", null, "waiter");
      await ask(await session(), "first_order");
      const fake = fakeClient();
      const outcome = await push.pushOutboxRow(claimedRow((await outboxRows("request"))[0]), { client: fake.client, config: CONFIG });
      expect(outcome).toEqual({ sent: 2, removed: 0, failed: 0 });
      expect(fake.calls.map((c) => c.endpoint).sort()).toEqual([legacy, owner].sort());
      expect(JSON.parse(fake.calls[0].payload)).toMatchObject({ title: "Table T1: First order", body: "Waiting for your answer.", urgent: true });
    });

    it("reaches a restaurant admin's devices too, the same as the owner's", async () => {
      const owner = await device("owner", null, "restaurant-owner");
      const admin = await device("admin", null, "restaurant-admin");
      await device("waiter", null, "waiter");
      await ask(await session(), "first_order");
      const fake = fakeClient();
      const outcome = await push.pushOutboxRow(claimedRow((await outboxRows("request"))[0]), { client: fake.client, config: CONFIG });
      expect(outcome).toEqual({ sent: 2, removed: 0, failed: 0 });
      expect(fake.calls.map((c) => c.endpoint).sort()).toEqual([admin, owner].sort());
    });

    it("reaches the waiters' devices too once the owner has let waiters answer requests, and only then", async () => {
      process.env.DELEGATED_PERMISSIONS_ENABLED = "true";
      try {
        const owner = await device("owner", null, "restaurant-owner");
        const waiter = await device("waiter", null, "waiter");
        await device("kitchen", "kitchen", "kitchen");
        await ask(await session(), "first_order");
        const row = claimedRow((await outboxRows("request"))[0]);
        const run = async () => {
          const fake = fakeClient();
          await push.pushOutboxRow(row, { client: fake.client, config: CONFIG });
          return fake.calls.map((c) => c.endpoint).sort();
        };
        expect(await run()).toEqual([owner]); // nothing granted: the owner alone
        await db.query(`INSERT INTO public.business_role_permissions (business_id, role, permission) VALUES ($1, 'waiter', 'session:manage')`, [BIZ_A]);
        expect(await run()).toEqual([owner, waiter].sort()); // granted
        process.env.DELEGATED_PERMISSIONS_ENABLED = "false";
        expect(await run()).toEqual([owner]); // switched off: the grant is ignored
        process.env.DELEGATED_PERMISSIONS_ENABLED = "true";
        await db.query(`UPDATE public.business_role_permissions SET business_id = $1`, [BIZ_B]);
        expect(await run()).toEqual([owner]); // another restaurant's grant is not ours
      } finally {
        delete process.env.DELEGATED_PERMISSIONS_ENABLED;
      }
    });

    it("never reaches another restaurant's devices", async () => {
      await db.query(
        `INSERT INTO public.push_subscriptions (user_id, business_id, endpoint, p256dh, auth, station, role)
         VALUES ($1, $2, $3, 'p256dh-key-for-test', 'auth-key-for-test', NULL, 'restaurant-owner')`,
        [USER_B, BIZ_B, FCM("other")],
      );
      await ask(await session(), "first_order");
      const fake = fakeClient();
      await push.pushOutboxRow(claimedRow((await outboxRows("request"))[0]), { client: fake.client, config: CONFIG });
      expect(fake.calls).toEqual([]);
    });

    it("is not sent, to screens or phones, when the request was answered before its turn; it is still marked done", async () => {
      const heard: Array<{ kind: string }> = [];
      const stop = events.subscribeToStationEvents({ businessId: BIZ_A, station: null }, (e) => heard.push(e));
      try {
        await settle(); // the listener connects on the first subscription
        const answered = await ask(await session(), "first_order");
        await db.query(`UPDATE public.table_access_requests SET status = 'approved', decided_at = now() WHERE id = $1`, [answered]);
        const result = await outbox.deliverOutbox(); // the real sender: screens, then push (no keys here)
        expect(result).toMatchObject({ claimed: 1, sent: 1 });
        await settle();
        expect(heard).toEqual([]);
        expect((await outboxRows("request"))[0].status).toBe("sent");
      } finally {
        stop();
      }
    });

    it("reaches the owner's screen, not the kitchen's or the bar's, while it is waiting", async () => {
      const heard: Record<string, string[]> = { owner: [], kitchen: [], bar: [] };
      const stops = [
        events.subscribeToStationEvents({ businessId: BIZ_A, station: null }, (e) => heard.owner.push(e.kind)),
        events.subscribeToStationEvents({ businessId: BIZ_A, station: "kitchen" }, (e) => heard.kitchen.push(e.kind)),
        events.subscribeToStationEvents({ businessId: BIZ_A, station: "bar" }, (e) => heard.bar.push(e.kind)),
      ];
      try {
        await settle();
        await ask(await session(), "large_order");
        await outbox.deliverOutbox();
        await settle();
        expect(heard).toEqual({ owner: ["request"], kitchen: [], bar: [] });
      } finally {
        for (const stop of stops) stop();
      }
    });
  });

  describe("a new order and the owner's phone", () => {
    const placeKitchen = async () => {
      const placed = await service.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, specialNote: null, gstRate: 0, serviceChargeRate: 0, clientRequestId: `req-${randomUUID()}`,
        lines: [{ menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 1, note: null }],
      });
      if (!placed.ok) throw new Error(placed.error);
    };

    it("is not pushed to the owner when staff typed it in; the kitchen still gets it", async () => {
      await device("owner", null, "restaurant-owner");
      const kitchen = await device("kitchen", "kitchen", "kitchen");
      await placeKitchen();
      const fake = fakeClient();
      await push.pushOutboxRow(claimedRow((await outboxRows("new_lines"))[0]), { client: fake.client, config: CONFIG });
      expect(fake.calls.map((c) => c.endpoint)).toEqual([kitchen]);
    });

    it("is pushed to the owner and the kitchen when guests sent it", async () => {
      const owner = await device("owner", null, "restaurant-owner");
      const kitchen = await device("kitchen", "kitchen", "kitchen");
      await device("waiter", null, "waiter");
      await placeKitchen();
      await db.query(`UPDATE public.order_submissions SET source = 'customer', actor_user_id = NULL, actor_device_id = $1`, [randomUUID()]);
      const fake = fakeClient();
      await push.pushOutboxRow(claimedRow((await outboxRows("new_lines"))[0]), { client: fake.client, config: CONFIG });
      expect(fake.calls.map((c) => c.endpoint).sort()).toEqual([kitchen, owner].sort());
    });
  });

  describe("the worker against the database", () => {
    const recordingSend = () => {
      const sent: string[] = [];
      return { sent, send: async (row: { dedupe_key: string }) => void sent.push(row.dedupe_key) };
    };

    it("sends 21 rows written by one commit in one run", async () => {
      await writeRows(21);
      const rec = recordingSend();
      let deliveries = 0;
      const worker = workers.createOutboxWorker({ deliver: () => (deliveries++, outbox.deliverOutbox(rec.send)) });
      worker.wake();
      await worker.idle();
      expect(rec.sent).toHaveLength(21);
      expect(deliveries).toBe(2);
      expect(await pendingCount()).toBe(0);
    });

    it("sends a row written while a run is busy in a follow-up run", async () => {
      await writeRows(1);
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => (release = r));
      const sent: string[] = [];
      const send = async (row: { dedupe_key: string }) => {
        if (sent.length === 0) await gate; // the first row is still being sent ...
        sent.push(row.dedupe_key);
      };
      const worker = workers.createOutboxWorker({ deliver: () => outbox.deliverOutbox(send) });
      worker.wake();
      await settle(100);
      await writeRows(1); // ... when another commit writes a row and signals
      worker.wake();
      release();
      await worker.idle();
      expect(sent).toHaveLength(2);
      expect(await pendingCount()).toBe(0);
    });

    it("sends a batch's rows side by side, so one slow push service does not hold up the rest", async () => {
      await writeRows(5);
      const send = () => new Promise<void>((r) => setTimeout(r, 600));
      const started = Date.now();
      const result = await outbox.deliverOutbox(send);
      expect(result).toMatchObject({ claimed: 5, sent: 5 });
      expect(Date.now() - started).toBeLessThan(1_500); // one after the other would take 3 s
    });

    it("sends what was written while nobody listened as soon as it connects, then each new row within a second of its commit", async () => {
      await writeRows(3);
      const rec = recordingSend();
      const worker = workers.createOutboxWorker({ deliver: () => outbox.deliverOutbox(rec.send) });
      const listener = listen.createListener({
        channel: "outbox_new",
        label: "outbox-test",
        onNotification: () => worker.wake(),
        onConnect: () => worker.wake(),
      });
      listener.start();
      try {
        for (let i = 0; i < 30 && rec.sent.length < 3; i++) await settle(100);
        expect(rec.sent).toHaveLength(3);
        await worker.idle();
        const committed = Date.now();
        await writeRows(1);
        for (let i = 0; i < 30 && rec.sent.length < 4; i++) await settle(50);
        expect(rec.sent).toHaveLength(4);
        expect(Date.now() - committed).toBeLessThan(1_000);
      } finally {
        await listener.stop();
        await worker.idle();
      }
    });

    it("connects again after its connection is killed, and sends what was written meanwhile", async () => {
      const rec = recordingSend();
      const worker = workers.createOutboxWorker({ deliver: () => outbox.deliverOutbox(rec.send) });
      const reconnects: boolean[] = [];
      const listener = listen.createListener({
        channel: "outbox_new",
        label: "outbox-test",
        onNotification: () => worker.wake(),
        onConnect: (again) => {
          reconnects.push(again);
          worker.wake();
        },
      });
      const quiet = console.error;
      console.error = () => {};
      listener.start();
      try {
        for (let i = 0; i < 30 && reconnects.length < 1; i++) await settle(100);
        // Kill the listening connection from the server side, then write while it is down.
        await db.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query = 'LISTEN outbox_new'`,
        );
        await writeRows(2);
        for (let i = 0; i < 60 && rec.sent.length < 2; i++) await settle(100);
        expect(reconnects).toEqual([false, true]);
        expect(rec.sent).toHaveLength(2);
      } finally {
        console.error = quiet;
        await listener.stop();
        await worker.idle();
      }
    });
  });

  describe("how it ships", () => {
    it("can be applied again without harm", async () => {
      const file = readFileSync(path.join(process.cwd(), "db", "local", "037_push_requests.sql"), "utf8");
      await db.query(file);
      await db.query(file);
      await ask(await session(), "first_order");
      expect(await outboxRows("request")).toHaveLength(1);
    });

    it("refuses a role that is not a staff role", async () => {
      await expect(device("odd", null, "super-admin" as never)).rejects.toThrow(/push_subscriptions_role_check/);
    });
  });
});
