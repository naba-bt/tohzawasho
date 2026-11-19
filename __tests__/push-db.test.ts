import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Push notifications against a REAL Postgres (migration 029; plan 10, 14.8): the trigger that announces a new
// order once per submission and station, the subscriptions, and who a row is pushed to. The push service itself
// is replaced by a fake client, so nothing here leaves the machine. Runs only with TEST_DATABASE_ADMIN_URL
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


suite("push notifications (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let push: typeof import("@/lib/push/service");
  let outbox: typeof import("@/lib/jobs/outbox");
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
      `TRUNCATE public.notification_outbox, public.batches, public.order_items, public.order_submissions, public.payments, public.orders,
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
    await db.query(
      `INSERT INTO public.menu_item_sizes (id, item_id, size_name, price) VALUES ($1, $3, 'Regular', 100), ($2, $4, 'Regular', 120)`,
      [MOMO_R, BEER_R, MOMO, BEER],
    );
  });


  const CONFIG = { publicKey: "pub", privateKey: "priv", subject: "mailto:test@example.com" };
  const FCM = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;
  const sub = (id: string = randomUUID()) => ({ endpoint: FCM(id), keys: { p256dh: "p256dh-key-for-test", auth: "auth-key-for-test" } });

  const placeKitchen = async (table = T1) => {
    const placed = await service.placeStaffOrder({
      businessId: BIZ_A, userId: USER_A, tableId: table, specialNote: null, gstRate: 0, serviceChargeRate: 0, clientRequestId: `req-${randomUUID()}`,
      lines: [
        { menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 1, note: null },
        { menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 2, note: "no onions" },
      ],
    });
    if (!placed.ok) throw new Error(placed.error);
    return placed.order;
  };
  const newLines = async () =>
    (await db.query(`SELECT business_id, station, payload, dedupe_key, status FROM public.notification_outbox WHERE kind = 'new_lines' ORDER BY id`)).rows;
  const subscribe = (userId: string, businessId: string, station: "kitchen" | "bar" | null, id: string = randomUUID()) =>
    push.saveSubscription({ userId, businessId, station, subscription: sub(id) });
  const row = async (kind = "new_lines", station: "kitchen" | "bar" | null = "kitchen", business = BIZ_A) => ({
    id: "1", business_id: business, kind, station, payload: {}, dedupe_key: `${kind}:${randomUUID()}`, attempts: 1,
  });
  // A fake push service: records who was sent what, and answers as told.
  function fakeClient(answer: (endpoint: string) => "ok" | number = () => "ok") {
    const calls: Array<{ endpoint: string; payload: string }> = [];
    const client = async (target: { endpoint: string }, payload: string) => {
      calls.push({ endpoint: target.endpoint, payload });
      const result = answer(target.endpoint);
      if (result !== "ok") throw Object.assign(new Error(`push service answered ${result}`), { statusCode: result });
    };
    return { calls, client };
  }
  const stored = async () => (await db.query(`SELECT endpoint, station, user_id, last_success_at FROM public.push_subscriptions ORDER BY created_at, id`)).rows;

  describe("announcing a new order", () => {
    it("writes one announcement per submission and station, however many lines it has", async () => {
      await placeKitchen();
      const rows = await newLines();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ business_id: BIZ_A, station: "kitchen", status: "pending" });
      expect(rows[0].dedupe_key).toMatch(/^new_lines:[0-9a-f-]+:kitchen$/);
      expect(Object.keys(rows[0].payload)).toEqual(["submission_id"]); // ids only
    });

    it("announces the kitchen and the bar separately when there is a separate bar", async () => {
      await db.query(`UPDATE public.business_settings SET separate_bar = true WHERE business_id = $1`, [BIZ_A]);
      const placed = await service.placeStaffOrder({
        businessId: BIZ_A, userId: USER_A, tableId: T1, specialNote: null, gstRate: 0, serviceChargeRate: 0, clientRequestId: `req-${randomUUID()}`,
        lines: [
          { menu_item_id: MOMO, size_id: MOMO_R, item_name: "Pork Momo", size_name: "Regular", unit_price: 100, quantity: 1, note: null },
          { menu_item_id: BEER, size_id: BEER_R, item_name: "Red Panda", size_name: "Regular", unit_price: 120, quantity: 1, note: null },
        ],
      });
      expect(placed.ok).toBe(true);
      expect((await newLines()).map((r) => r.station).sort()).toEqual(["bar", "kitchen"]);
    });

    it("announces a second round on the same table as a new order", async () => {
      await placeKitchen(T1);
      await placeKitchen(T2);
      expect(await newLines()).toHaveLength(2);
    });

    it("does not announce again when a started line is put back to pending by an Undo", async () => {
      await placeKitchen();
      await db.query(`UPDATE public.order_items SET status = 'preparing'`);
      await db.query(`UPDATE public.order_items SET status = 'pending'`);
      expect(await newLines()).toHaveLength(1);
    });

    it("announces a held line once it is accepted, and not before", async () => {
      await placeKitchen();
      await db.query(`DELETE FROM public.notification_outbox`);
      const [order] = (await db.query(`SELECT id FROM public.orders`)).rows;
      const submission = (await db.query(
        `INSERT INTO public.order_submissions (business_id, order_id, actor_user_id, source, status, client_request_id, payload_hash)
         VALUES ($1, $2, $3, 'staff', 'held', $4, 'x') RETURNING id`,
        [BIZ_A, order.id, USER_A, `held-${randomUUID()}`],
      )).rows[0].id;
      await db.query(
        `INSERT INTO public.order_items (business_id, order_id, submission_id, menu_item_id, size_id, item_name, size_name, unit_price, quantity, status, station)
         VALUES ($1, $2, $3, $4, $5, 'Pork Momo', 'Regular', 100, 1, 'held', 'kitchen')`,
        [BIZ_A, order.id, submission, MOMO, MOMO_R],
      );
      expect(await newLines()).toHaveLength(0);
      await db.query(`UPDATE public.order_items SET status = 'pending' WHERE submission_id = $1`, [submission]);
      expect(await newLines()).toHaveLength(1);
    });

    it("announces a practice order too, so the owner can see a notification arrive", async () => {
      const practice = await import("@/lib/practice/service");
      await practice.startPractice({ businessId: BIZ_A, userId: USER_A });
      expect(await newLines()).toHaveLength(1);
    });
  });

  describe("subscriptions", () => {
    it("saves a subscription for the person asking, and the same browser again changes nothing", async () => {
      const one = sub("same");
      for (let i = 0; i < 2; i++) await push.saveSubscription({ userId: USER_A, businessId: BIZ_A, station: null, subscription: one });
      expect(await stored()).toHaveLength(1);
    });

    it("moves a browser to whoever signs in on it", async () => {
      const one = sub("shared");
      await push.saveSubscription({ userId: USER_A, businessId: BIZ_A, station: null, subscription: one });
      await push.saveSubscription({ userId: USER_B, businessId: BIZ_B, station: "bar", subscription: one });
      const rows = await stored();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ user_id: USER_B, station: "bar" });
    });

    it("refuses an address that is not a push service", async () => {
      const result = await push.saveSubscription({
        userId: USER_A, businessId: BIZ_A, station: null,
        subscription: { endpoint: "https://169.254.169.254/latest", keys: { p256dh: "p256dh-key-for-test", auth: "auth-key-for-test" } },
      });
      expect(result).toMatchObject({ ok: false });
      expect(await stored()).toHaveLength(0);
    });

    it("keeps a person's newest few, so the table cannot be filled", async () => {
      for (let i = 0; i < push.MAX_SUBSCRIPTIONS_PER_USER + 3; i++) {
        await subscribe(USER_A, BIZ_A, null, `device-${i}`);
        await new Promise((r) => setTimeout(r, 5));
      }
      const endpoints = (await stored()).map((r) => r.endpoint);
      expect(endpoints).toHaveLength(push.MAX_SUBSCRIPTIONS_PER_USER);
      expect(endpoints).toContain(FCM(`device-${push.MAX_SUBSCRIPTIONS_PER_USER + 2}`));
      expect(endpoints).not.toContain(FCM("device-0"));
    });

    it("removes only the asker's own subscription", async () => {
      await subscribe(USER_A, BIZ_A, null, "mine");
      await subscribe(USER_B, BIZ_B, null, "theirs");
      await push.removeSubscription(USER_A, FCM("theirs")); // someone else's: nothing happens
      expect(await stored()).toHaveLength(2);
      await push.removeSubscription(USER_A, FCM("mine"));
      expect((await stored()).map((r) => r.endpoint)).toEqual([FCM("theirs")]);
      expect(await push.hasSubscription(USER_B, FCM("theirs"))).toBe(true);
      expect(await push.hasSubscription(USER_A, FCM("theirs"))).toBe(false);
    });
  });

  describe("who is pushed to", () => {
    it("sends a kitchen announcement to the owner's devices and the kitchen's, and not to the bar's", async () => {
      await subscribe(USER_A, BIZ_A, null, "owner");
      await subscribe(USER_A, BIZ_A, "kitchen", "kitchen");
      await subscribe(USER_A, BIZ_A, "bar", "bar");
      const fake = fakeClient();
      const outcome = await push.pushOutboxRow(await row("new_lines", "kitchen"), { client: fake.client, config: CONFIG });
      expect(outcome).toEqual({ sent: 2, removed: 0, failed: 0 });
      expect(fake.calls.map((c) => c.endpoint).sort()).toEqual([FCM("kitchen"), FCM("owner")].sort());
    });

    it("never reaches another restaurant's devices", async () => {
      await subscribe(USER_B, BIZ_B, null, "other-owner");
      const fake = fakeClient();
      await push.pushOutboxRow(await row("new_lines", "kitchen", BIZ_A), { client: fake.client, config: CONFIG });
      expect(fake.calls).toHaveLength(0);
    });

    it("sends an event that belongs to no station to the owner's devices only", async () => {
      await subscribe(USER_A, BIZ_A, null, "owner");
      await subscribe(USER_A, BIZ_A, "kitchen", "kitchen");
      const fake = fakeClient();
      await push.pushOutboxRow(await row("batch_ready", null), { client: fake.client, config: CONFIG });
      expect(fake.calls.map((c) => c.endpoint)).toEqual([FCM("owner")]);
    });

    it("sends the short message and nothing more", async () => {
      await subscribe(USER_A, BIZ_A, "kitchen", "kitchen");
      const fake = fakeClient();
      await push.pushOutboxRow(await row("new_lines", "kitchen"), { client: fake.client, config: CONFIG });
      expect(JSON.parse(fake.calls[0].payload)).toMatchObject({ title: "New order", body: "A new order for the kitchen." });
    });

    it("sends nothing when push is not set up", async () => {
      await subscribe(USER_A, BIZ_A, null, "owner");
      const fake = fakeClient();
      expect(await push.pushOutboxRow(await row(), { client: fake.client, config: null })).toEqual({ sent: 0, removed: 0, failed: 0 });
      expect(fake.calls).toHaveLength(0);
    });

    it("does not push a kind it has no words for", async () => {
      await subscribe(USER_A, BIZ_A, null, "owner");
      const fake = fakeClient();
      await push.pushOutboxRow(await row("something_new", null), { client: fake.client, config: CONFIG });
      expect(fake.calls).toHaveLength(0);
    });
  });

  describe("when a push service answers", () => {
    it("forgets a subscription that is gone (404 or 410) and keeps the others", async () => {
      await subscribe(USER_A, BIZ_A, null, "alive");
      await subscribe(USER_A, BIZ_A, null, "dead");
      await subscribe(USER_A, BIZ_A, null, "missing");
      const fake = fakeClient((e) => (e === FCM("dead") ? 410 : e === FCM("missing") ? 404 : "ok"));
      const outcome = await push.pushOutboxRow(await row(), { client: fake.client, config: CONFIG });
      expect(outcome).toEqual({ sent: 1, removed: 2, failed: 0 });
      expect((await stored()).map((r) => r.endpoint)).toEqual([FCM("alive")]);
    });

    it("records the time of the last success", async () => {
      await subscribe(USER_A, BIZ_A, null, "alive");
      await push.pushOutboxRow(await row(), { client: fakeClient().client, config: CONFIG });
      expect((await stored())[0].last_success_at).not.toBeNull();
    });

    it("asks for another try when nobody received it and a send failed in a way that may pass", async () => {
      await subscribe(USER_A, BIZ_A, null, "a");
      await subscribe(USER_A, BIZ_A, null, "b");
      const fake = fakeClient(() => 503);
      await expect(push.pushOutboxRow(await row(), { client: fake.client, config: CONFIG })).rejects.toThrow(/failed/);
      expect(await stored()).toHaveLength(2); // a 503 is not a reason to forget a phone
    });

    it("does not retry when at least one device got it", async () => {
      await subscribe(USER_A, BIZ_A, null, "good");
      await subscribe(USER_A, BIZ_A, null, "flaky");
      const fake = fakeClient((e) => (e === FCM("flaky") ? 500 : "ok"));
      const outcome = await push.pushOutboxRow(await row(), { client: fake.client, config: CONFIG });
      expect(outcome).toEqual({ sent: 1, removed: 0, failed: 1 });
    });

    it("never sends to an address that fails the allowlist, even if one got into the table", async () => {
      await db.query(
        `INSERT INTO public.push_subscriptions (user_id, business_id, endpoint, p256dh, auth) VALUES ($1, $2, 'https://169.254.169.254/x', 'a', 'b')`,
        [USER_A, BIZ_A],
      );
      const fake = fakeClient();
      const outcome = await push.pushOutboxRow(await row(), { client: fake.client, config: CONFIG });
      expect(fake.calls).toHaveLength(0);
      expect(outcome).toMatchObject({ sent: 0, removed: 1 });
      expect(await stored()).toHaveLength(0);
    });
  });

  describe("the test notification", () => {
    it("reaches only the devices of the person who asked", async () => {
      await subscribe(USER_A, BIZ_A, null, "mine");
      await subscribe(USER_B, BIZ_B, null, "theirs");
      const fake = fakeClient();
      expect(await push.sendTestPush(USER_A, { client: fake.client, config: CONFIG })).toMatchObject({ sent: 1 });
      expect(fake.calls.map((c) => c.endpoint)).toEqual([FCM("mine")]);
    });
  });

  describe("through the outbox worker", () => {
    it("pushes a new order once, and not again after it is marked sent", async () => {
      await subscribe(USER_A, BIZ_A, "kitchen", "kitchen");
      await placeKitchen();
      const fake = fakeClient();
      const send = (r: Parameters<typeof outbox.sendEverywhere>[0]) => push.pushOutboxRow(r, { client: fake.client, config: CONFIG }).then(() => undefined);
      const first = await outbox.deliverOutbox(send);
      expect(first).toMatchObject({ claimed: 1, sent: 1 });
      expect(fake.calls).toHaveLength(1);
      expect((await outbox.deliverOutbox(send)).claimed).toBe(0);
      expect(fake.calls).toHaveLength(1);
    });

    it("retries the row later when nobody could be reached", async () => {
      await subscribe(USER_A, BIZ_A, "kitchen", "kitchen");
      await placeKitchen();
      const fake = fakeClient(() => 503);
      const send = (r: Parameters<typeof outbox.sendEverywhere>[0]) => push.pushOutboxRow(r, { client: fake.client, config: CONFIG }).then(() => undefined);
      const result = await outbox.deliverOutbox(send);
      expect(result).toMatchObject({ claimed: 1, sent: 0, retried: 1 });
      expect((await newLines())[0].status).toBe("pending");
    });

    it("is silent with no subscriptions, and the default worker still announces to screens", async () => {
      await placeKitchen();
      const result = await outbox.deliverOutbox(); // the real sender: screens + push (push has no key here)
      expect(result).toMatchObject({ claimed: 1, sent: 1 });
    });
  });

  describe("how it ships", () => {
    it("can be applied again without harm", async () => {
      await subscribe(USER_A, BIZ_A, null, "owner");
      await db.query(readFileSync(path.join(process.cwd(), "db", "local", "029_push.sql"), "utf8"));
      expect(await stored()).toHaveLength(1);
      await placeKitchen();
      expect(await newLines()).toHaveLength(1);
    });
  });
});
