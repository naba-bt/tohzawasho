import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Owner-configurable permissions (phase 1b) against a REAL Postgres: the two grants tables, who may change a grant, what a
// change leaves behind (an audit row), isolation between restaurants, and the cascade. Runs with TEST_DATABASE_ADMIN_URL
// (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const SUPER = "11111111-0000-0000-0000-000000000001";
const PLATFORM_ADMIN = "11111111-0000-0000-0000-000000000002";
const OWNER_A = "11111111-0000-0000-0000-0000000000a1";
const ADMIN_A = "11111111-0000-0000-0000-0000000000a2";
const WAITER_A = "11111111-0000-0000-0000-0000000000a4";
const OWNER_B = "11111111-0000-0000-0000-0000000000b1";
const WAITER_B = "11111111-0000-0000-0000-0000000000b4";
const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";

suite("delegated permissions (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let grants: typeof import("@/lib/auth/grants");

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
    grants = await import("@/lib/auth/grants");
    closePool = (await import("@/lib/db")).pool.end.bind((await import("@/lib/db")).pool);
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
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id)
       VALUES ($1, $2, '17000000', $3, 'approved', false, $4)`,
      [id, email, role, employer],
    );
  };

  beforeEach(async () => {
    await db.query(`TRUNCATE public.business_role_permissions, public.platform_role_permissions, public.permission_audit_log, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(SUPER, "super@example.test", "super-admin");
    await addUser(PLATFORM_ADMIN, "padmin@example.test", "platform-admin");
    await addUser(OWNER_A, "owner-a@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ_A, OWNER_A]);
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Paro', 5, 10)`, [BIZ_B, OWNER_B]);
    await addUser(ADMIN_A, "admin-a@example.test", "restaurant-admin", BIZ_A);
    await addUser(WAITER_A, "waiter_a@tzs.internal", "waiter", BIZ_A);
    await addUser(WAITER_B, "waiter_b@tzs.internal", "waiter", BIZ_B);
    process.env.DELEGATED_PERMISSIONS_ENABLED = "true";
  });

  const ownerA = { userId: OWNER_A, role: "restaurant-owner", businessId: BIZ_A };
  const ownerB = { userId: OWNER_B, role: "restaurant-owner", businessId: BIZ_B };
  const adminA = { userId: ADMIN_A, role: "restaurant-admin", businessId: BIZ_A };
  const waiterA = { userId: WAITER_A, role: "waiter", businessId: BIZ_A };
  const superAdmin = { userId: SUPER, role: "super-admin", businessId: "" };
  const platformAdmin = { userId: PLATFORM_ADMIN, role: "platform-admin", businessId: "" };

  const stored = async (biz = BIZ_A) => (await db.query(`SELECT role, permission FROM public.business_role_permissions WHERE business_id = $1 ORDER BY role, permission`, [biz])).rows;
  const platformStored = async () => (await db.query(`SELECT role, permission FROM public.platform_role_permissions ORDER BY permission`)).rows;
  const audits = async () => (await db.query(`SELECT * FROM public.permission_audit_log ORDER BY at, id`)).rows;
  const on = (role: string, permission: string) => ({ role, permission, granted: true });
  const off = (role: string, permission: string) => ({ role, permission, granted: false });

  describe("the owner's grants", () => {
    it("turns a permission on for the waiters of their own restaurant, with an audit row", async () => {
      expect(await grants.setGrant(ownerA, on("waiter", "session:answer"))).toEqual({ ok: true, changed: true });
      expect(await stored()).toEqual([{ role: "waiter", permission: "session:answer" }]);
      expect(await audits()).toMatchObject([{ actor_id: OWNER_A, actor_role: "restaurant-owner", business_id: BIZ_A, role: "waiter", permission: "session:answer", granted: true }]);
      expect(await grants.readGrants("waiter", BIZ_A)).toEqual(["session:answer"]);
    });

    it("turns it off again by removing the row, and audits that too", async () => {
      await grants.setGrant(ownerA, on("waiter", "payment:record"));
      expect(await grants.setGrant(ownerA, off("waiter", "payment:record"))).toEqual({ ok: true, changed: true });
      expect(await stored()).toEqual([]);
      expect(await audits()).toMatchObject([{ permission: "payment:record", granted: true }, { permission: "payment:record", granted: false }]);
    });

    it("changes and audits nothing when the grant is already as asked", async () => {
      await grants.setGrant(ownerA, on("waiter", "table:manage"));
      expect(await grants.setGrant(ownerA, on("waiter", "table:manage"))).toEqual({ ok: true, changed: false });
      expect(await grants.setGrant(ownerA, off("waiter", "menu:edit"))).toEqual({ ok: true, changed: false });
      expect(await audits()).toHaveLength(1);
    });

    it("keeps one restaurant's grants out of another's", async () => {
      await grants.setGrant(ownerA, on("waiter", "session:answer"));
      expect(await grants.readGrants("waiter", BIZ_B)).toEqual([]);
      await grants.setGrant(ownerB, on("waiter", "analytics:view"));
      expect(await stored(BIZ_A)).toEqual([{ role: "waiter", permission: "session:answer" }]);
      expect(await stored(BIZ_B)).toEqual([{ role: "waiter", permission: "analytics:view" }]);
      expect(await grants.listGrants(ownerA)).toMatchObject({ waiter: ["session:answer"] });
      expect((await grants.listGrantHistory(ownerA)).map((h) => h.permission)).toEqual(["session:answer"]);
      expect((await grants.listGrantHistory(ownerB)).map((h) => h.permission)).toEqual(["analytics:view"]);
    });

    it("always acts on the actor's own restaurant: the business is never taken from the input", async () => {
      await grants.setGrant(ownerA, { role: "waiter", permission: "session:answer", granted: true, businessId: BIZ_B } as never);
      expect(await stored(BIZ_B)).toEqual([]);
      expect(await stored(BIZ_A)).toHaveLength(1);
    });
  });

  describe("who may change a grant", () => {
    it("refuses a restaurant admin, a waiter and a platform admin, and stores nothing", async () => {
      for (const actor of [adminA, waiterA, platformAdmin]) {
        expect(await grants.setGrant(actor, on("waiter", "session:answer")), actor.role).toEqual({ ok: false, error: "You do not have permission to do this" });
      }
      expect(await stored()).toEqual([]);
      expect(await audits()).toEqual([]);
    });

    it("refuses the owner granting outside the ceiling or to a role it does not reach", async () => {
      const refused = "That permission cannot be given to this role";
      for (const bad of [
        on("kitchen", "session:answer"), // not listed for kitchen
        on("waiter", "restaurant-admin:manage"), // fixed
        on("waiter", "permissions:delegate"), // fixed
        on("restaurant-admin", "staff:manage"), // an admin already holds it, nothing to grant
        on("restaurant-owner", "session:answer"), // their own level
        on("waiter", "restaurant:suspend"), // a platform permission
        on("platform-admin", "restaurant:suspend"), // a role outside their restaurant
        on("super-admin", "session:answer"),
        on("waiter", "no-such-permission"),
        on("nobody", "session:answer"),
      ]) {
        expect(await grants.setGrant(ownerA, bad), JSON.stringify(bad)).toEqual({ ok: false, error: refused });
      }
      expect(await stored()).toEqual([]);
      expect(await audits()).toEqual([]);
    });

    it("refuses a restaurant owner granting a platform permission, and the super admin a restaurant one", async () => {
      expect((await grants.setGrant(ownerA, on("platform-admin", "restaurant:suspend"))).ok).toBe(false);
      expect((await grants.setGrant(superAdmin, on("waiter", "session:answer"))).ok).toBe(false);
      expect(await platformStored()).toEqual([]);
      expect(await stored()).toEqual([]);
    });

    it("refuses an actor whose role has changed since the guard ran", async () => {
      await db.query(`UPDATE public.user_profiles SET role = 'waiter', employer_business_id = $2 WHERE id = $1`, [OWNER_A, BIZ_A]);
      expect(await grants.setGrant(ownerA, on("waiter", "session:answer"))).toEqual({ ok: false, error: "You do not have permission to do this" });
      expect(await stored()).toEqual([]);
    });

    it("is switched off by the flag: nothing is stored, and nothing stored is read", async () => {
      await grants.setGrant(ownerA, on("waiter", "session:answer"));
      process.env.DELEGATED_PERMISSIONS_ENABLED = "false";
      expect(await grants.readGrants("waiter", BIZ_A)).toEqual([]);
      expect(await grants.setGrant(ownerA, on("waiter", "payment:record"))).toEqual({ ok: false, error: "Extra permissions are not turned on yet" });
      expect(await stored()).toEqual([{ role: "waiter", permission: "session:answer" }]);
    });
  });

  describe("the super admin's grants to platform admins", () => {
    it("lets the super admin allow restaurant suspension, platform-wide, audited with no restaurant", async () => {
      expect(await grants.setGrant(superAdmin, on("platform-admin", "restaurant:suspend"))).toEqual({ ok: true, changed: true });
      expect(await platformStored()).toEqual([{ role: "platform-admin", permission: "restaurant:suspend" }]);
      expect(await grants.readGrants("platform-admin", "")).toEqual(["restaurant:suspend"]);
      expect(await audits()).toMatchObject([{ actor_id: SUPER, actor_role: "super-admin", business_id: null, role: "platform-admin", permission: "restaurant:suspend", granted: true }]);
      expect(await grants.listGrants(superAdmin)).toEqual({ "platform-admin": ["restaurant:suspend"] });
      expect((await grants.listGrantHistory(superAdmin)).map((h) => h.permission)).toEqual(["restaurant:suspend"]);
      expect(await grants.setGrant(superAdmin, off("platform-admin", "restaurant:suspend"))).toEqual({ ok: true, changed: true });
      expect(await platformStored()).toEqual([]);
    });

    it("refuses the super admin granting what is fixed, and a platform admin changing anything", async () => {
      expect((await grants.setGrant(superAdmin, on("platform-admin", "platform-admin:manage"))).ok).toBe(false);
      expect((await grants.setGrant(superAdmin, on("platform-admin", "platform:permissions.delegate"))).ok).toBe(false);
      expect((await grants.setGrant(platformAdmin, on("platform-admin", "restaurant:suspend"))).ok).toBe(false);
      expect(await platformStored()).toEqual([]);
    });

    it("never shows a platform grant to a restaurant, or a restaurant grant to the platform history", async () => {
      await grants.setGrant(superAdmin, on("platform-admin", "restaurant:suspend"));
      await grants.setGrant(ownerA, on("waiter", "session:answer"));
      expect((await grants.listGrantHistory(ownerA)).map((h) => h.role)).toEqual(["waiter"]);
      expect((await grants.listGrantHistory(superAdmin)).map((h) => h.role)).toEqual(["platform-admin"]);
      expect(await grants.readGrants("waiter", BIZ_A)).toEqual(["session:answer"]);
    });
  });

  describe("the tables", () => {
    it("only accepts the roles of its scope", async () => {
      const insert = (role: string) =>
        db.query(`INSERT INTO public.business_role_permissions (business_id, role, permission) VALUES ($1, $2, 'session:answer')`, [BIZ_A, role]);
      await expect(insert("super-admin")).rejects.toThrow(/business_role_permissions_role_check/);
      await expect(insert("platform-admin")).rejects.toThrow(/business_role_permissions_role_check/);
      await expect(insert("manager")).rejects.toThrow(/business_role_permissions_role_check/);
      await expect(db.query(`INSERT INTO public.platform_role_permissions (role, permission) VALUES ('waiter', 'x')`)).rejects.toThrow(/platform_role_permissions_role_check/);
      await expect(db.query(`INSERT INTO public.platform_role_permissions (role, permission) VALUES ('super-admin', 'x')`)).rejects.toThrow(/platform_role_permissions_role_check/);
    });

    it("has no business column on the platform table, so a platform grant cannot belong to a restaurant", async () => {
      const cols = (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'platform_role_permissions'`)).rows.map((r) => r.column_name);
      expect(cols).not.toContain("business_id");
    });

    it("keeps one row per restaurant, role and permission", async () => {
      await db.query(`INSERT INTO public.business_role_permissions (business_id, role, permission) VALUES ($1, 'waiter', 'session:answer')`, [BIZ_A]);
      await expect(db.query(`INSERT INTO public.business_role_permissions (business_id, role, permission) VALUES ($1, 'waiter', 'session:answer')`, [BIZ_A])).rejects.toThrow(/duplicate key/);
    });

    it("removes a restaurant's grants with the restaurant, and keeps its audit history", async () => {
      await grants.setGrant(ownerA, on("waiter", "session:answer"));
      await db.query(`DELETE FROM public.user_profiles WHERE employer_business_id = $1`, [BIZ_A]);
      await db.query(`DELETE FROM public.business_information WHERE id = $1`, [BIZ_A]);
      expect(await stored()).toEqual([]);
      expect((await audits()).length).toBe(1);
    });

    it("ignores a row written by hand for something outside the ceiling", async () => {
      await db.query(
        `INSERT INTO public.business_role_permissions (business_id, role, permission) VALUES ($1, 'waiter', 'restaurant-admin:manage'), ($1, 'kitchen', 'session:answer'), ($1, 'waiter', 'payment:record')`,
        [BIZ_A],
      );
      expect(await grants.readGrants("waiter", BIZ_A)).toEqual(["payment:record"]);
      expect(await grants.readGrants("kitchen", BIZ_A)).toEqual([]);
    });

    it("can be applied again without harm", async () => {
      const file = readFileSync(path.join(process.cwd(), "db", "local", "050_delegated_permissions.sql"), "utf8");
      await grants.setGrant(ownerA, on("waiter", "session:answer"));
      await db.query(file);
      await db.query(file);
      expect(await stored()).toHaveLength(1);
    });
  });
});
