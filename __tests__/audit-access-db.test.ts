import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Who can read which audit rows (docs/plans/audit-logging.md, test 4), against a REAL Postgres. Runs with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const SUPER = "11111111-0000-0000-0000-000000000001";
const PADMIN = "11111111-0000-0000-0000-000000000002";
const OWNER_A = "11111111-0000-0000-0000-0000000000a1";
const ADMIN_A = "11111111-0000-0000-0000-0000000000a2";
const WAITER_A = "11111111-0000-0000-0000-0000000000a4";
const OWNER_B = "11111111-0000-0000-0000-0000000000b1";
const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";

suite("reading the audit log (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let query: typeof import("@/lib/audit/query");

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
    const dir = path.join(process.cwd(), "db", "local");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort();
    for (const file of files) await db.query(readFileSync(path.join(dir, file), "utf8"));
    query = await import("@/lib/audit/query");
    const { pool } = await import("@/lib/db");
    closePool = pool.end.bind(pool);
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  });

  const hash = bcrypt.hashSync("Password123!", 4);
  const addUser = async (id: string, email: string, role: string, name: string, employer: string | null = null) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id)
       VALUES ($1, $2, '17000000', $3, 'approved', false, $4)`,
      [id, name, role, employer],
    );
  };

  beforeEach(async () => {
    process.env.DELEGATED_PERMISSIONS_ENABLED = "true";
    await db.query(`SELECT set_config('app.audit_prune', 'on', false)`);
    await db.query(`DELETE FROM public.audit_log`);
    await db.query(`SELECT set_config('app.audit_prune', '', false)`);
    await db.query(`TRUNCATE public.account_audit_log, public.permission_audit_log, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(SUPER, "super@example.test", "super-admin", "Super");
    await addUser(PADMIN, "padmin@example.test", "platform-admin", "Pat");
    await addUser(OWNER_A, "owner-a@example.test", "restaurant-owner", "Momo House");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ_A, OWNER_A]);
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner", "Tea Room");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Paro', 5, 10)`, [BIZ_B, OWNER_B]);
  });

  const put = (o: {
    action: string; category?: "audit" | "security"; biz?: string | null; role?: string | null; actor?: string | null;
    label?: string | null; at?: string; changes?: object; detail?: object; ip?: string | null; outcome?: string; ua?: string | null;
  }) =>
    db.query(
      `INSERT INTO public.audit_log (at, category, action, outcome, actor_id, actor_role, actor_label, business_id, changes, detail, ip, user_agent)
       VALUES (COALESCE($1::timestamptz, now()), $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12)`,
      [
        o.at ?? null, o.category ?? "audit", o.action, o.outcome ?? "success", o.actor ?? null, o.role ?? null, o.label ?? null,
        o.biz === undefined ? BIZ_A : o.biz, JSON.stringify(o.changes ?? {}), JSON.stringify(o.detail ?? {}), o.ip ?? null, o.ua ?? null,
      ],
    );

  const owner = (biz = BIZ_A, grants: string[] = []) => ({ role: "restaurant-owner", businessId: biz, grants });
  const adminA = (grants: string[] = []) => ({ role: "restaurant-admin", businessId: BIZ_A, grants });
  const superAdmin = { role: "super-admin", businessId: null, grants: [] as string[] };
  const platformAdmin = (grants: string[] = []) => ({ role: "platform-admin", businessId: null, grants });
  const actionsOf = async (viewer: Parameters<typeof query.listAuditEvents>[0], filters: Parameters<typeof query.listAuditEvents>[1] = {}) => {
    const r = await query.listAuditEvents(viewer, filters);
    if (!r.ok) throw new Error(r.error);
    return r.rows.map((x) => x.action);
  };

  describe("restaurant isolation", () => {
    it("shows an owner only their own restaurant, whatever the filters say", async () => {
      await put({ action: "menu.item.update", biz: BIZ_A });
      await put({ action: "menu.item.update", biz: BIZ_B });
      await put({ action: "restaurant.suspend", biz: null });
      expect(await actionsOf(owner(BIZ_A))).toEqual(["menu.item.update"]);
      const r = await query.listAuditEvents(owner(BIZ_A), { where: BIZ_B });
      expect(r.ok && r.rows.every((x) => x.businessId === BIZ_A)).toBe(true);
      const p = await query.listAuditEvents(owner(BIZ_A), { where: "platform" });
      expect(p.ok && p.rows.length).toBe(1);
      expect(await actionsOf(owner(BIZ_B))).toEqual(["menu.item.update"]);
    });

    it("refuses a restaurant viewer without a restaurant", async () => {
      expect(await query.listAuditEvents({ role: "restaurant-owner", businessId: null, grants: [] })).toEqual({ ok: false, error: "forbidden" });
    });

    it("refuses roles that have no activity permission", async () => {
      for (const role of ["waiter", "kitchen", "bar", "nobody"]) {
        expect(await query.listAuditEvents({ role, businessId: BIZ_A, grants: [] }), role).toEqual({ ok: false, error: "forbidden" });
      }
    });
  });

  describe("who sees which events", () => {
    beforeEach(async () => {
      await put({ action: "menu.item.update" });
      await put({ action: "payment.refund" });
      await put({ action: "settings.stations.update" });
      await put({ action: "account.create" });
      await put({ action: "permission.grant" });
      await put({ action: "auth.login.failure", category: "security", ip: null });
    });

    it("gives an owner every audit event and, with access-log:view by default, the staff sign-in security events", async () => {
      const audit = await actionsOf(owner(), { category: "audit" });
      expect(audit.sort()).toEqual(["account.create", "payment.refund", "menu.item.update", "permission.grant", "settings.stations.update"].sort());
      expect(await actionsOf(owner(), { category: "security" })).toEqual(["auth.login.failure"]);
    });

    it("gives a restaurant admin nothing without audit:view, and only events they hold the permission for with it", async () => {
      expect(await query.listAuditEvents(adminA(), {})).toEqual({ ok: false, error: "forbidden" });
      const seen = await actionsOf(adminA(["audit:view"]));
      expect(seen).not.toContain("account.create");
      expect(seen).not.toContain("permission.grant");
      expect(seen).not.toContain("auth.login.failure");
      // payment.refund appears only with the payment permission the registry names for it
      const need = (await import("@/lib/audit/events")).eventDef("payment.refund")?.adminSeeWith;
      expect(seen.includes("payment.refund")).toBe(need === undefined ? false : (await import("@/lib/auth/permissions")).canWith("restaurant-admin", need, []));
    });

    it("does not let audit:view open the security log", async () => {
      expect(await query.listAuditEvents(adminA(["audit:view"]), { category: "security" })).toEqual({ ok: false, error: "forbidden" });
    });

    it("ignores grants while delegation is off", async () => {
      process.env.DELEGATED_PERMISSIONS_ENABLED = "false";
      expect(await query.listAuditEvents(adminA(["audit:view"]), {})).toEqual({ ok: false, error: "forbidden" });
    });

    it("never returns an action the registry does not know, including unmapped legacy rows", async () => {
      await put({ action: "totally.new" });
      await db.query(`ALTER TABLE public.account_audit_log DROP CONSTRAINT IF EXISTS account_audit_log_action_check`);
      await db.query(`INSERT INTO public.account_audit_log (actor_id, actor_role, action, target_id, business_id) VALUES ($1, 'restaurant-owner', 'brand_new', gen_random_uuid(), $2)`, [OWNER_A, BIZ_A]);
      const seen = await actionsOf(superAdmin);
      expect(seen).not.toContain("totally.new");
      expect(seen).not.toContain("legacy.unmapped");
      expect(await actionsOf(owner())).not.toContain("legacy.unmapped");
    });
  });

  describe("platform viewers", () => {
    beforeEach(async () => {
      await put({ action: "signup.approve", biz: null, role: "super-admin", actor: SUPER, label: "Super" });
      await put({ action: "restaurant.features.update", biz: BIZ_A, role: "platform-admin", actor: PADMIN, label: "Pat" });
      await put({ action: "restaurant.suspend", biz: BIZ_A, role: "super-admin", actor: SUPER });
      await put({ action: "menu.item.update", biz: BIZ_A });
    });

    it("gives a platform admin nothing without platform:audit.view and only the fixed list with it", async () => {
      expect(await query.listAuditEvents(platformAdmin(), {})).toEqual({ ok: false, error: "forbidden" });
      expect((await actionsOf(platformAdmin(["platform:audit.view"]))).sort()).toEqual(["restaurant.features.update", "signup.approve"]);
    });

    it("reads only the last 90 days when no start date is given, and says so; a start date reaches further back; a restaurant is not windowed", async () => {
      await put({ action: "menu.item.update", at: "2020-01-02T00:00:00Z", label: "long ago" });
      await put({ action: "menu.item.create", label: "today" });
      const labels = (r: Awaited<ReturnType<typeof query.listAuditEvents>>) => (r.ok ? r.rows.map((x) => x.actorLabel) : []);
      const plain = await query.listAuditEvents(superAdmin, {});
      expect(labels(plain)).toContain("today");
      expect(labels(plain)).not.toContain("long ago");
      expect(plain.ok && plain.windowDays).toBe(90);
      const wide = await query.listAuditEvents(superAdmin, { from: "2019-12-01" });
      expect(labels(wide)).toContain("long ago");
      expect(wide.ok && wide.windowDays).toBeNull();
      const own = await query.listAuditEvents(owner(BIZ_A), {});
      expect(labels(own)).toContain("long ago");
      expect(own.ok && own.windowDays).toBeNull();
    });

    it("gives the super admin everything, with the restaurant's name", async () => {
      const r = await query.listAuditEvents(superAdmin, { category: "audit" });
      expect(r.ok && r.rows).toHaveLength(4);
      expect(r.ok && r.rows.find((x) => x.action === "menu.item.update")?.restaurant).toBe("Momo House");
      const t = await query.listAuditEvents(superAdmin, { where: BIZ_B });
      expect(t.ok && t.rows).toHaveLength(0);
    });

    it("lets the super admin open the security log and see IP and device there only", async () => {
      await put({ action: "auth.login.failure", category: "security", ip: "203.0.113.9", ua: "Chrome" });
      const r = await query.listAuditEvents(superAdmin, { category: "security" });
      expect(r.ok && r.rows).toMatchObject([{ action: "auth.login.failure", ip: "203.0.113.9", userAgent: "Chrome" }]);
      const a = await query.listAuditEvents(superAdmin, { category: "audit" });
      expect(a.ok && a.rows.every((x) => x.ip === null && x.userAgent === null)).toBe(true);
    });

    it("never shows IP or device to a restaurant owner, even on security rows", async () => {
      await put({ action: "auth.login.failure", category: "security", ip: "203.0.113.9", ua: "Chrome", role: "waiter", actor: WAITER_A });
      const r = await query.listAuditEvents(owner(), { category: "security" });
      expect(r.ok && r.rows).toHaveLength(1);
      expect(r.ok && r.rows[0]).toMatchObject({ ip: null, userAgent: null });
    });
  });

  describe("masking platform staff", () => {
    it("shows a restaurant 'Tho Zawa Sho team' and no id for a platform admin's action", async () => {
      await put({ action: "restaurant.suspend", role: "super-admin", actor: SUPER, label: "Super", biz: BIZ_A });
      const r = await query.listAuditEvents(owner(), {});
      expect(r.ok && r.rows).toMatchObject([{ actorLabel: "Tho Zawa Sho team", actorId: null, actorRole: "platform-team" }]);
      expect(JSON.stringify(r)).not.toContain(SUPER);
      expect(JSON.stringify(r)).not.toContain("Super");
    });

    it("does not let a restaurant find a platform admin by filtering on their id", async () => {
      await put({ action: "restaurant.suspend", role: "super-admin", actor: SUPER, biz: BIZ_A });
      const r = await query.listAuditEvents(owner(), { by: SUPER });
      expect(r.ok && r.rows).toHaveLength(0);
    });

    it("splits 'team' from 'staff'", async () => {
      await put({ action: "restaurant.suspend", role: "super-admin", actor: SUPER, biz: BIZ_A });
      await put({ action: "menu.item.update", role: "restaurant-admin", actor: ADMIN_A, label: "Aum", biz: BIZ_A });
      expect(await actionsOf(owner(), { by: "team" })).toEqual(["restaurant.suspend"]);
      expect(await actionsOf(owner(), { by: "staff" })).toEqual(["menu.item.update"]);
      expect(await actionsOf(owner(), { by: ADMIN_A })).toEqual(["menu.item.update"]);
    });
  });

  describe("fields", () => {
    it("returns only the keys the registry allows, also for rows already stored", async () => {
      await put({
        action: "menu.item.update",
        changes: { price: { from: 1, to: 2 }, secret_note: "x" },
        detail: { why: "y", password_hash: "z" },
      });
      const r = await query.listAuditEvents(owner(), {});
      const row = r.ok ? r.rows[0] : null;
      expect(Object.keys(row?.changes ?? {})).not.toContain("secret_note");
      expect(JSON.stringify(row)).not.toMatch(/password_hash|secret_note/);
    });
  });

  describe("filters", () => {
    it("filters by group, outcome and date, and ignores malformed values", async () => {
      await put({ action: "menu.item.update", at: "2026-03-01T10:00:00Z" });
      await put({ action: "payment.refund", at: "2026-03-02T10:00:00Z", outcome: "denied" });
      await put({ action: "table.create", at: "2026-03-03T10:00:00Z" });
      expect(await actionsOf(owner(), { group: "menu" })).toEqual(["menu.item.update"]);
      expect(await actionsOf(owner(), { outcome: "denied" })).toEqual(["payment.refund"]);
      expect(await actionsOf(owner(), { from: "2026-03-02", to: "2026-03-02" })).toEqual(["payment.refund"]);
      expect((await actionsOf(owner(), { from: "2026-02-30", to: "garbage", group: "nope", outcome: "weird" })).length).toBe(3);
    });
  });

  describe("dates are days in the app's time zone", () => {
    it("puts 19:00 UTC on the next calendar day in Bhutan, and counts 'to' inclusively", async () => {
      await put({ action: "menu.item.update", at: "2026-03-01T19:00:00Z" }); // 2026-03-02 01:00 in Asia/Thimphu (UTC+6)
      await put({ action: "table.create", at: "2026-03-01T17:59:00Z" }); // 2026-03-01 23:59 in Thimphu
      expect(await actionsOf(owner(), { from: "2026-03-02", to: "2026-03-02" })).toEqual(["menu.item.update"]);
      expect(await actionsOf(owner(), { from: "2026-03-01", to: "2026-03-01" })).toEqual(["table.create"]);
      expect((await actionsOf(owner(), { from: "2026-03-01", to: "2026-03-02" })).sort()).toEqual(["menu.item.update", "table.create"]);
    });
  });

  describe("paging", () => {
    it("pages newest first across the three sources, without a gap or a repeat, at microsecond ties", async () => {
      // 70 rows share a single instant down to the microsecond: only the tie-break on feed_id can order them.
      await db.query(
        `INSERT INTO public.audit_log (at, category, action, business_id)
         SELECT '2026-03-01 10:00:00.123456+00', 'audit', 'menu.item.update', $1 FROM generate_series(1, 70)`,
        [BIZ_A],
      );
      await db.query(
        `INSERT INTO public.account_audit_log (at, actor_id, actor_role, action, target_id, business_id)
         SELECT '2026-03-01 10:00:00.123456+00', $1, 'restaurant-owner', 'create', gen_random_uuid(), $2 FROM generate_series(1, 20)`,
        [OWNER_A, BIZ_A],
      );
      await db.query(
        `INSERT INTO public.permission_audit_log (at, actor_id, actor_role, business_id, role, permission, granted)
         SELECT '2026-03-01 10:00:00.123457+00', $1, 'restaurant-owner', $2, 'waiter', 'table:manage', true FROM generate_series(1, 15)`,
        [OWNER_A, BIZ_A],
      );
      await put({ action: "table.create", at: "2026-03-02T00:00:00Z" });

      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const r = await query.listAuditEvents(owner(), { cursor, pageSize: 25 });
        if (!r.ok) throw new Error(r.error);
        seen.push(...r.rows.map((x) => x.feedId));
        cursor = r.nextCursor ?? undefined;
        pages++;
      } while (cursor && pages < 20);
      expect(seen).toHaveLength(106);
      expect(new Set(seen).size).toBe(106);
      expect(pages).toBe(5);
      expect(seen[0]).toMatch(/^a:/); // the newest row first
      // newest-first by time: the 15 permission rows (…457) come right after the single 03-02 row
      expect(seen.slice(1, 16).every((id) => id.startsWith("perm:"))).toBe(true);
    });

    it("refuses a cursor it did not make", async () => {
      for (const cursor of ["nonsense", Buffer.from(JSON.stringify({ t: "2026-01-01", f: "a:1" })).toString("base64url"), Buffer.from(JSON.stringify({ t: "2026-01-01T00:00:00.000000Z", f: "x'; DROP TABLE" })).toString("base64url")]) {
        expect(await query.listAuditEvents(owner(), { cursor })).toEqual({ ok: false, error: "bad_cursor" });
      }
    });

    it("clamps the page size", async () => {
      await db.query(`INSERT INTO public.audit_log (category, action, business_id) SELECT 'audit', 'menu.item.update', $1 FROM generate_series(1, 130)`, [BIZ_A]);
      const big = await query.listAuditEvents(owner(), { pageSize: 10_000 });
      expect(big.ok && big.rows).toHaveLength(100);
      const none = await query.listAuditEvents(owner(), { pageSize: 0 });
      expect(none.ok && none.rows.length).toBe(50);
    });
  });

  it("round-trips a cursor", () => {
    const c = { t: "2026-03-01T10:00:00.123456Z", f: "a:5" };
    expect(query.decodeCursor(query.encodeCursor(c))).toEqual(c);
  });
});
