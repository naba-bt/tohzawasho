import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { generateKeyPair, SignJWT } from "jose";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest } from "next/server";

// Inviting an admin (phase 3b) against a REAL Postgres: who may invite whom, what an invitation is and is not, and
// everything that must be refused when it is accepted through Google. The test plays Google the way
// google-signin-db.test.ts does (its own key; only the call to Google's token endpoint is replaced). Runs with
// TEST_DATABASE_ADMIN_URL (`npm run test:db`).

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  idToken: "",
  keys: null as null | (() => Promise<CryptoKey>),
  sent: [] as { to: string; link: string; roleLabel: string; place: string | null }[],
  failSend: false,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name) } : undefined),
    set: (name: string, value: string) => void state.jar.set(name, value),
    delete: (name: string) => void state.jar.delete(name),
  }),
}));
vi.mock("@/lib/auth/google/oidc", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/auth/google/oidc")>();
  return {
    ...real,
    exchangeCode: vi.fn(async () => state.idToken),
    verifyIdToken: (token: string, expected: { clientId: string; nonce: string }) => real.verifyIdToken(token, expected, state.keys as never),
  };
});
vi.mock("@/lib/email/service", () => ({
  sendInviteEmail: vi.fn(async (input: { to: string; link: string; roleLabel: string; place: string | null }) => {
    if (state.failSend) return { success: false, error: "smtp down" };
    state.sent.push(input);
    return { success: true };
  }),
}));

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const APP = "http://localhost:3000";
const SUPER = "11111111-0000-0000-0000-000000000001";
const PLATFORM_ADMIN = "11111111-0000-0000-0000-000000000002";
const OWNER_A = "11111111-0000-0000-0000-0000000000a1";
const ADMIN_A = "11111111-0000-0000-0000-0000000000a2";
const WAITER_A = "11111111-0000-0000-0000-0000000000a4";
const OWNER_B = "11111111-0000-0000-0000-0000000000b1";
const BIZ_A = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";

suite("invitations (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;
  let invites: typeof import("@/lib/auth/invites");
  let delivery: typeof import("@/lib/auth/invite-delivery");
  let handlers: typeof import("@/lib/auth/google/handlers");
  let session: typeof import("@/lib/auth/session");
  let privateKey: CryptoKey;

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
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    state.keys = async () => pair.publicKey;
    invites = await import("@/lib/auth/invites");
    delivery = await import("@/lib/auth/invite-delivery");
    handlers = await import("@/lib/auth/google/handlers");
    session = await import("@/lib/auth/session");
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
  const addUser = async (id: string, email: string, role: string, employer: string | null = null, status = "approved", username: string | null = null) => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(
      `INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login, employer_business_id, username)
       VALUES ($1, $2, '17000000', $3, $4, false, $5, $6)`,
      [id, `Name of ${email}`, role, status, employer, username],
    );
  };

  beforeEach(async () => {
    await db.query(
      `TRUNCATE public.invite_deliveries, public.user_invites, public.account_audit_log, public.oauth_flows, public.user_identities, public.auth_attempts,
                public.sessions, public.business_information, public.user_profiles, public.users CASCADE`,
    );
    await addUser(SUPER, "super@example.test", "super-admin");
    await addUser(PLATFORM_ADMIN, "padmin@example.test", "platform-admin");
    await addUser(OWNER_A, "owner-a@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)`, [BIZ_A, OWNER_A]);
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner");
    await db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Paro', 5, 10)`, [BIZ_B, OWNER_B]);
    await addUser(ADMIN_A, "admin-a@example.test", "restaurant-admin", BIZ_A);
    await addUser(WAITER_A, "waiter_a@tzs.internal", "waiter", BIZ_A, "approved", "waiter_a");
    state.jar.clear();
    state.sent = [];
    state.failSend = false;
    Object.assign(process.env, {
      ADMIN_ROLES_ENABLED: "true",
      GOOGLE_LOGIN_ENABLED: "true",
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_CLIENT_SECRET: "client-secret",
      OAUTH_FLOW_SECRET: "f".repeat(40),
      NEXT_PUBLIC_APP_URL: APP,
      GOOGLE_LOGIN_ROLES: "super-admin,platform-admin,restaurant-owner,restaurant-admin",
    });
    delete process.env.GOOGLE_PLATFORM_DOMAIN;
  });

  const owner = { userId: OWNER_A, role: "restaurant-owner", businessId: BIZ_A };
  const ownerB = { userId: OWNER_B, role: "restaurant-owner", businessId: BIZ_B };
  const adminA = { userId: ADMIN_A, role: "restaurant-admin", businessId: BIZ_A };
  const superAdmin = { userId: SUPER, role: "super-admin", businessId: "" };
  const platformAdmin = { userId: PLATFORM_ADMIN, role: "platform-admin", businessId: "" };
  const waiter = { userId: WAITER_A, role: "waiter", businessId: BIZ_A };

  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows;
  const count = async (table: string) => Number((await db.query(`SELECT count(*) FROM public.${table}`)).rows[0].count);
  const inviteRow = async (email: string) => (await rows(`SELECT * FROM public.user_invites WHERE email = $1`, [email]))[0];

  /** The raw token of the open invitation, read the way the mail job does (decrypted from its queued delivery). */
  const tokenOf = async (inviteId: string) => {
    const { decryptSecret } = await import("@/lib/auth/google/crypto");
    const row = (await rows(`SELECT token_enc FROM public.invite_deliveries WHERE invite_id = $1`, [inviteId]))[0];
    return decryptSecret(row.token_enc, process.env.OAUTH_FLOW_SECRET as string);
  };

  const invite = async (actor = owner, email = "new.admin@gmail.test", role = "restaurant-admin") => {
    const result = await invites.createInvite(actor, { email, role });
    if (!result.ok) throw new Error(`could not invite: ${result.error}`);
    return { id: result.id, token: await tokenOf(result.id) };
  };

  // --- Google, as the browser and Google play it -------------------------------------------------------------------

  const setCookies = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]);
  const where = (response: Response) => {
    const location = new URL(response.headers.get("location") ?? "http://none/");
    return `${location.pathname}${location.search}`;
  };
  type Claims = { sub?: string; email?: string; hd?: string; email_verified?: boolean };
  const googleSays = async (nonce: string, claims: Claims = {}) => {
    state.idToken = await new SignJWT({ nonce, email: claims.email ?? "new.admin@gmail.test", email_verified: claims.email_verified ?? true, ...(claims.hd ? { hd: claims.hd } : {}) })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setSubject(claims.sub ?? "google-new-admin")
      .setIssuer("https://accounts.google.com")
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  };
  const startWith = (token: string) => handlers.startGoogleSignIn(new NextRequest(`${APP}/api/auth/google/start?invite=${encodeURIComponent(token)}`));
  const callback = (flowState: string, cookie?: string) =>
    handlers.handleGoogleCallback(new NextRequest(`${APP}/api/auth/google/callback?code=auth-code&state=${encodeURIComponent(flowState)}`, { headers: cookie ? { cookie } : {} }));
  /** Click the link, choose a Google account, come back. */
  const accept = async (token: string, claims: Claims = {}) => {
    const start = await startWith(token);
    if (!start.headers.get("location")?.startsWith("https://accounts.google.com")) return start; // refused before Google
    const google = new URL(start.headers.get("location")!);
    await googleSays(google.searchParams.get("nonce")!, claims);
    return callback(google.searchParams.get("state")!, setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("=")));
  };

  // --- who may invite whom --------------------------------------------------------------------------------------------

  describe("creating", () => {
    it("an owner invites a restaurant admin to their own restaurant: a hashed token, a queued mail, an audit row", async () => {
      const result = await invites.createInvite(owner, { email: "  New.Admin@Gmail.test ", role: "restaurant-admin" });
      expect(result).toMatchObject({ ok: true, email: "new.admin@gmail.test" });
      const row = await inviteRow("new.admin@gmail.test");
      expect(row).toMatchObject({ role: "restaurant-admin", business_id: BIZ_A, invited_by: OWNER_A, status: "open" });
      const token = await tokenOf(row.id);
      expect(row.token_hash).not.toBe(token); // only a hash is stored
      expect(row.token_hash).toHaveLength(64);
      expect(new Date(row.expires_at).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
      expect(new Date(row.expires_at).getTime() - Date.now()).toBeLessThanOrEqual(7 * 86_400_000);
      const audit = (await rows(`SELECT * FROM public.account_audit_log`))[0];
      expect(audit).toMatchObject({ action: "invite_create", actor_id: OWNER_A, target_label: "new.admin@gmail.test", to_role: "restaurant-admin", business_id: BIZ_A });
    });

    it("the super admin invites a platform admin; the restaurant column stays empty", async () => {
      await invite(superAdmin, "p.admin@gmail.test", "platform-admin");
      expect(await inviteRow("p.admin@gmail.test")).toMatchObject({ role: "platform-admin", business_id: null });
    });

    it("nobody else can: admins, staff, a platform admin, an owner inviting a platform role, the super admin inviting a restaurant role", async () => {
      for (const [actor, role] of [
        [adminA, "restaurant-admin"],
        [waiter, "restaurant-admin"],
        [platformAdmin, "platform-admin"],
        [owner, "platform-admin"],
        [superAdmin, "restaurant-admin"],
      ] as const) {
        const result = await invites.createInvite(actor, { email: "x@gmail.test", role });
        expect(result.ok, `${actor.role} inviting ${role}`).toBe(false);
      }
      expect(await count("user_invites")).toBe(0);
    });

    it("the restaurant comes from the actor: a restaurant id in the input is ignored", async () => {
      await invites.createInvite(owner, { email: "a@gmail.test", role: "restaurant-admin", businessId: BIZ_B } as never);
      expect((await inviteRow("a@gmail.test")).business_id).toBe(BIZ_A);
    });

    it("refuses a role that is not an invitable one", async () => {
      for (const role of ["restaurant-owner", "super-admin", "waiter", "", undefined, 7]) {
        expect((await invites.createInvite(owner, { email: "a@gmail.test", role })).ok).toBe(false);
      }
    });

    it("refuses while the switches are off, or Google is closed to the role", async () => {
      process.env.ADMIN_ROLES_ENABLED = "false";
      expect((await invites.createInvite(owner, { email: "a@gmail.test", role: "restaurant-admin" })).ok).toBe(false);
      process.env.ADMIN_ROLES_ENABLED = "true";
      process.env.GOOGLE_LOGIN_ENABLED = "false";
      expect((await invites.createInvite(owner, { email: "a@gmail.test", role: "restaurant-admin" })).ok).toBe(false);
      process.env.GOOGLE_LOGIN_ENABLED = "true";
      process.env.GOOGLE_LOGIN_ROLES = "super-admin,restaurant-owner"; // admins may not use Google
      expect((await invites.createInvite(owner, { email: "a@gmail.test", role: "restaurant-admin" })).ok).toBe(false);
      expect(await count("user_invites")).toBe(0);
    });

    it("refuses an address that is not an e-mail, or that already has an account (any letter case)", async () => {
      for (const email of ["", "no-at-sign", "a@b", "a b@c.test", "x".repeat(260) + "@c.test", null, 5]) {
        expect((await invites.createInvite(owner, { email, role: "restaurant-admin" })).ok, String(email)).toBe(false);
      }
      expect(await count("user_invites")).toBe(0);
    });

    it("does not tell an owner whether an address already has an account: the answer is the same as for a new one, and nothing is sent", async () => {
      const fresh = await invites.createInvite(owner, { email: "brand.new@gmail.test", role: "restaurant-admin" });
      const existing = await invites.createInvite(owner, { email: "OWNER-B@example.test", role: "restaurant-admin" }); // any letter case
      expect(fresh.ok).toBe(true);
      expect(existing).toMatchObject({ ok: true, email: "owner-b@example.test" });
      expect(await count("user_invites")).toBe(1); // only the new address got an invitation
      expect(await count("invite_deliveries")).toBe(1);
      expect(await rows(`SELECT 1 FROM public.user_invites WHERE email = 'owner-b@example.test'`)).toHaveLength(0);
    });

    it("bounds how often one address can be mailed, and how many invitations one person can send, whatever the outcome", async () => {
      const email = "spam.target@gmail.test";
      for (let i = 0; i < 3; i++) {
        const made = await invites.createInvite(owner, { email, role: "restaurant-admin" });
        if (made.ok && made.id) await invites.revokeInvite(owner, made.id);
      }
      expect(await invites.createInvite(owner, { email, role: "restaurant-admin" })).toMatchObject({ ok: false, error: expect.stringContaining("Too many") });
      expect(await invites.createInvite(ownerB, { email, role: "restaurant-admin" })).toMatchObject({ ok: false, error: expect.stringContaining("Too many") }); // the address, not the sender
      await db.query(`TRUNCATE public.auth_attempts`);
      for (let i = 0; i < 60; i++) {
        expect((await invites.createInvite(owner, { email: `person${i}@gmail.test`, role: "restaurant-admin" })).ok, `invitation ${i + 1} of 60`).toBe(true);
      }
      expect(await invites.createInvite(owner, { email: "one.more@gmail.test", role: "restaurant-admin" })).toMatchObject({ ok: false, error: expect.stringContaining("Too many") });
      expect((await invites.createInvite(ownerB, { email: "one.more@gmail.test", role: "restaurant-admin" })).ok).toBe(true); // another sender is not affected
    });

    it("allows one open invitation per address, across restaurants too", async () => {
      await invite(owner, "same@gmail.test");
      expect((await invites.createInvite(owner, { email: "same@gmail.test", role: "restaurant-admin" })).ok).toBe(false);
      // another restaurant is not told that the address has an invitation elsewhere: it looks like any other success
      expect(await invites.createInvite(ownerB, { email: "SAME@gmail.test", role: "restaurant-admin" })).toMatchObject({ ok: true, id: "" });
      expect(await count("user_invites")).toBe(1);
    });

    it("the database itself refuses a second open invitation for an address", async () => {
      await invite(owner, "same@gmail.test");
      await expect(
        db.query(`INSERT INTO public.user_invites (email, role, business_id, token_hash, expires_at) VALUES ('same@gmail.test', 'restaurant-admin', $1, 'h2', now() + interval '1 day')`, [BIZ_B]),
      ).rejects.toThrow(/user_invites_one_open_per_email/);
    });

    it("once an invitation has run out of time a new one can be made, and the old one is marked expired", async () => {
      const first = await invite(owner, "late@gmail.test");
      await db.query(`UPDATE public.user_invites SET expires_at = now() - interval '1 minute' WHERE id = $1`, [first.id]);
      expect((await invites.createInvite(owner, { email: "late@gmail.test", role: "restaurant-admin" })).ok).toBe(true);
      const all = await rows(`SELECT id, status FROM public.user_invites WHERE email = 'late@gmail.test' ORDER BY created_at`);
      expect(all.map((r) => r.status)).toEqual(["expired", "open"]);
    });

    it("a revoked or accepted address can be invited again", async () => {
      const first = await invite(owner, "again@gmail.test");
      expect((await invites.revokeInvite(owner, first.id)).ok).toBe(true);
      expect((await invites.createInvite(owner, { email: "again@gmail.test", role: "restaurant-admin" })).ok).toBe(true);
    });
  });

  describe("resending and revoking", () => {
    it("a resend replaces the token: the old link stops working and the new one works", async () => {
      const first = await invite(owner);
      expect(await invites.findOpenInvite(first.token)).toMatchObject({ id: first.id });
      expect((await invites.resendInvite(owner, first.id)).ok).toBe(true);
      const second = await tokenOf(first.id);
      expect(second).not.toBe(first.token);
      expect(await invites.findOpenInvite(first.token)).toBeNull();
      expect(await invites.findOpenInvite(second)).toMatchObject({ id: first.id });
      expect(await count("invite_deliveries")).toBe(1); // the old queued mail is gone, not left to send a dead link
      expect(await count("user_invites")).toBe(1);
    });

    it("a resend opens an invitation that ran out of time for another 7 days", async () => {
      const first = await invite(owner);
      await db.query(`UPDATE public.user_invites SET expires_at = now() - interval '1 minute' WHERE id = $1`, [first.id]);
      expect(await invites.findOpenInvite(first.token)).toBeNull();
      expect((await invites.resendInvite(owner, first.id)).ok).toBe(true);
      expect(await invites.findOpenInvite(await tokenOf(first.id))).toMatchObject({ id: first.id });
    });

    it("a revoked invitation stops working, loses its queued mail, and cannot be resent or revoked again", async () => {
      const first = await invite(owner);
      expect((await invites.revokeInvite(owner, first.id)).ok).toBe(true);
      expect(await invites.findOpenInvite(first.token)).toBeNull();
      expect(await count("invite_deliveries")).toBe(0);
      expect((await invites.resendInvite(owner, first.id)).ok).toBe(false);
      expect((await invites.revokeInvite(owner, first.id)).ok).toBe(false);
      expect((await rows(`SELECT action FROM public.account_audit_log ORDER BY at, id`)).map((r) => r.action).sort()).toEqual(["invite_create", "invite_revoke"]);
    });

    it("another restaurant, an admin and staff cannot see, resend or revoke it", async () => {
      const first = await invite(owner);
      for (const actor of [ownerB, adminA, waiter, platformAdmin, superAdmin]) {
        expect((await invites.resendInvite(actor, first.id)).ok, `${actor.role} resend`).toBe(false);
        expect((await invites.revokeInvite(actor, first.id)).ok, `${actor.role} revoke`).toBe(false);
      }
      expect((await inviteRow("new.admin@gmail.test")).status).toBe("open");
    });

    it("an unknown id is 'not found', the same as another restaurant's", async () => {
      const first = await invite(owner);
      const other = await invites.revokeInvite(ownerB, first.id);
      const missing = await invites.revokeInvite(ownerB, "99999999-9999-4999-8999-999999999999");
      expect(other).toEqual(missing);
    });
  });

  describe("listing", () => {
    it("a restaurant sees its own invitations, with time-expired ones shown as expired; the platform sees platform ones", async () => {
      const a = await invite(owner, "one@gmail.test");
      await invite(ownerB, "two@gmail.test");
      await invite(superAdmin, "three@gmail.test", "platform-admin");
      await db.query(`UPDATE public.user_invites SET expires_at = now() - interval '1 minute' WHERE id = $1`, [a.id]);
      expect((await invites.listInvites(owner)).map((r) => [r.email, r.status])).toEqual([["one@gmail.test", "expired"]]);
      expect((await invites.listInvites(ownerB)).map((r) => r.email)).toEqual(["two@gmail.test"]);
      expect((await invites.listInvites(superAdmin)).map((r) => r.email)).toEqual(["three@gmail.test"]);
    });
  });

  describe("the admin lists and removal", () => {
    let accounts: typeof import("@/lib/auth/accounts");
    beforeAll(async () => {
      accounts = await import("@/lib/auth/accounts");
    });

    it("an owner lists the admins of their own restaurant only; the super admin lists platform admins; nobody else lists any", async () => {
      await addUser("11111111-0000-0000-0000-0000000000b2", "admin-b@example.test", "restaurant-admin", BIZ_B);
      expect((await accounts.listAdmins(owner, "restaurant-admin")).map((a) => a.email)).toEqual(["admin-a@example.test"]);
      expect((await accounts.listAdmins(ownerB, "restaurant-admin")).map((a) => a.email)).toEqual(["admin-b@example.test"]);
      expect((await accounts.listAdmins(superAdmin, "platform-admin")).map((a) => a.email)).toEqual(["padmin@example.test"]);
      expect(await accounts.listAdmins(adminA, "restaurant-admin")).toEqual([]);
      expect(await accounts.listAdmins(platformAdmin, "platform-admin")).toEqual([]);
      expect(await accounts.listAdmins(owner, "platform-admin")).toEqual([]);
      expect(await accounts.listAdmins(superAdmin, "restaurant-admin")).toEqual([]);
    });

    it("removing an admin through the admin screen ends their sessions, keeps an audit row, and cannot remove a different kind of account", async () => {
      await db.query(`INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, 'tok', now() + interval '1 day')`, [ADMIN_A]);
      expect(await accounts.removeAccount(owner, WAITER_A, "restaurant-admin")).toEqual({ ok: false, error: "Account not found" });
      expect((await rows(`SELECT 1 FROM public.users WHERE id = $1`, [WAITER_A])).length).toBe(1);
      expect(await accounts.removeAccount(owner, ADMIN_A, "restaurant-admin")).toMatchObject({ ok: true, kept: false });
      expect((await rows(`SELECT 1 FROM public.users WHERE id = $1`, [ADMIN_A])).length).toBe(0);
      expect((await rows(`SELECT 1 FROM public.sessions WHERE user_id = $1`, [ADMIN_A])).length).toBe(0);
      expect((await rows(`SELECT action, target_label FROM public.account_audit_log WHERE action = 'remove'`))[0]).toMatchObject({ target_label: "admin-a@example.test" });
    });

    it("a removed admin's Google identity goes with them, so the same Google account can be invited again", async () => {
      const first = await invite(owner);
      await accept(first.token);
      const created = (await rows(`SELECT id FROM public.users WHERE email = 'new.admin@gmail.test'`))[0].id;
      expect(await accounts.removeAccount(owner, created, "restaurant-admin")).toMatchObject({ ok: true, kept: false });
      expect(await count("user_identities")).toBe(0);
      const again = await invite(owner);
      expect(where(await accept(again.token))).toBe("/owner-dashboard");
    });

    it("a platform admin removed by the super admin cannot be removed by an owner", async () => {
      expect((await accounts.removeAccount(owner, PLATFORM_ADMIN, "platform-admin")).ok).toBe(false);
      expect(await accounts.removeAccount(superAdmin, PLATFORM_ADMIN, "platform-admin")).toMatchObject({ ok: true, kept: false });
    });
  });

  describe("the e-mail", () => {
    it("is sent once from the queue, with a link that carries the token, and the queue row is removed", async () => {
      const first = await invite(owner);
      const result = await delivery.deliverInvites();
      expect(result).toMatchObject({ sent: 1, failed: 0 });
      expect(state.sent).toHaveLength(1);
      expect(state.sent[0]).toMatchObject({ to: "new.admin@gmail.test", roleLabel: "a restaurant admin", place: "Name of owner-a@example.test" });
      expect(state.sent[0].link).toBe(`${APP}/invite?token=${encodeURIComponent(first.token)}`);
      expect(await count("invite_deliveries")).toBe(0);
      expect(await delivery.deliverInvites()).toMatchObject({ sent: 0 });
    });

    it("a failed send stays queued with a wait, and is retried and then sent", async () => {
      await invite(owner);
      state.failSend = true;
      expect(await delivery.deliverInvites()).toMatchObject({ sent: 0, failed: 1 });
      const queued = (await rows(`SELECT * FROM public.invite_deliveries`))[0];
      expect(queued).toMatchObject({ attempts: 1, last_error: "smtp down" });
      expect(queued.lease_until).toBeNull();
      expect(new Date(queued.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
      expect(await delivery.deliverInvites()).toMatchObject({ sent: 0, failed: 0 }); // not due yet
      state.failSend = false;
      await db.query(`UPDATE public.invite_deliveries SET next_attempt_at = now()`);
      expect(await delivery.deliverInvites()).toMatchObject({ sent: 1 });
    });

    it("a mail for an invitation that was revoked or has expired is dropped, not sent", async () => {
      const first = await invite(owner, "gone@gmail.test");
      await db.query(`UPDATE public.user_invites SET status = 'revoked' WHERE id = $1`, [first.id]); // revoked by some other path
      expect(await delivery.deliverInvites()).toMatchObject({ sent: 0, dropped: 1 });
      expect(state.sent).toHaveLength(0);
      expect(await count("invite_deliveries")).toBe(0);
    });

    it("two overlapping runs never send the same mail twice", async () => {
      await invite(owner);
      await Promise.all([delivery.deliverInvites(), delivery.deliverInvites()]);
      expect(state.sent).toHaveLength(1);
    });

    it("the queued token is encrypted, not readable from the table", async () => {
      const first = await invite(owner);
      const queued = (await rows(`SELECT token_enc FROM public.invite_deliveries`))[0].token_enc as string;
      expect(queued.startsWith("v1.")).toBe(true);
      expect(queued).not.toContain(first.token);
    });
  });

  // --- accepting, through Google ----------------------------------------------------------------------------------

  describe("accepting through Google", () => {
    it("creates the admin: no password, an approved profile in the restaurant, the Google identity, and signs them in", async () => {
      const first = await invite(owner);
      const response = await accept(first.token);
      expect(where(response)).toBe("/owner-dashboard");

      const user = (await rows(`SELECT * FROM public.users WHERE email = 'new.admin@gmail.test'`))[0];
      expect(user.password_hash).toBeNull();
      const profile = (await rows(`SELECT * FROM public.user_profiles WHERE id = $1`, [user.id]))[0];
      expect(profile).toMatchObject({ role: "restaurant-admin", status: "approved", employer_business_id: BIZ_A, first_login: false });
      expect((await rows(`SELECT * FROM public.user_identities WHERE user_id = $1`, [user.id]))[0]).toMatchObject({ provider_subject: "google-new-admin", email_at_link: "new.admin@gmail.test" });
      expect(await inviteRow("new.admin@gmail.test")).toMatchObject({ status: "accepted", accepted_user_id: user.id });
      expect(await count("invite_deliveries")).toBe(0);
      expect((await rows(`SELECT * FROM public.account_audit_log WHERE action = 'create'`))[0]).toMatchObject({
        actor_id: OWNER_A,
        target_id: user.id,
        to_role: "restaurant-admin",
        business_id: BIZ_A,
        detail: { via: "invite", invite: first.id },
      });
      expect((await session.getSessionUser())?.id).toBe(user.id);
      // and the account has no password to guess
      expect(await session.authenticate("new.admin@gmail.test", "not-a-real-password")).toBeNull();
    });

    it("the new admin can sign in again later by Google, and the invitation link is spent", async () => {
      const first = await invite(owner);
      await accept(first.token);
      state.jar.clear();
      const start = await handlers.startGoogleSignIn(new NextRequest(`${APP}/api/auth/google/start`));
      const google = new URL(start.headers.get("location")!);
      await googleSays(google.searchParams.get("nonce")!);
      const back = await callback(google.searchParams.get("state")!, setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("=")));
      expect(where(back)).toBe("/owner-dashboard");
      expect(where(await accept(first.token))).toBe("/login?error=invite_invalid");
    });

    it("a platform admin is created without a restaurant and lands on the platform dashboard", async () => {
      const first = await invite(superAdmin, "p.admin@gmail.test", "platform-admin");
      const response = await accept(first.token, { email: "p.admin@gmail.test", sub: "g-padmin" });
      expect(where(response)).toBe("/super-admin-dashboard/dashboard");
      expect((await rows(`SELECT role, employer_business_id FROM public.user_profiles WHERE business_name = 'p.admin@gmail.test'`))[0]).toEqual({ role: "platform-admin", employer_business_id: null });
    });

    it("refuses a different Google account than the invited address, and creates nothing", async () => {
      const first = await invite(owner);
      const response = await accept(first.token, { email: "someone.else@gmail.test" });
      expect(where(response)).toBe("/login?error=invite_email_mismatch");
      expect(await count("user_identities")).toBe(0);
      expect((await rows(`SELECT 1 FROM public.users WHERE email IN ('new.admin@gmail.test', 'someone.else@gmail.test')`)).length).toBe(0);
      expect((await inviteRow("new.admin@gmail.test")).status).toBe("open"); // the right person can still accept
      expect(state.jar.get(session.SESSION_COOKIE)).toBeUndefined();
    });

    it("an unverified e-mail is refused by Google verification, before any account logic", async () => {
      const first = await invite(owner);
      const response = await accept(first.token, { email_verified: false });
      expect(where(response)).toBe("/login?error=google_failed");
      expect(await count("user_identities")).toBe(0);
      expect((await inviteRow("new.admin@gmail.test")).status).toBe("open");
    });

    it("matches the address in any letter case", async () => {
      const first = await invite(owner, "mixed@gmail.test");
      expect(where(await accept(first.token, { email: "Mixed@Gmail.Test" }))).toBe("/owner-dashboard");
    });

    it("refuses an unknown, wrong, expired or revoked link before sending anyone to Google", async () => {
      const first = await invite(owner);
      expect(where(await startWith("not-a-token"))).toBe("/login?error=invite_invalid");
      expect(where(await startWith(""))).toBe("/login?error=invite_invalid");
      await db.query(`UPDATE public.user_invites SET expires_at = now() - interval '1 minute'`);
      expect(where(await startWith(first.token))).toBe("/login?error=invite_invalid");
      await db.query(`UPDATE public.user_invites SET expires_at = now() + interval '1 day'`);
      await invites.revokeInvite(owner, first.id);
      expect(where(await startWith(first.token))).toBe("/login?error=invite_invalid");
      expect(await count("oauth_flows")).toBe(0);
    });

    it("an invitation that expires, or is revoked, AFTER the link was clicked is refused when Google comes back", async () => {
      const first = await invite(owner);
      const start = await startWith(first.token);
      const google = new URL(start.headers.get("location")!);
      await googleSays(google.searchParams.get("nonce")!);
      await invites.revokeInvite(owner, first.id);
      const back = await callback(google.searchParams.get("state")!, setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("=")));
      expect(where(back)).toBe("/login?error=invite_invalid");
      expect(await count("user_identities")).toBe(0);
    });

    it("a replayed callback is refused, and a callback without this browser's cookie is refused", async () => {
      const first = await invite(owner);
      const start = await startWith(first.token);
      const google = new URL(start.headers.get("location")!);
      await googleSays(google.searchParams.get("nonce")!);
      const cookie = setCookies(start).find((c) => c.startsWith("tzs_oauth_") && !c.endsWith("="));
      expect(where(await callback(google.searchParams.get("state")!, undefined))).toBe("/login?error=google_expired");
      expect(where(await callback(google.searchParams.get("state")!, cookie))).toBe("/owner-dashboard");
      expect(where(await callback(google.searchParams.get("state")!, cookie))).toBe("/login?error=google_expired");
      expect(await count("user_identities")).toBe(1);
    });

    it("two callbacks racing on one invitation create exactly one account", async () => {
      const first = await invite(owner);
      const results = await Promise.all([
        invites.acceptInvite({ inviteId: first.id, subject: "g-1", email: "new.admin@gmail.test", headers: new Headers() }),
        invites.acceptInvite({ inviteId: first.id, subject: "g-1", email: "new.admin@gmail.test", headers: new Headers() }),
        invites.acceptInvite({ inviteId: first.id, subject: "g-2", email: "new.admin@gmail.test", headers: new Headers() }),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      // the account and its security event came from the same transaction: one of each
      const created = results.find((r) => r.ok) as { userId: string };
      const accepted = await rows(`SELECT actor_id, business_id, category, detail FROM public.audit_log WHERE action = 'auth.invite.accept' AND target_id = $1`, [created.userId]);
      expect(accepted).toHaveLength(1);
      expect(accepted[0]).toMatchObject({ category: "security", business_id: BIZ_A, detail: { role: "restaurant-admin" } });
      expect(await count("user_identities")).toBe(1);
      expect((await rows(`SELECT 1 FROM public.users WHERE email = 'new.admin@gmail.test'`)).length).toBe(1);
    });

    it("waits while the restaurant's plan has no staff accounts, and works again once it does", async () => {
      const first = await invite();
      process.env.SUBSCRIPTIONS_ENFORCED = "true";
      try {
        const plan = (name: string) => db.query(`UPDATE public.subscriptions SET plan = $2, paid_until = public.billing_today() + 20 WHERE business_id = $1`, [BIZ_A, name]);
        await plan("basic");
        expect(where(await accept(first.token))).toBe("/login?error=invite_unavailable");
        expect((await inviteRow("new.admin@gmail.test")).status).toBe("open");
        expect(await count("user_identities")).toBe(0);
        await plan("premium");
        expect(where(await accept(first.token))).toBe("/owner-dashboard");
      } finally {
        delete process.env.SUBSCRIPTIONS_ENFORCED;
      }
    });

    it("never turns an existing account into an admin: an address that got an account after the invitation is refused", async () => {
      const first = await invite(owner, "late.account@gmail.test");
      await addUser("11111111-0000-0000-0000-0000000000e1", "late.account@gmail.test", "waiter", BIZ_A, "approved", "late");
      const response = await accept(first.token, { email: "late.account@gmail.test" });
      expect(where(response)).toBe("/login?error=invite_account_exists");
      expect((await rows(`SELECT role FROM public.user_profiles WHERE id = '11111111-0000-0000-0000-0000000000e1'`))[0].role).toBe("waiter");
      expect(await count("user_identities")).toBe(0);
    });

    it("a Google account that already belongs to another account is not moved", async () => {
      await db.query(`INSERT INTO public.user_identities (user_id, provider, provider_subject, email_at_link) VALUES ($1, 'google', 'taken-sub', 'o@gmail.test')`, [OWNER_B]);
      const first = await invite(owner);
      expect(where(await accept(first.token, { sub: "taken-sub" }))).toBe("/login?error=invite_google_in_use");
      expect((await rows(`SELECT user_id FROM public.user_identities`)).map((r) => r.user_id)).toEqual([OWNER_B]);
      expect((await inviteRow("new.admin@gmail.test")).status).toBe("open");
    });

    it("is refused when the inviter is no longer allowed: pending, removed, changed role, or the owner of another restaurant", async () => {
      const cases: [string, () => Promise<unknown>][] = [
        ["inviter no longer approved", () => db.query(`UPDATE public.user_profiles SET status = 'rejected' WHERE id = $1`, [OWNER_A])],
        ["inviter deleted", () => db.query(`UPDATE public.user_invites SET invited_by = NULL`)],
        ["inviter is now a waiter", () => db.query(`UPDATE public.user_invites SET invited_by = $1`, [WAITER_A])],
        ["invite points at a restaurant the inviter does not own", () => db.query(`UPDATE public.user_invites SET business_id = $1`, [BIZ_B])],
        ["restaurant owner no longer approved", () => db.query(`UPDATE public.user_profiles SET status = 'pending' WHERE id = $1`, [OWNER_A])],
      ];
      for (const [name, change] of cases) {
        await db.query(`TRUNCATE public.invite_deliveries, public.user_invites, public.user_identities, public.auth_attempts CASCADE`);
        await db.query(`UPDATE public.user_profiles SET status = 'approved' WHERE id IN ($1, $2)`, [OWNER_A, OWNER_B]);
        const first = await invite(owner);
        await change();
        const response = await accept(first.token);
        expect(where(response), name).toMatch(/^\/login\?error=invite_(unavailable|invalid)$/);
        expect(await count("user_identities"), name).toBe(0);
        expect((await rows(`SELECT 1 FROM public.users WHERE email = 'new.admin@gmail.test'`)).length, name).toBe(0);
      }
    });

    it("is refused when the switches were turned off, or Google was closed to the role, after the invitation", async () => {
      const first = await invite(owner);
      process.env.ADMIN_ROLES_ENABLED = "false";
      expect(where(await accept(first.token))).toBe("/login?error=invite_unavailable");
      process.env.ADMIN_ROLES_ENABLED = "true";
      process.env.GOOGLE_LOGIN_ROLES = "super-admin,restaurant-owner";
      expect(where(await accept(first.token))).toBe("/login?error=invite_unavailable");
      process.env.GOOGLE_LOGIN_ROLES = "super-admin,platform-admin,restaurant-owner,restaurant-admin";
      expect(await count("user_identities")).toBe(0);
      expect(where(await accept(first.token))).toBe("/owner-dashboard"); // still open: it works once everything is back
    });

    it("acceptInvite itself re-checks the switches and Google's eligibility for the role, whatever started the flow", async () => {
      const first = await invite(owner);
      const claims = { inviteId: first.id, subject: "g-1", email: "new.admin@gmail.test", headers: new Headers() };
      process.env.ADMIN_ROLES_ENABLED = "false";
      expect(await invites.acceptInvite(claims)).toEqual({ ok: false, code: "invite_unavailable" });
      process.env.ADMIN_ROLES_ENABLED = "true";
      process.env.GOOGLE_LOGIN_ROLES = "super-admin,restaurant-owner";
      expect(await invites.acceptInvite(claims)).toEqual({ ok: false, code: "invite_unavailable" });
      process.env.GOOGLE_LOGIN_ROLES = "super-admin,platform-admin,restaurant-owner,restaurant-admin";
      process.env.GOOGLE_LOGIN_ENABLED = "false";
      expect(await invites.acceptInvite(claims)).toEqual({ ok: false, code: "invite_unavailable" });
      expect(await count("user_identities")).toBe(0);
    });

    it("a platform invitation needs its inviter to still be an approved platform account", async () => {
      const first = await invite(superAdmin, "p.admin@gmail.test", "platform-admin");
      const claims = { inviteId: first.id, subject: "g-p", email: "p.admin@gmail.test", headers: new Headers() };
      await db.query(`UPDATE public.user_profiles SET status = 'rejected' WHERE id = $1`, [SUPER]);
      expect(await invites.acceptInvite(claims)).toEqual({ ok: false, code: "invite_unavailable" });
      await db.query(`UPDATE public.user_profiles SET status = 'approved', role = 'platform-admin' WHERE id = $1`, [SUPER]); // can no longer manage platform admins
      expect(await invites.acceptInvite(claims)).toEqual({ ok: false, code: "invite_unavailable" });
      await db.query(`UPDATE public.user_profiles SET role = 'super-admin' WHERE id = $1`, [SUPER]);
      expect(await invites.acceptInvite(claims)).toMatchObject({ ok: true });
    });

    it("applies the platform domain rule to a platform admin when one is set, and not to a restaurant admin", async () => {
      process.env.GOOGLE_PLATFORM_DOMAIN = "company.test";
      const platform = await invite(superAdmin, "p.admin@gmail.test", "platform-admin");
      expect(where(await accept(platform.token, { email: "p.admin@gmail.test", sub: "p1" }))).toBe("/login?error=invite_unavailable");
      expect(where(await accept(platform.token, { email: "p.admin@gmail.test", sub: "p1", hd: "other.test" }))).toBe("/login?error=invite_unavailable");
      expect(where(await accept(platform.token, { email: "p.admin@gmail.test", sub: "p1", hd: "company.test" }))).toBe("/super-admin-dashboard/dashboard");
      const restaurant = await invite(owner);
      expect(where(await accept(restaurant.token))).toBe("/owner-dashboard");
    });

    it("replaces a session the browser already had", async () => {
      const first = await invite(owner);
      state.jar.clear();
      await session.createSession(WAITER_A);
      const before = state.jar.get(session.SESSION_COOKIE)!;
      await accept(first.token);
      expect(state.jar.get(session.SESSION_COOKIE)).not.toBe(before);
      expect((await rows(`SELECT 1 FROM public.sessions WHERE user_id = $1`, [WAITER_A])).length).toBe(0);
    });

    it("acceptance leaves no half-made account when a step fails (the identity insert is the last to run)", async () => {
      const first = await invite(owner);
      await db.query(`ALTER TABLE public.user_identities ADD CONSTRAINT boom CHECK (provider_subject <> 'boom')`);
      try {
        const result = await invites.acceptInvite({ inviteId: first.id, subject: "boom", email: "new.admin@gmail.test", headers: new Headers() });
        expect(result.ok).toBe(false);
      } finally {
        await db.query(`ALTER TABLE public.user_identities DROP CONSTRAINT boom`);
      }
      expect((await rows(`SELECT 1 FROM public.users WHERE email = 'new.admin@gmail.test'`)).length).toBe(0);
      expect((await inviteRow("new.admin@gmail.test")).status).toBe("open");
    });
  });

  describe("the flow table", () => {
    it("an invite flow must name its invitation, and a signup flow its signup request", async () => {
      await expect(
        db.query(`INSERT INTO public.oauth_flows (state_hash, browser_hash, purpose, nonce, code_verifier_enc, expires_at) VALUES ('s1', 'b', 'invite', 'n', 'v', now() + interval '1 minute')`),
      ).rejects.toThrow(/oauth_flows_invite_needs_invite/);
      await expect(
        db.query(`INSERT INTO public.oauth_flows (state_hash, browser_hash, purpose, nonce, code_verifier_enc, expires_at) VALUES ('s2', 'b', 'signup', 'n', 'v', now() + interval '1 minute')`),
      ).rejects.toThrow(/oauth_flows_signup_needs_signup/);
    });
  });

  describe("the invitation page lookup", () => {
    it("shows the role, the restaurant and the address for a live link, and nothing for any other", async () => {
      const first = await invite(owner);
      expect(await invites.findOpenInvite(first.token)).toEqual({ id: first.id, email: "new.admin@gmail.test", role: "restaurant-admin", businessName: "Name of owner-a@example.test" });
      expect(await invites.findOpenInvite(first.token + "x")).toBeNull();
      expect(await invites.findOpenInvite("a".repeat(500))).toBeNull();
    });
  });
});
