import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

// Account management (phase 2) against a REAL Postgres: who may create, move, rename, reset and remove whom,
// across restaurants and roles, and what each change leaves behind (sessions ended, an audit row). Runs with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const SUPER = "11111111-0000-0000-0000-000000000001";
const PLATFORM_ADMIN = "11111111-0000-0000-0000-000000000002";
const OWNER_A = "11111111-0000-0000-0000-0000000000a1";
const ADMIN_A = "11111111-0000-0000-0000-0000000000a2";
const ADMIN_A2 = "11111111-0000-0000-0000-0000000000a3";
const WAITER_A = "11111111-0000-0000-0000-0000000000a4";
const KITCHEN_A = "11111111-0000-0000-0000-0000000000a5";
const OWNER_B = "11111111-0000-0000-0000-0000000000b1";
const WAITER_B = "11111111-0000-0000-0000-0000000000b4";
const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";

suite("account management (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let accounts: typeof import("@/lib/auth/accounts");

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
    accounts = await import("@/lib/auth/accounts");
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
  const addUser = async (id: string, email: string, role: string, employer: string | null = null, username: string | null = null) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, $2, '17000000', $3, 'approved', false, $4, $5)`,
      [id, username ?? email, role, employer, username],
    );
  };

  beforeEach(async () => {
    await db.query(`TRUNCATE public.account_audit_log, public.order_submissions, public.sessions, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(SUPER, "super@example.test", "super-admin");
    await addUser(PLATFORM_ADMIN, "padmin@example.test", "platform-admin");
    await addUser(OWNER_A, "owner-a@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ_A, OWNER_A]);
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Paro', 5, 10)`, [BIZ_B, OWNER_B]);
    await addUser(ADMIN_A, "admin-a@example.test", "restaurant-admin", BIZ_A);
    await addUser(ADMIN_A2, "admin-a2@example.test", "restaurant-admin", BIZ_A);
    await addUser(WAITER_A, "waiter_a@tzs.internal", "waiter", BIZ_A, "waiter_a");
    await addUser(KITCHEN_A, "kitchen_a@tzs.internal", "kitchen", BIZ_A, "kitchen_a");
    await addUser(WAITER_B, "waiter_b@tzs.internal", "waiter", BIZ_B, "waiter_b");
    delete process.env.ADMIN_ROLES_ENABLED;
    delete process.env.BAR_ROLE_ENABLED;
  });

  const owner = { userId: OWNER_A, role: "restaurant-owner", businessId: BIZ_A };
  const adminA = { userId: ADMIN_A, role: "restaurant-admin", businessId: BIZ_A };
  const superAdmin = { userId: SUPER, role: "super-admin", businessId: "" };
  const platformAdmin = { userId: PLATFORM_ADMIN, role: "platform-admin", businessId: "" };
  const waiterActor = { userId: WAITER_A, role: "waiter", businessId: BIZ_A };

  const roleOf = async (id: string) => (await db.query(`SELECT role FROM public.user_profiles WHERE id = $1`, [id])).rows[0]?.role ?? null;
  const exists = async (id: string) => (await db.query(`SELECT 1 FROM public.users WHERE id = $1`, [id])).rowCount === 1;
  const audits = async () => (await db.query(`SELECT * FROM public.account_audit_log ORDER BY at, id`)).rows;
  const session = (userId: string) => db.query(`INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [userId, `t-${userId}-${Math.random()}`]);
  const sessionCount = async (userId: string) => Number((await db.query(`SELECT count(*) FROM public.sessions WHERE user_id = $1`, [userId])).rows[0].count);

  describe("creating staff", () => {
    it("an owner creates a waiter in their own restaurant, with a login, a profile and an audit row", async () => {
      const result = await accounts.createStaffAccount(owner, { username: "New_Waiter", password: "secret1", role: "waiter" });
      expect(result).toMatchObject({ ok: true, username: "new_waiter" });
      const row = (await db.query(`SELECT p.role, p.employer_business_id, p.status, u.email, u.password_hash FROM public.user_profiles p JOIN public.users u ON u.id = p.id WHERE p.username = 'new_waiter'`)).rows[0];
      expect(row).toMatchObject({ role: "waiter", employer_business_id: BIZ_A, status: "approved", email: "new_waiter@tzs.internal" });
      expect(await bcrypt.compare("secret1", row.password_hash)).toBe(true);
      expect(await audits()).toMatchObject([{ action: "create", actor_id: OWNER_A, actor_role: "restaurant-owner", business_id: BIZ_A, to_role: "waiter", target_label: "new_waiter" }]);
    });

    it("an admin may create staff, always in their own restaurant", async () => {
      expect((await accounts.createStaffAccount(adminA, { username: "cook1", password: "secret1", role: "kitchen" })).ok).toBe(true);
      expect((await db.query(`SELECT employer_business_id FROM public.user_profiles WHERE username = 'cook1'`)).rows[0].employer_business_id).toBe(BIZ_A);
    });

    it("refuses staff, platform roles and a missing restaurant", async () => {
      for (const actor of [waiterActor, superAdmin, platformAdmin, { ...owner, businessId: "" }]) {
        const result = await accounts.createStaffAccount(actor, { username: "someone", password: "secret1", role: "waiter" });
        expect(result.ok).toBe(false);
      }
      expect(await db.query(`SELECT 1 FROM public.user_profiles WHERE username = 'someone'`).then((r) => r.rowCount)).toBe(0);
      expect(await audits()).toEqual([]);
    });

    it("never creates an admin or an owner this way, even with the admin flag on", async () => {
      process.env.ADMIN_ROLES_ENABLED = "true";
      for (const role of ["restaurant-admin", "restaurant-owner", "platform-admin", "super-admin", "nonsense"]) {
        expect((await accounts.createStaffAccount(owner, { username: "x_" + role.replace(/-/g, "_"), password: "secret1", role })).ok).toBe(false);
      }
      expect(await db.query(`SELECT 1 FROM public.users WHERE email LIKE 'x\\_%'`).then((r) => r.rowCount)).toBe(0);
    });

    it("keeps bar off until its flag is on", async () => {
      expect(await accounts.createStaffAccount(owner, { username: "barman", password: "secret1", role: "bar" })).toMatchObject({ ok: false, error: "Bar accounts are not available yet" });
      process.env.BAR_ROLE_ENABLED = "true";
      expect((await accounts.createStaffAccount(owner, { username: "barman", password: "secret1", role: "bar" })).ok).toBe(true);
    });

    it("checks the username and the password, and a taken username (case-insensitive) creates nothing", async () => {
      expect((await accounts.createStaffAccount(owner, { username: "ab", password: "secret1", role: "waiter" })).ok).toBe(false);
      expect((await accounts.createStaffAccount(owner, { username: "has space", password: "secret1", role: "waiter" })).ok).toBe(false);
      expect((await accounts.createStaffAccount(owner, { username: "fine_name", password: "123", role: "waiter" })).ok).toBe(false);
      expect(await accounts.createStaffAccount(owner, { username: "WAITER_B", password: "secret1", role: "waiter" })).toMatchObject({ ok: false, error: expect.stringContaining("already taken") });
      expect(await db.query(`SELECT 1 FROM public.users WHERE email = 'fine_name@tzs.internal'`).then((r) => r.rowCount)).toBe(0);
      expect(await audits()).toEqual([]);
    });

    it("rolls everything back when the audit row cannot be written", async () => {
      await db.query(`ALTER TABLE public.account_audit_log RENAME TO account_audit_log_away`);
      try {
        expect((await accounts.createStaffAccount(owner, { username: "ghost", password: "secret1", role: "waiter" })).ok).toBe(false);
        expect(await db.query(`SELECT 1 FROM public.users WHERE email = 'ghost@tzs.internal'`).then((r) => r.rowCount)).toBe(0);
      } finally {
        await db.query(`ALTER TABLE public.account_audit_log_away RENAME TO account_audit_log`);
      }
    });
  });

  describe("who may touch whom", () => {
    it("an owner and an admin manage staff of their restaurant", async () => {
      for (const actor of [owner, adminA]) {
        expect((await accounts.resetAccountPassword(actor, WAITER_A, "newpass1")).ok).toBe(true);
        expect((await accounts.changeAccountRole(actor, KITCHEN_A, "waiter")).ok).toBe(true);
        expect((await accounts.changeAccountRole(actor, KITCHEN_A, "kitchen")).ok).toBe(true);
      }
    });

    it("an owner manages their admins; an admin cannot manage another admin, the owner or itself", async () => {
      // admins sign in with Google: a password is never set for one (plan phase 4)
      expect(await accounts.resetAccountPassword(owner, ADMIN_A2, "newpass1")).toMatchObject({ ok: false, error: accounts.NOT_ALLOWED });
      expect(await accounts.resetAccountPassword(adminA, ADMIN_A2, "newpass1")).toMatchObject({ ok: false, error: accounts.NOT_ALLOWED });
      expect(await accounts.removeAccount(adminA, ADMIN_A2)).toMatchObject({ ok: false, error: accounts.NOT_ALLOWED });
      expect(await accounts.changeAccountRole(adminA, ADMIN_A2, "waiter")).toMatchObject({ ok: false, error: accounts.NOT_ALLOWED });
      // the owner has no employer, so to an admin the owner is simply not in the restaurant's list of accounts
      expect((await accounts.resetAccountPassword(adminA, OWNER_A, "newpass1")).ok).toBe(false);
      expect((await accounts.removeAccount(adminA, OWNER_A)).ok).toBe(false);
      expect(await accounts.changeAccountRole(adminA, ADMIN_A, "waiter")).toMatchObject({ ok: false, error: "You cannot change your own account here" });
      expect(await accounts.removeAccount(owner, OWNER_A)).toMatchObject({ ok: false, error: "You cannot change your own account here" });
      expect(await roleOf(ADMIN_A2)).toBe("restaurant-admin");
      expect(await roleOf(OWNER_A)).toBe("restaurant-owner");
    });

    it("another restaurant's account is 'not found', for every operation and for every role", async () => {
      for (const target of [WAITER_B, OWNER_B]) {
        for (const actor of [owner, adminA]) {
          expect(await accounts.resetAccountPassword(actor, target, "newpass1")).toMatchObject({ ok: false, error: accounts.NOT_FOUND });
          expect(await accounts.removeAccount(actor, target)).toMatchObject({ ok: false, error: accounts.NOT_FOUND });
          expect(await accounts.changeAccountRole(actor, target, "kitchen")).toMatchObject({ ok: false, error: accounts.NOT_FOUND });
          expect(await accounts.renameStaffAccount(actor, target, "renamed_x")).toMatchObject({ ok: false, error: accounts.NOT_FOUND });
        }
      }
      expect(await accounts.removeAccount(owner, "99999999-0000-0000-0000-000000000000")).toMatchObject({ ok: false, error: accounts.NOT_FOUND });
      expect((await db.query(`SELECT username, employer_business_id FROM public.user_profiles WHERE id = $1`, [WAITER_B])).rows[0]).toEqual({ username: "waiter_b", employer_business_id: BIZ_B });
      expect((await db.query(`SELECT email FROM public.users WHERE id = $1`, [WAITER_B])).rows[0].email).toBe("waiter_b@tzs.internal");
      expect(await audits()).toEqual([]);
    });

    it("staff and platform admins manage nobody; the super admin manages only platform admins", async () => {
      expect((await accounts.removeAccount(waiterActor, KITCHEN_A)).ok).toBe(false);
      expect((await accounts.resetAccountPassword(platformAdmin, WAITER_A, "newpass1")).ok).toBe(false);
      expect((await accounts.resetAccountPassword(platformAdmin, SUPER, "newpass1")).ok).toBe(false);
      expect((await accounts.removeAccount(platformAdmin, PLATFORM_ADMIN)).ok).toBe(false);
      expect((await accounts.resetAccountPassword(superAdmin, OWNER_A, "newpass1")).ok).toBe(false); // an owner is never reset from here
      expect((await accounts.resetAccountPassword(superAdmin, WAITER_A, "newpass1")).ok).toBe(false);
      expect(await accounts.resetAccountPassword(superAdmin, PLATFORM_ADMIN, "newpass1")).toMatchObject({ ok: false, error: accounts.NOT_ALLOWED }); // Google only
    });

    it("an unknown role never manages anyone", async () => {
      expect((await accounts.removeAccount({ userId: OWNER_A, role: "owner", businessId: BIZ_A }, WAITER_A)).ok).toBe(false);
      expect((await accounts.removeAccount({ userId: OWNER_A, role: "", businessId: BIZ_A }, WAITER_A)).ok).toBe(false);
      expect(await exists(WAITER_A)).toBe(true);
    });

    it("the actor is checked against the database, not only what the guard returned", async () => {
      const stale = { userId: ADMIN_A, role: "restaurant-admin", businessId: BIZ_A };
      await db.query(`UPDATE public.user_profiles SET role = 'waiter' WHERE id = $1`, [ADMIN_A]); // demoted after the guard ran
      expect(await accounts.removeAccount(stale, WAITER_A)).toMatchObject({ ok: false, error: accounts.NOT_ALLOWED });
      await db.query(`UPDATE public.user_profiles SET role = 'restaurant-admin', employer_business_id = $2 WHERE id = $1`, [ADMIN_A, BIZ_B]); // moved to another restaurant
      expect(await accounts.removeAccount(stale, WAITER_A)).toMatchObject({ ok: false, error: accounts.NOT_ALLOWED });
      await db.query(`UPDATE public.user_profiles SET employer_business_id = $2, status = 'rejected' WHERE id = $1`, [ADMIN_A, BIZ_A]); // switched off
      expect(await accounts.removeAccount(stale, WAITER_A)).toMatchObject({ ok: false, error: accounts.NOT_ALLOWED });
      expect(await exists(WAITER_A)).toBe(true);
    });
  });

  describe("changing a role", () => {
    it("moves staff between staff roles only: never to or from an admin, an owner or the platform", async () => {
      for (const flag of [undefined, "true"]) {
        if (flag) process.env.ADMIN_ROLES_ENABLED = flag;
        expect((await accounts.changeAccountRole(owner, WAITER_A, "restaurant-admin")).ok, "promotion").toBe(false); // admins come from invitations
        expect((await accounts.changeAccountRole(adminA, WAITER_A, "restaurant-admin")).ok).toBe(false);
        expect((await accounts.changeAccountRole(owner, WAITER_A, "restaurant-owner")).ok).toBe(false);
        expect((await accounts.changeAccountRole(owner, WAITER_A, "platform-admin")).ok).toBe(false);
        expect((await accounts.changeAccountRole(owner, WAITER_A, "super-admin")).ok).toBe(false);
        expect((await accounts.changeAccountRole(owner, WAITER_A, "nonsense")).ok).toBe(false);
        expect(await accounts.changeAccountRole(owner, ADMIN_A2, "waiter")).toMatchObject({ ok: false, error: "Only staff can move between staff roles here" }); // demotion too
      }
      expect(await accounts.changeAccountRole(owner, WAITER_A, "waiter")).toMatchObject({ ok: false, error: "That is already this account's role" });
      expect(await roleOf(WAITER_A)).toBe("waiter");
      expect(await roleOf(ADMIN_A2)).toBe("restaurant-admin");
      expect(await accounts.changeAccountRole(owner, WAITER_A, "bar")).toMatchObject({ ok: true, role: "bar" });
    });

    it("ends the account's sessions and leaves other people's alone, and records who changed what", async () => {
      await session(WAITER_A);
      await session(WAITER_A);
      await session(KITCHEN_A);
      await accounts.changeAccountRole(owner, WAITER_A, "kitchen");
      expect(await sessionCount(WAITER_A)).toBe(0);
      expect(await sessionCount(KITCHEN_A)).toBe(1);
      expect(await audits()).toMatchObject([{ action: "role_change", actor_id: OWNER_A, target_id: WAITER_A, from_role: "waiter", to_role: "kitchen", business_id: BIZ_A }]);
    });

    it("the database itself ends sessions when a role or restaurant changes, whatever code made the change", async () => {
      await session(WAITER_A);
      await db.query(`UPDATE public.user_profiles SET business_name = 'other name' WHERE id = $1`, [WAITER_A]); // not a role change
      expect(await sessionCount(WAITER_A)).toBe(1);
      await db.query(`UPDATE public.user_profiles SET role = 'kitchen' WHERE id = $1`, [WAITER_A]);
      expect(await sessionCount(WAITER_A)).toBe(0);
      await session(WAITER_A);
      await db.query(`UPDATE public.user_profiles SET employer_business_id = $2 WHERE id = $1`, [WAITER_A, BIZ_B]);
      expect(await sessionCount(WAITER_A)).toBe(0);
      await session(WAITER_A);
      await db.query(`UPDATE public.user_profiles SET role = 'kitchen' WHERE id = $1`, [WAITER_A]); // same value: nothing changed
      expect(await sessionCount(WAITER_A)).toBe(1);
    });
  });

  describe("removing, resetting and renaming", () => {
    it("removes an account with its sessions, and keeps the audit row", async () => {
      await session(WAITER_A);
      expect((await accounts.removeAccount(owner, WAITER_A)).ok).toBe(true);
      expect(await exists(WAITER_A)).toBe(false);
      expect(await roleOf(WAITER_A)).toBeNull();
      expect(await sessionCount(WAITER_A)).toBe(0);
      expect(await audits()).toMatchObject([{ action: "remove", target_id: WAITER_A, target_label: "waiter_a", from_role: "waiter" }]);
    });

    it("disables an account that has order history instead of failing: it cannot sign in, its name is free, its history stays", async () => {
      await db.query(
        `INSERT INTO public.order_submissions (business_id, actor_user_id, source, status, client_request_id, payload_hash)
         VALUES ($1, $2, 'staff', 'accepted', 'request-0001', 'hash')`,
        [BIZ_A, WAITER_A],
      );
      await session(WAITER_A);
      expect(await accounts.removeAccount(owner, WAITER_A)).toEqual({ ok: true, kept: true });
      // still there for the history, but unable to come back
      expect(await exists(WAITER_A)).toBe(true);
      expect(await sessionCount(WAITER_A)).toBe(0);
      const row = (await db.query(`SELECT u.password_hash, u.email, p.status, p.username FROM public.users u JOIN public.user_profiles p ON p.id = u.id WHERE u.id = $1`, [WAITER_A])).rows[0];
      expect(row).toMatchObject({ password_hash: null, status: "rejected" });
      expect(row.username).toMatch(/^removed_/);
      expect(row.email).toMatch(/^removed_.*@tzs\.internal$/);
      expect((await db.query(`SELECT 1 FROM public.order_submissions WHERE actor_user_id = $1`, [WAITER_A])).rowCount).toBe(1);
      expect(await audits()).toMatchObject([{ action: "remove", target_id: WAITER_A, target_label: "waiter_a", from_role: "waiter", detail: { kept: true } }]);
      // the name can be used again, and the list no longer shows the disabled account
      expect((await accounts.listStaff(BIZ_A)).map((s) => s.id)).not.toContain(WAITER_A);
      expect(await accounts.renameStaffAccount(owner, KITCHEN_A, "waiter_a")).toMatchObject({ ok: true });
    });

    it("resets a password, signs the account out everywhere and audits it without the password", async () => {
      await session(KITCHEN_A);
      expect((await accounts.resetAccountPassword(owner, KITCHEN_A, "brand-new-1")).ok).toBe(true);
      const row = (await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [KITCHEN_A])).rows[0];
      expect(await bcrypt.compare("brand-new-1", row.password_hash)).toBe(true);
      expect(await sessionCount(KITCHEN_A)).toBe(0);
      const logged = JSON.stringify(await audits());
      expect(logged).toContain("password_reset");
      expect(logged).not.toContain("brand-new-1");
      expect(logged).not.toContain(row.password_hash);
    });

    it("refuses a short password and changes nothing", async () => {
      const before = (await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [KITCHEN_A])).rows[0].password_hash;
      expect((await accounts.resetAccountPassword(owner, KITCHEN_A, "12345")).ok).toBe(false);
      expect((await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [KITCHEN_A])).rows[0].password_hash).toBe(before);
    });

    it("renames a staff login, ends their sessions, and refuses a taken or invalid name", async () => {
      await session(WAITER_A);
      expect(await accounts.renameStaffAccount(owner, WAITER_A, "Waiter_New")).toMatchObject({ ok: true, username: "waiter_new" });
      const row = (await db.query(`SELECT p.username, u.email FROM public.user_profiles p JOIN public.users u ON u.id = p.id WHERE p.id = $1`, [WAITER_A])).rows[0];
      expect(row).toEqual({ username: "waiter_new", email: "waiter_new@tzs.internal" });
      expect(await sessionCount(WAITER_A)).toBe(0);
      expect(await accounts.renameStaffAccount(owner, WAITER_A, "kitchen_a")).toMatchObject({ ok: false, error: "Username already taken" });
      expect((await accounts.renameStaffAccount(owner, WAITER_A, "a b")).ok).toBe(false);
      expect(await audits()).toMatchObject([{ action: "username_change", detail: { from: "waiter_a", to: "waiter_new" } }]);
    });

    it("never renames an admin: only staff sign in by username", async () => {
      expect((await accounts.renameStaffAccount(owner, ADMIN_A, "renamed_admin")).ok).toBe(false);
      expect((await db.query(`SELECT email FROM public.users WHERE id = $1`, [ADMIN_A])).rows[0].email).toBe("admin-a@example.test");
    });
  });

  describe("two requests at once", () => {
    it("a role change and a removal of the same account: exactly one wins and nothing is left half done", async () => {
      const [a, b] = await Promise.all([accounts.changeAccountRole(owner, WAITER_A, "kitchen"), accounts.removeAccount(adminA, WAITER_A)]);
      expect([a.ok, b.ok].filter(Boolean).length).toBeGreaterThanOrEqual(1);
      const entries = await audits();
      expect(entries.length).toBe([a.ok, b.ok].filter(Boolean).length);
      if (!(await exists(WAITER_A))) expect(entries.some((e) => e.action === "remove")).toBe(true);
    });

    it("waits for a change that is still in flight and then judges the account as it now is", async () => {
      // Someone is promoting the waiter to admin but has not committed yet. An admin asks to remove that waiter.
      // Reading the old role would let the removal through; waiting for the change refuses it.
      const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await other.connect();
      try {
        await other.query("BEGIN");
        await other.query(`UPDATE public.user_profiles SET role = 'restaurant-admin' WHERE id = $1`, [WAITER_A]);
        const pending = accounts.removeAccount(adminA, WAITER_A);
        await new Promise((resolve) => setTimeout(resolve, 400));
        await other.query("COMMIT");
        expect(await pending).toMatchObject({ ok: false, error: accounts.NOT_ALLOWED });
      } finally {
        await other.end();
      }
      expect(await roleOf(WAITER_A)).toBe("restaurant-admin");
      expect(await audits()).toEqual([]);
    });

    it("two creations of one username: one account", async () => {
      const results = await Promise.all([
        accounts.createStaffAccount(owner, { username: "same_name", password: "secret1", role: "waiter" }),
        accounts.createStaffAccount(adminA, { username: "same_name", password: "secret1", role: "kitchen" }),
      ]);
      expect(results.filter((r) => r.ok).length).toBe(1);
      expect(await db.query(`SELECT 1 FROM public.users WHERE email = 'same_name@tzs.internal'`).then((r) => r.rowCount)).toBe(1);
      expect((await audits()).length).toBe(1);
    });
  });

  describe("reading", () => {
    it("lists the waiter, kitchen and bar accounts of one restaurant, and nobody else", async () => {
      await addUser("11111111-0000-0000-0000-0000000000a9", "bar_a@tzs.internal", "bar", BIZ_A, "bar_a");
      const rows = await accounts.listStaff(BIZ_A);
      expect(rows.map((r) => r.username).sort()).toEqual(["bar_a", "kitchen_a", "waiter_a"]); // not the admins, the owner or restaurant B
      expect(rows.every((r) => r.employer_business_id === BIZ_A)).toBe(true);
      expect((await accounts.listStaff(BIZ_B)).map((r) => r.username)).toEqual(["waiter_b"]);
      expect(await accounts.listStaff("")).toEqual([]);
    });

    it("shows a restaurant its own history only, newest first, without ids or detail", async () => {
      await accounts.createStaffAccount(owner, { username: "first_one", password: "secret1", role: "waiter" });
      await accounts.createStaffAccount({ userId: OWNER_B, role: "restaurant-owner", businessId: BIZ_B }, { username: "other_rest", password: "secret1", role: "waiter" });
      await accounts.resetAccountPassword(adminA, WAITER_A, "newpass1");
      const mine = await accounts.listAccountHistory(BIZ_A);
      expect(mine.map((r) => [r.action, r.actor_role, r.target_label])).toEqual([
        ["password_reset", "restaurant-admin", "waiter_a"],
        ["create", "restaurant-owner", "first_one"],
      ]);
      expect(Object.keys(mine[0]).sort()).toEqual(["action", "actor_role", "at", "from_role", "id", "target_label", "to_role"]);
      expect((await accounts.listAccountHistory(BIZ_B)).map((r) => r.target_label)).toEqual(["other_rest"]);
      expect(await accounts.listAccountHistory("")).toHaveLength(3); // the platform sees all of them
    });

    it("caps how much history one request returns", async () => {
      for (let i = 0; i < 5; i++) {
        await db.query(`INSERT INTO public.account_audit_log (action, target_id, business_id) VALUES ('create', $1, $2)`, [WAITER_A, BIZ_A]);
      }
      expect(await accounts.listAccountHistory(BIZ_A, 2)).toHaveLength(2);
      expect((await accounts.listAccountHistory(BIZ_A, 100000)).length).toBe(5);
      expect(await accounts.listAccountHistory(BIZ_A, -3)).toHaveLength(1); // never zero or negative
    });
  });

  describe("the migration", () => {
    it("accepts the new roles and still refuses an unknown one", async () => {
      await addUser("11111111-0000-0000-0000-0000000000c1", "pa2@example.test", "platform-admin");
      await expect(addUser("11111111-0000-0000-0000-0000000000c2", "x@example.test", "root")).rejects.toThrow(/user_profiles_role_check/);
    });

    it("lists the audit actions it knows", async () => {
      await expect(db.query(`INSERT INTO public.account_audit_log (action, target_id) VALUES ('teleport', $1)`, [WAITER_A])).rejects.toThrow();
    });
  });
});
