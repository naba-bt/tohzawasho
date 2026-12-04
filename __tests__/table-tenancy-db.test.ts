import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// A restaurant admin runs the tables of THEIR restaurant, and only that one. The restaurant comes from the guard,
// never from the request, so a table id from another restaurant must find nothing: it is not listed, changed,
// archived, re-keyed or turned into a QR code. Runs against a real Postgres (TEST_DATABASE_ADMIN_URL, `npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const who = vi.hoisted(() => ({ role: "restaurant-admin" as string, userId: "11111111-0000-0000-0000-0000000000a2", businessId: "22222222-0000-0000-0000-00000000000a" }));

vi.mock("@/lib/auth/business", () => ({
  getCurrentUserContext: async () => ({ userId: who.userId, role: who.role, businessId: who.businessId }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: () => unknown) => fn }));

const OWNER_A = "11111111-0000-0000-0000-0000000000a1";
const ADMIN_A = "11111111-0000-0000-0000-0000000000a2";
const WAITER_A = "11111111-0000-0000-0000-0000000000a4";
const OWNER_B = "11111111-0000-0000-0000-0000000000b1";
const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const TABLE_A = "33333333-0000-0000-0000-00000000000a";
const TABLE_B = "33333333-0000-0000-0000-00000000000b";

suite("table actions across restaurants (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let tables: typeof import("@/lib/actions/table/actions");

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
    tables = await import("@/lib/actions/table/actions");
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

  const hash = bcrypt.hashSync("Password123!", 4);
  const addUser = async (id: string, email: string, role: string, employer: string | null = null) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id) VALUES ($1, $2, '17000000', $3, 'approved', false, $4)`,
      [id, email, role, employer],
    );
  };

  beforeEach(async () => {
    await db.query(`TRUNCATE public.restaurant_tables, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(OWNER_A, "owner-a@example.test", "restaurant-owner");
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10), ($3, $4, 'cafe', 'Paro', 5, 10)`, [BIZ_A, OWNER_A, BIZ_B, OWNER_B]);
    await addUser(ADMIN_A, "admin-a@example.test", "restaurant-admin", BIZ_A);
    await addUser(WAITER_A, "waiter_a@tzs.internal", "waiter", BIZ_A);
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, '1'), ($3, $4, '1')`, [TABLE_A, BIZ_A, TABLE_B, BIZ_B]);
    Object.assign(who, { role: "restaurant-admin", userId: ADMIN_A, businessId: BIZ_A });
  });

  const row = async (id: string) => (await db.query(`SELECT * FROM public.restaurant_tables WHERE id = $1`, [id])).rows[0];

  it("a restaurant admin lists, creates, renames and archives their own tables", async () => {
    expect((await tables.getTables()).tables?.map((t) => t.id)).toEqual([TABLE_A]);
    const created = await tables.createTable({ table_number: "2" } as never);
    expect(created.success).toBe(true);
    expect((await row(created.table!.id)).business_id).toBe(BIZ_A);
    expect((await tables.updateTable(TABLE_A, { table_number: "7" } as never)).success).toBe(true);
    expect((await row(TABLE_A)).table_number).toBe("7");
    expect((await tables.deleteTable(created.table!.id)).success).toBe(true);
    expect((await row(created.table!.id)).archived_at).not.toBeNull();
  });

  it("another restaurant's table is not listed, changed, archived, re-keyed or turned into a QR code", async () => {
    const before = await row(TABLE_B);
    expect((await tables.getTables()).tables?.some((t) => t.id === TABLE_B)).toBe(false);
    expect((await tables.updateTable(TABLE_B, { table_number: "hijacked", is_active: false } as never)).success).toBe(false);
    expect((await tables.deleteTable(TABLE_B)).success).toBe(false);
    expect((await tables.replaceTableQR(TABLE_B)).success).toBe(false);
    expect((await tables.generateTableQRCode(TABLE_B)).success).toBe(false);
    expect((await tables.generateTableQRCodeWithTemplate(TABLE_B)).success).toBe(false);
    expect(await row(TABLE_B)).toEqual(before);
  });

  it("the same applies to the owner, and a table number may repeat in two restaurants", async () => {
    Object.assign(who, { role: "restaurant-owner", userId: OWNER_A });
    expect((await tables.deleteTable(TABLE_B)).success).toBe(false);
    expect((await row(TABLE_B)).archived_at).toBeNull();
    expect((await tables.createTable({ table_number: "5" } as never)).success).toBe(true);
    Object.assign(who, { userId: OWNER_B, businessId: BIZ_B });
    expect((await tables.createTable({ table_number: "5" } as never)).success).toBe(true);
  });

  it.each(["waiter", "kitchen", "bar", "platform-admin", "super-admin"])("%s changes nothing", async (role) => {
    Object.assign(who, { role, userId: WAITER_A, businessId: ["platform-admin", "super-admin"].includes(role) ? "" : BIZ_A });
    const before = await row(TABLE_A);
    expect((await tables.getTables()).success).toBe(false);
    expect((await tables.createTable({ table_number: "99" } as never)).success).toBe(false);
    expect((await tables.updateTable(TABLE_A, { table_number: "x" } as never)).success).toBe(false);
    expect((await tables.deleteTable(TABLE_A)).success).toBe(false);
    expect((await tables.replaceTableQR(TABLE_A)).success).toBe(false);
    expect(await row(TABLE_A)).toEqual(before);
    expect((await db.query(`SELECT 1 FROM public.restaurant_tables WHERE table_number = '99'`)).rowCount).toBe(0);
  });
});
