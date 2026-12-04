import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The super admin's account history across every restaurant: the query (scope, pages, what it leaves out) and the
// action's guard. Runs with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
const guard = vi.hoisted(() => ({ result: { ok: true, userId: "u", businessId: "", role: "super-admin" } as any }));
vi.mock("@/lib/auth/roles", () => ({ requirePermission: vi.fn(async () => guard.result) }));

const ID = (n: number) => `44444444-0000-0000-0000-${String(n).padStart(12, "0")}`;

suite("platform account history (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let actions: typeof import("@/lib/actions/audit/actions");
  let accounts: typeof import("@/lib/auth/accounts");
  const biz: Record<string, string> = {};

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
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql") && f !== "002_seed.sql").sort()) await db.query(readFileSync(path.join(dir, f), "utf8"));

    for (const [n, name] of [[1, "Alpha Cafe"], [2, "Beta Bistro"]] as const) {
      await db.query("INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')", [ID(n), `o${n}@example.test`]);
      await db.query("INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, $2, '17000000', 'restaurant-owner', 'approved', false)", [ID(n), name]);
      biz[name] = (await db.query("INSERT INTO public.business_information (user_id, business_type, location) VALUES ($1, 'cafe', 'x') RETURNING id", [ID(n)])).rows[0].id;
    }
    // Alpha: 120 changes (so there is more than one page), Beta: 2, platform: 3 (no restaurant).
    const row = (business: string | null, i: number, action = "create", secsAgo = i) =>
      db.query(
        `INSERT INTO public.account_audit_log (at, actor_id, actor_role, action, target_id, target_label, business_id, to_role, detail)
         VALUES (now() - make_interval(secs => $1), $2, 'restaurant-owner', $3, $4, $5, $6, 'waiter', '{"secret":"detail"}')`,
        [secsAgo, ID(1), action, ID(1000 + i), `person${i}`, business],
      );
    for (let i = 0; i < 120; i++) await row(biz["Alpha Cafe"], i);
    for (let i = 200; i < 202; i++) await row(biz["Beta Bistro"], i, "create", (i - 200) * 0.01); // the newest, so page one has all three kinds
    for (let i = 300; i < 303; i++) await row(null, i, "recovery", (i - 300) * 0.01 + 0.05);

    actions = await import("@/lib/actions/audit/actions");
    accounts = await import("@/lib/auth/accounts");
    const mod = await import("@/lib/db");
    closePool = mod.pool.end.bind(mod.pool);
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  });
  beforeEach(() => {
    guard.result = { ok: true, userId: "u", businessId: "", role: "super-admin" };
  });

  it("shows every restaurant and the platform, newest first, with the restaurant's name", async () => {
    const r = await accounts.listPlatformAccountHistory();
    expect(r.entries).toHaveLength(accounts.AUDIT_PAGE_SIZE);
    expect(r.hasMore).toBe(true);
    const times = r.entries.map((e) => new Date(e.at).getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(new Set(r.entries.map((e) => e.restaurant))).toEqual(new Set(["Alpha Cafe", "Beta Bistro", null]));
  });

  it("filters to one restaurant, or to the platform itself", async () => {
    const beta = await accounts.listPlatformAccountHistory({ scope: biz["Beta Bistro"] });
    expect(beta.entries).toHaveLength(2);
    expect(beta.entries.every((e) => e.restaurant === "Beta Bistro")).toBe(true);
    expect(beta.hasMore).toBe(false);
    const platform = await accounts.listPlatformAccountHistory({ scope: "platform" });
    expect(platform.entries).toHaveLength(3);
    expect(platform.entries.every((e) => e.restaurant === null && e.action === "recovery")).toBe(true);
  });

  it("pages through everything exactly once", async () => {
    const seen = new Set<string>();
    let page = 1;
    for (;;) {
      const r = await accounts.listPlatformAccountHistory({ page });
      r.entries.forEach((e) => seen.add(e.id));
      if (!r.hasMore) break;
      page++;
    }
    expect(seen.size).toBe(125);
    expect(page).toBe(3);
  });

  it("a made-up or hostile scope or page falls back to everything, never reaching the SQL", async () => {
    for (const scope of ["'; DROP TABLE account_audit_log; --", "not-a-uuid", "", "ALL"]) {
      expect((await accounts.listPlatformAccountHistory({ scope })).entries).toHaveLength(accounts.AUDIT_PAGE_SIZE);
    }
    expect((await accounts.listPlatformAccountHistory({ page: -5 })).page).toBe(1);
    expect((await accounts.listPlatformAccountHistory({ page: Number.NaN })).page).toBe(1);
    expect((await db.query("SELECT count(*)::int AS n FROM public.account_audit_log")).rows[0].n).toBe(125);
  });

  it("never returns who did it (an id) or the detail column", async () => {
    const r = await accounts.listPlatformAccountHistory();
    for (const e of r.entries) {
      expect(Object.keys(e).sort()).toEqual(["action", "actor_role", "at", "from_role", "id", "restaurant", "target_label", "to_role"]);
    }
    expect(JSON.stringify(r)).not.toContain("secret");
  });

  it("the action returns the restaurants for the filter and keeps only a known scope", async () => {
    const all = await actions.getPlatformAccountHistory({});
    expect(all.success && all.audit.restaurants.map((x) => x.name)).toEqual(["Alpha Cafe", "Beta Bistro"]);
    const beta = await actions.getPlatformAccountHistory({ scope: biz["Beta Bistro"] });
    expect(beta.success && beta.audit.scope).toBe(biz["Beta Bistro"]);
    const unknown = await actions.getPlatformAccountHistory({ scope: ID(999) });
    expect(unknown.success && unknown.audit.scope).toBe("all");
  });

  it("is refused to anyone without the permission, and reads nothing", async () => {
    guard.result = { ok: false, error: "Access denied" };
    const spy = vi.spyOn(accounts, "listPlatformAccountHistory");
    expect(await actions.getPlatformAccountHistory({})).toEqual({ success: false, error: "Access denied" });
    expect(spy).not.toHaveBeenCalled();
  });
});
