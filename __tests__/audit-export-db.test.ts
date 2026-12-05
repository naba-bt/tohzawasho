import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The CSV export against a REAL Postgres (docs/plans/audit-logging.md, 9.2 and test 4): super admin only, a required range, a cap,
// the same projection as the page, and the `audit.export` record written BEFORE the file exists. Runs with TEST_DATABASE_ADMIN_URL.

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const SUPER = "11111111-0000-0000-0000-000000000001";
const PADMIN = "11111111-0000-0000-0000-000000000002";
const OWNER_A = "11111111-0000-0000-0000-0000000000a1";
const BIZ_A = "22222222-0000-0000-0000-00000000000a";

suite("exporting the activity log (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let exporter: typeof import("@/lib/audit/export");
  let csv: typeof import("@/lib/audit/csv");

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
    exporter = await import("@/lib/audit/export");
    csv = await import("@/lib/audit/csv");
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
  const addUser = async (id: string, email: string, role: string, name: string) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(`INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, $2, '17000000', $3, 'approved', false)`, [id, name, role]);
  };

  beforeEach(async () => {
    process.env.DELEGATED_PERMISSIONS_ENABLED = "true";
    await db.query(`SELECT set_config('app.audit_prune', 'on', false)`);
    await db.query(`DELETE FROM public.audit_log`);
    await db.query(`SELECT set_config('app.audit_prune', '', false)`);
    await db.query(`TRUNCATE public.account_audit_log, public.permission_audit_log, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(SUPER, "super@example.test", "super-admin", "Super");
    await addUser(PADMIN, "padmin@example.test", "platform-admin", "Pat");
    await addUser(OWNER_A, "owner-a@example.test", "restaurant-owner", "=Momo House");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ_A, OWNER_A]);
  });

  const superViewer = { role: "super-admin", businessId: null, grants: [] as string[] };
  const ctx = { actorId: SUPER, actorRole: "super-admin", actorLabel: "Super", businessId: null, requestId: "req-12345678", ip: "203.0.113.9", userAgent: "ua" };
  const range = { category: "audit" as const, from: "2026-01-01", to: "2026-12-31" };
  const put = (action: string, at = "2026-03-01T10:00:00Z", extra: { category?: string; ip?: string | null } = {}) =>
    db.query(`INSERT INTO public.audit_log (at, category, action, business_id, ip) VALUES ($1, $2, $3, $4, $5)`, [at, extra.category ?? "audit", action, BIZ_A, extra.ip ?? null]);
  const exportRows = async () => (await db.query(`SELECT * FROM public.audit_log WHERE action = 'audit.export' ORDER BY id`)).rows;

  it("records the export and returns the file, with a restaurant name that cannot run in a spreadsheet", async () => {
    await put("menu.item.update");
    const result = await exporter.exportActivity(ctx, superViewer, { ...range, group: "menu" });
    expect(result.ok && result.rows).toBe(1);
    if (!result.ok) return;
    expect(result.csv.startsWith(csv.CSV_BOM)).toBe(true);
    expect(result.csv).toContain("'=Momo House");
    const [row] = await exportRows();
    expect(row).toMatchObject({ category: "audit", actor_id: SUPER, actor_role: "super-admin", business_id: null, ip: null, user_agent: null });
    expect(row.detail).toMatchObject({ rows: 1, group: "menu", from: "2026-01-01", to: "2026-12-31", where: "all" });
  });

  it("refuses anyone but the super admin, and leaves no record", async () => {
    await put("signup.approve");
    for (const viewer of [
      { role: "platform-admin", businessId: null, grants: ["platform:audit.view"] },
      { role: "restaurant-owner", businessId: BIZ_A, grants: [] },
      { role: "waiter", businessId: BIZ_A, grants: [] },
    ]) {
      expect(await exporter.exportActivity(ctx, viewer, range), viewer.role).toEqual({ ok: false, error: "forbidden" });
    }
    expect(await exportRows()).toHaveLength(0);
  });

  it("requires a date range", async () => {
    for (const filters of [{ category: "audit" as const }, { category: "audit" as const, from: "2026-01-01" }, { category: "audit" as const, to: "2026-01-01" }, { category: "audit" as const, from: "x", to: "y" }]) {
      expect(await exporter.exportActivity(ctx, superViewer, filters)).toEqual({ ok: false, error: "range_required" });
    }
    expect(await exportRows()).toHaveLength(0);
  });

  it("is fail-closed: when the record cannot be written there is no file", async () => {
    await put("menu.item.update");
    await db.query(`ALTER TABLE public.audit_log RENAME TO audit_log_away`);
    try {
      await expect(exporter.exportActivity(ctx, superViewer, range)).rejects.toThrow();
    } finally {
      await db.query(`ALTER TABLE public.audit_log_away RENAME TO audit_log`);
    }
    expect(await exportRows()).toHaveLength(0);
  });

  it("stops at 10,000 rows and says it was capped", async () => {
    await db.query(`INSERT INTO public.audit_log (at, category, action, business_id) SELECT '2026-03-01T10:00:00Z'::timestamptz + (g || ' seconds')::interval, 'audit', 'menu.item.update', $1 FROM generate_series(1, 10005) g`, [BIZ_A]);
    const result = await exporter.exportActivity(ctx, superViewer, range);
    expect(result.ok && result.rows).toBe(10_000);
    expect(result.ok && result.capped).toBe(true);
    const [row] = await exportRows();
    expect(row.detail).toMatchObject({ rows: 10_000 });
  });

  it("is not capped at exactly 10,000", async () => {
    await db.query(`INSERT INTO public.audit_log (at, category, action, business_id) SELECT '2026-03-01T10:00:00Z'::timestamptz + (g || ' seconds')::interval, 'audit', 'menu.item.update', $1 FROM generate_series(1, 10000) g`, [BIZ_A]);
    const result = await exporter.exportActivity(ctx, superViewer, range);
    expect(result.ok && [result.rows, result.capped]).toEqual([10_000, false]);
  });

  it("exports the security log with IP only through the super admin's projection", async () => {
    await put("auth.login.failure", "2026-03-01T10:00:00Z", { category: "security", ip: "203.0.113.9" });
    const result = await exporter.exportActivity(ctx, superViewer, { ...range, category: "security" });
    expect(result.ok && result.csv).toContain("203.0.113.9");
  });

  it("does not export the export's own record twice: a second export lists the first", async () => {
    await put("menu.item.update");
    await exporter.exportActivity(ctx, superViewer, range);
    const second = await exporter.exportActivity(ctx, superViewer, range);
    expect(second.ok && second.rows).toBe(2);
    expect(second.ok && second.csv).toContain("exported the activity log");
  });
});
