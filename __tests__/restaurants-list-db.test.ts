import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// The platform's Restaurants list (GET /api/admin/restaurants): an approved owner who has not finished setting up the
// restaurant is listed and marked, a pending one is not (the Pending Registrations page has them), a set-up restaurant
// is listed with its details. Runs with TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/auth/roles", () => ({ requirePermissionForRoute: vi.fn(async () => ({ ok: true, userId: "u", businessId: "", role: "super-admin" })) }));

interface Listed {
  businessName: string;
  subscription: { plan: string } | null;
}

const ID = (n: number) => `33333333-0000-0000-0000-${String(n).padStart(12, "0")}`;

suite("platform Restaurants list (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let GET: () => Promise<Response>;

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

    const owner = async (n: number, name: string, status: string, withBusiness: boolean) => {
      await db.query("INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'x')", [ID(n), `o${n}@example.test`]);
      await db.query("INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, $2, '17000000', 'restaurant-owner', $3, false)", [ID(n), name, status]);
      if (withBusiness) await db.query("INSERT INTO public.business_information (user_id, business_type, location) VALUES ($1, 'cafe', 'Thimphu')", [ID(n)]);
    };
    await owner(1, "Set Up Cafe", "approved", true);
    await owner(2, "Approved Not Set Up", "approved", false);
    await owner(3, "Pending Bistro", "pending", false);
    await owner(4, "Suspended Place", "rejected", true);
    await owner(5, "Rejected Never Set Up", "rejected", false);
    await owner(6, "Pending With Business", "pending", true);

    GET = (await import("@/app/api/admin/restaurants/route")).GET as () => Promise<Response>;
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

  it("lists set-up restaurants and approved owners who have not finished setup, and marks the difference", async () => {
    const body = await (await GET()).json();
    const byName = new Map<string, Listed>(body.data.restaurants.map((r: Listed) => [r.businessName, r]));
    expect(byName.get("Set Up Cafe")).toMatchObject({ setupComplete: true, status: "active", location: "Thimphu" });
    expect(byName.get("Approved Not Set Up")).toMatchObject({ setupComplete: false, status: "active", businessId: null, customerOrdering: false });
    expect(byName.get("Suspended Place")).toMatchObject({ setupComplete: true, status: "suspended" });
    expect(byName.get("Pending With Business")).toMatchObject({ setupComplete: true, status: "inactive" }); // unchanged from before
  });

  it("does not list a pending or rejected owner who never set up (they are on the Pending Registrations page, or gone)", async () => {
    const body = await (await GET()).json();
    const names = body.data.restaurants.map((r: Listed) => r.businessName);
    expect(names).not.toContain("Pending Bistro");
    expect(names).not.toContain("Rejected Never Set Up");
  });

  it("still lists the restaurants, without a plan, when the subscriptions cannot be read", async () => {
    const listed = async () => (await (await GET()).json()).data.restaurants.map((r: Listed) => [r.businessName, r.subscription?.plan ?? null]);
    const before = await listed();
    expect(before).toContainEqual(["Set Up Cafe", "premium"]);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.query("ALTER TABLE public.subscriptions RENAME COLUMN renewal_day TO not_there_yet"); // as before migration 067
    try {
      expect(await listed()).toEqual(before.map(([name]: [string]) => [name, null]));
      expect(logged).toHaveBeenCalledWith("Error reading the restaurants' plans:", expect.anything());
    } finally {
      await db.query("ALTER TABLE public.subscriptions RENAME COLUMN not_there_yet TO renewal_day");
      logged.mockRestore();
    }
  });

  it("counts them in the stats, and reports how many are waiting on setup", async () => {
    const { stats } = (await (await GET()).json()).data;
    expect(stats.total).toBe(4);
    expect(stats.setupPending).toBe(1);
  });
});
