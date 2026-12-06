import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { NextRequest, NextResponse } from "next/server";

// The writers of phase 3 (docs/plans/audit-logging.md, section 11, test 6): each decision is recorded in the SAME transaction as
// the change, exactly once, and an audit record that cannot be written stops the change. Real Postgres (`npm run test:db`); the
// guards are replaced so the real actions and routes run against the real tables.

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL;
const suite = ADMIN_URL ? describe : describe.skip;

const SUPER = "11111111-0000-0000-0000-000000000001";
const OWNER = "11111111-0000-0000-0000-0000000000a1";
const OWNER_B = "11111111-0000-0000-0000-0000000000b1";
const PENDING = "11111111-0000-0000-0000-0000000000c1";
const BIZ = "22222222-0000-0000-0000-00000000000a";
const BIZ_B = "22222222-0000-0000-0000-00000000000b";
const TABLE = "33333333-0000-0000-0000-00000000000a";
const SIGNUP = "44444444-0000-0000-0000-00000000000a";

const state = vi.hoisted(() => ({
  guard: null as null | { ok: true; userId: string; businessId: string; role: string },
  user: null as null | { userId: string; role: string; businessId: string | null; label: string | null },
}));
vi.mock("@/lib/auth/roles", () => ({
  requirePermission: async () => state.guard ?? { ok: false, error: "User not authenticated" },
  requirePermissionForRoute: async () => state.guard ?? { ok: false, response: NextResponse.json({ success: false }, { status: 401 }) },
}));
vi.mock("@/lib/auth/business", () => ({ getCurrentUserContext: async () => state.user, getOwnedBusinessId: async () => state.user?.businessId ?? null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: () => Promise<unknown>) => fn }));
vi.mock("@/lib/email/service", () => ({ sendApprovalEmail: vi.fn(async () => ({ success: true })), sendRejectionEmail: vi.fn(async () => ({ success: true })) }));
vi.mock("@/lib/supabase/storage", () => ({ deleteFileFromSupabase: vi.fn(async () => undefined) }));

suite("the audited writers (real database)", () => {
  let dbName = "";
  let admin: pg.Client;
  let db: pg.Client;
  let closePool: () => Promise<void>;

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
  const addUser = async (id: string, email: string, role: string, name: string, status = "approved") => {
    await db.query(`INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, $3)`, [id, email, hash]);
    await db.query(`INSERT INTO public.user_profiles (id, business_name, phone_number, role, status, first_login) VALUES ($1, $2, '17000000', $3, $4, false)`, [id, name, role, status]);
  };
  const addBusiness = (id: string, owner: string, extra = "") =>
    db.query(`INSERT INTO public.business_information (id, user_id, business_type, location, gst_rate, service_charge_rate) VALUES ($1, $2, 'cafe', 'Thimphu', 5, 10)${extra}`, [id, owner]);

  beforeEach(async () => {
    process.env.DELEGATED_PERMISSIONS_ENABLED = "true";
    await db.query(`SELECT set_config('app.audit_prune', 'on', false)`);
    await db.query(`DELETE FROM public.audit_log`);
    await db.query(`SELECT set_config('app.audit_prune', '', false)`);
    await db.query(`TRUNCATE public.payments, public.orders, public.restaurant_tables, public.business_hours, public.business_settings, public.signup_requests, public.sessions, public.business_information, public.user_profiles, public.users CASCADE`);
    await addUser(SUPER, "super@example.test", "super-admin", "Super");
    await addUser(OWNER, "owner@example.test", "restaurant-owner", "Momo House");
    await addBusiness(BIZ, OWNER);
    await addUser(OWNER_B, "owner-b@example.test", "restaurant-owner", "Tea Room");
    await addBusiness(BIZ_B, OWNER_B);
    await db.query(`INSERT INTO public.restaurant_tables (id, business_id, table_number) VALUES ($1, $2, '4')`, [TABLE, BIZ]);
    asOwner();
  });

  const asOwner = () => {
    state.guard = { ok: true, userId: OWNER, businessId: BIZ, role: "restaurant-owner" };
    state.user = { userId: OWNER, role: "restaurant-owner", businessId: BIZ, label: "owner@example.test" };
  };
  const asSuper = () => {
    state.guard = { ok: true, userId: SUPER, businessId: "", role: "super-admin" };
    state.user = { userId: SUPER, role: "super-admin", businessId: null, label: "super@example.test" };
  };
  /** A guard whose user id the audit envelope refuses: the record cannot be built, so nothing may be saved. */
  const asBrokenAudit = () => {
    state.guard = { ok: true, userId: "not-a-uuid", businessId: BIZ, role: "restaurant-owner" };
  };
  const events = async (action?: string) =>
    (await db.query(`SELECT * FROM public.audit_log ${action ? "WHERE action = $1" : ""} ORDER BY id`, action ? [action] : [])).rows;
  const biz = async (id = BIZ) => (await db.query(`SELECT * FROM public.business_information WHERE id = $1`, [id])).rows[0];

  describe("tax rates and the payment QR", () => {
    it("records the change from and to, and nothing when nothing changed", async () => {
      const { updateTaxSettings } = await import("@/lib/actions/settings/actions");
      expect(await updateTaxSettings({ gst_rate: 5, service_charge_rate: 10 })).toEqual({ success: true });
      expect(await events()).toHaveLength(0);
      expect(await updateTaxSettings({ gst_rate: 7, service_charge_rate: 10 })).toEqual({ success: true });
      const [row] = await events("settings.tax.update");
      expect(row).toMatchObject({ category: "audit", actor_id: OWNER, business_id: BIZ, ip: null });
      expect(row.changes).toEqual({ gst_rate: { from: 5, to: 7 } });
      expect(Number((await biz()).gst_rate)).toBe(7);
    });

    it("saves the GST No, records it, keeps it when left out, and clears it when blank", async () => {
      const { updateTaxSettings } = await import("@/lib/actions/settings/actions");
      expect((await biz()).gst_number).toBeNull();
      expect(await updateTaxSettings({ gst_rate: 5, service_charge_rate: 10, gst_number: "  BT 12345  /A " })).toEqual({ success: true });
      expect((await biz()).gst_number).toBe("BT 12345 /A");
      const [row] = await events("settings.tax.update");
      expect(row.changes).toEqual({ gst_number: { from: null, to: "BT 12345 /A" } });

      // a call that only changes the rates leaves the number alone
      expect(await updateTaxSettings({ gst_rate: 6, service_charge_rate: 10 })).toEqual({ success: true });
      expect((await biz()).gst_number).toBe("BT 12345 /A");

      // the same number again is not a change
      const before = (await events("settings.tax.update")).length;
      expect(await updateTaxSettings({ gst_rate: 6, service_charge_rate: 10, gst_number: "BT 12345 /A" })).toEqual({ success: true });
      expect(await events("settings.tax.update")).toHaveLength(before);

      // blank clears it
      expect(await updateTaxSettings({ gst_rate: 6, service_charge_rate: 10, gst_number: "   " })).toEqual({ success: true });
      expect((await biz()).gst_number).toBeNull();
      const last = (await events("settings.tax.update")).at(-1);
      expect(last?.changes).toEqual({ gst_number: { from: "BT 12345 /A", to: null } });
    });

    it("refuses a GST No that does not look like a number, and changes nothing", async () => {
      const { updateTaxSettings } = await import("@/lib/actions/settings/actions");
      const result = await updateTaxSettings({ gst_rate: 9, service_charge_rate: 12, gst_number: "<b>x</b>" });
      expect(result).toMatchObject({ success: false });
      expect(Number((await biz()).gst_rate)).toBe(5);
      expect((await biz()).gst_number).toBeNull();
      expect(await events()).toHaveLength(0);
    });

    it("keeps one restaurant's GST No apart from another's", async () => {
      const { updateTaxSettings } = await import("@/lib/actions/settings/actions");
      await updateTaxSettings({ gst_rate: 5, service_charge_rate: 10, gst_number: "OWNER-A-1" });
      expect((await biz(BIZ)).gst_number).toBe("OWNER-A-1");
      expect((await biz(BIZ_B)).gst_number).toBeNull();
    });

    it("does not change the rates when the record cannot be written", async () => {
      const { updateTaxSettings } = await import("@/lib/actions/settings/actions");
      asBrokenAudit();
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const result = await updateTaxSettings({ gst_rate: 9, service_charge_rate: 12 });
      spy.mockRestore();
      expect(result.success).toBe(false);
      expect(Number((await biz()).gst_rate)).toBe(5);
      expect(await events()).toHaveLength(0);
    });

    it("records that the payment QR changed and never what it holds", async () => {
      const { updatePaymentQr } = await import("@/lib/actions/settings/actions");
      const payload = "000201010211MERCHANT-ACCOUNT-1234567890";
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      await updatePaymentQr(payload); // not a valid NQR: refused before anything is written
      spy.mockRestore();
      await db.query(`UPDATE public.business_information SET payment_qr_payload = 'OLD-QR-PAYLOAD-999' WHERE id = $1`, [BIZ]);
      const saved = await updatePaymentQr(null); // clearing it is a change too
      expect(saved.success).toBe(true);
      const rows = await events("settings.payment-qr.update");
      expect(rows).toHaveLength(1);
      expect(rows[0].changes).toEqual({ changed: true });
      expect(JSON.stringify(rows)).not.toContain("OLD-QR-PAYLOAD");
      expect(JSON.stringify(rows)).not.toContain("MERCHANT-ACCOUNT");
      expect((await biz()).payment_qr_payload).toBeNull();
      await updatePaymentQr(null); // already empty: no second record
      expect(await events("settings.payment-qr.update")).toHaveLength(1);
    });
  });

  describe("replacing a table's QR", () => {
    it("replaces the token and records it with the table's name; a broken record keeps the old QR", async () => {
      const { replaceTableQR } = await import("@/lib/actions/table/actions");
      const before = (await db.query(`SELECT public_token FROM public.restaurant_tables WHERE id = $1`, [TABLE])).rows[0].public_token;
      asBrokenAudit();
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect((await replaceTableQR(TABLE)).success).toBe(false);
      spy.mockRestore();
      expect((await db.query(`SELECT public_token FROM public.restaurant_tables WHERE id = $1`, [TABLE])).rows[0].public_token).toBe(before);
      asOwner();
      expect(await replaceTableQR(TABLE)).toEqual({ success: true });
      const after = (await db.query(`SELECT public_token FROM public.restaurant_tables WHERE id = $1`, [TABLE])).rows[0].public_token;
      expect(after).not.toBe(before);
      const rows = await events("table.qr.replace");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ target_label: "Table 4", business_id: BIZ });
      expect(JSON.stringify(rows)).not.toContain(before);
      expect(JSON.stringify(rows)).not.toContain(after);
    });

    it("does not touch or record another restaurant's table", async () => {
      const { replaceTableQR } = await import("@/lib/actions/table/actions");
      state.guard = { ok: true, userId: OWNER_B, businessId: BIZ_B, role: "restaurant-owner" };
      expect(await replaceTableQR(TABLE)).toEqual({ success: false, error: "Table not found" });
      expect(await events()).toHaveLength(0);
    });
  });

  describe("platform decisions", () => {
    it("records a customer ordering change against the restaurant, as the platform's own decision", async () => {
      const { setRestaurantCustomerOrdering } = await import("@/lib/actions/admin/actions");
      asSuper();
      expect((await setRestaurantCustomerOrdering(BIZ, true)).success).toBe(true);
      const [row] = await events("restaurant.features.update");
      expect(row).toMatchObject({ actor_id: SUPER, actor_role: "super-admin", business_id: BIZ, target_label: "Momo House" });
      expect(row.changes).toEqual({ customer_ordering: { from: false, to: true } });
      await setRestaurantCustomerOrdering(BIZ, true); // no change: no record
      expect(await events("restaurant.features.update")).toHaveLength(1);
      await setRestaurantCustomerOrdering(BIZ, false);
      expect((await events("restaurant.features.update"))[1].changes).toEqual({ customer_ordering: { from: true, to: false } });
      expect(await setRestaurantCustomerOrdering("55555555-0000-4000-8000-000000000001", true)).toMatchObject({ success: false, error: "Restaurant not found" });
    });

    it("suspends and reinstates with one record each, ends the owner's sessions, and rolls back together", async () => {
      const { PATCH } = await import("@/app/api/admin/restaurants/route");
      asSuper();
      const patch = (newStatus: string, id = OWNER) =>
        PATCH(new NextRequest("http://localhost/api", { method: "PATCH", body: JSON.stringify({ restaurantId: id, newStatus }), headers: { "content-type": "application/json" } }));
      await db.query(`INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, 'h1', now() + interval '1 day')`, [OWNER]);

      expect((await patch("active")).status).toBe(200); // already active: no record
      expect(await events()).toHaveLength(0);

      expect((await patch("suspended")).status).toBe(200);
      expect((await db.query(`SELECT status FROM public.user_profiles WHERE id = $1`, [OWNER])).rows[0].status).toBe("rejected");
      expect((await db.query(`SELECT count(*)::int AS n FROM public.sessions WHERE user_id = $1`, [OWNER])).rows[0].n).toBe(0);
      expect(await events("restaurant.suspend")).toMatchObject([{ business_id: BIZ, target_label: "Momo House", actor_id: SUPER }]);

      expect((await patch("suspended")).status).toBe(200); // again: no second record
      expect(await events("restaurant.suspend")).toHaveLength(1);

      expect((await patch("active")).status).toBe(200);
      expect(await events("restaurant.reinstate")).toHaveLength(1);

      expect((await patch("suspended", "66666666-0000-4000-8000-000000000001")).status).toBe(404);
      expect((await patch("suspended", "nope")).status).toBe(404);
      expect(await events()).toHaveLength(2);
    });

    it("keeps the status when the record cannot be written", async () => {
      const { PATCH } = await import("@/app/api/admin/restaurants/route");
      state.guard = { ok: true, userId: "not-a-uuid", businessId: "", role: "super-admin" };
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const res = await PATCH(new NextRequest("http://localhost/api", { method: "PATCH", body: JSON.stringify({ restaurantId: OWNER, newStatus: "suspended" }), headers: { "content-type": "application/json" } }));
      spy.mockRestore();
      expect(res.status).toBe(500);
      expect((await db.query(`SELECT status FROM public.user_profiles WHERE id = $1`, [OWNER])).rows[0].status).toBe("approved");
    });

    describe("signup decisions", () => {
      const decide = async (body: object) => {
        const { POST } = await import("@/app/api/admin/signup-requests/route");
        return POST(new NextRequest("http://localhost/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
      };
      beforeEach(async () => {
        await addUser(PENDING, "new@example.test", "restaurant-owner", "New Place", "pending");
        await db.query(
          `INSERT INTO public.signup_requests (id, user_id, business_name, email, phone_number, business_license_url) VALUES ($1, $2, 'New Place', 'new@example.test', '17000000', '/storage/v1/object/public/business-licenses/x.pdf')`,
          [SIGNUP, PENDING],
        );
        asSuper();
      });

      it("approves once, with the request and the profile and one record", async () => {
        const res = await decide({ requestId: SIGNUP, status: "approved" });
        expect(res.status).toBe(200);
        expect((await db.query(`SELECT status FROM public.user_profiles WHERE id = $1`, [PENDING])).rows[0].status).toBe("approved");
        expect((await db.query(`SELECT status, reviewed_by FROM public.signup_requests WHERE id = $1`, [SIGNUP])).rows[0]).toMatchObject({ status: "approved", reviewed_by: SUPER });
        const rows = await events("signup.approve");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ business_id: null, target_label: "New Place" });
        expect(rows[0].detail).toMatchObject({ business_name: "New Place", user_deleted: false });
        expect((await decide({ requestId: SIGNUP, status: "approved" })).status).toBe(400); // already decided: no second record
        expect(await events()).toHaveLength(1);
      });

      it("rejects: the account and request go, the reason is kept (bounded), and the record survives them", async () => {
        const res = await decide({ requestId: SIGNUP, status: "rejected", rejectionReason: "Licence is unreadable" });
        expect(res.status).toBe(200);
        expect((await db.query(`SELECT count(*)::int AS n FROM public.users WHERE id = $1`, [PENDING])).rows[0].n).toBe(0);
        expect((await db.query(`SELECT count(*)::int AS n FROM public.signup_requests WHERE id = $1`, [SIGNUP])).rows[0].n).toBe(0);
        const [row] = await events("signup.reject");
        expect(row.detail).toMatchObject({ business_name: "New Place", reason: "Licence is unreadable", user_deleted: true });
        const { deleteFileFromSupabase } = await import("@/lib/supabase/storage");
        expect(deleteFileFromSupabase).toHaveBeenCalled(); // after the commit
      });

      it("leaves the request pending when the record cannot be written, and sends nothing", async () => {
        state.guard = { ok: true, userId: "not-a-uuid", businessId: "", role: "super-admin" };
        const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const { sendApprovalEmail } = await import("@/lib/email/service");
        vi.mocked(sendApprovalEmail).mockClear();
        expect((await decide({ requestId: SIGNUP, status: "approved" })).status).toBe(500);
        spy.mockRestore();
        expect((await db.query(`SELECT status FROM public.signup_requests WHERE id = $1`, [SIGNUP])).rows[0].status).toBe("pending");
        expect((await db.query(`SELECT status FROM public.user_profiles WHERE id = $1`, [PENDING])).rows[0].status).toBe("pending");
        expect(sendApprovalEmail).not.toHaveBeenCalled();
      });

      it("answers 404 for an unknown request", async () => {
        expect((await decide({ requestId: "77777777-0000-4000-8000-000000000001", status: "approved" })).status).toBe(404);
        expect(await events()).toHaveLength(0);
      });
    });
  });

  describe("the owner's own profile and password", () => {
    const ctx = { actorId: OWNER, actorRole: "restaurant-owner", actorLabel: "owner@example.test", businessId: BIZ, requestId: null, ip: null, userAgent: null };

    it("saves the profile and records which fields changed, never their values", async () => {
      const { saveProfile } = await import("@/lib/business/profile-update");
      const result = await saveProfile({
        userId: OWNER, businessId: BIZ, audit: ctx,
        change: { email: "new-owner@example.test", phoneNumber: "17999999", location: "Paro", description: "Best momo in town", hours: { days: ["Mon", "Tue"], opening: "09:00", closing: "21:00" } },
      });
      expect(result).toEqual({ ok: true, fields: ["email", "phone_number", "location", "description", "hours"] });
      const [row] = await events("account.profile.update");
      expect(row.detail).toEqual({ fields: ["email", "phone_number", "location", "description", "hours"] });
      expect(JSON.stringify(row)).not.toMatch(/new-owner|17999999|Paro|Best momo/);
      expect((await db.query(`SELECT count(*)::int AS n FROM public.business_hours WHERE business_id = $1`, [BIZ])).rows[0].n).toBe(2);
    });

    it("records nothing when the same values are saved again", async () => {
      const { saveProfile } = await import("@/lib/business/profile-update");
      const change = { phoneNumber: "17000000", location: "Thimphu", hours: { days: ["Mon"], opening: "09:00", closing: "21:00" } };
      await saveProfile({ userId: OWNER, businessId: BIZ, audit: ctx, change });
      await db.query(`SELECT set_config('app.audit_prune', 'on', false)`);
      await db.query(`DELETE FROM public.audit_log`);
      await db.query(`SELECT set_config('app.audit_prune', '', false)`);
      expect(await saveProfile({ userId: OWNER, businessId: BIZ, audit: ctx, change })).toEqual({ ok: true, fields: [] });
      expect(await events()).toHaveLength(0);
    });

    it("says an email is taken, and changes and records nothing", async () => {
      const { saveProfile } = await import("@/lib/business/profile-update");
      expect(await saveProfile({ userId: OWNER, businessId: BIZ, audit: ctx, change: { email: "owner-b@example.test", location: "Paro" } })).toEqual({ ok: false, code: "email_in_use" });
      expect((await biz()).location).toBe("Thimphu");
      expect(await events()).toHaveLength(0);
    });

    it("refuses another person's restaurant", async () => {
      const { saveProfile } = await import("@/lib/business/profile-update");
      expect(await saveProfile({ userId: OWNER, businessId: BIZ_B, audit: ctx, change: { location: "Paro" } })).toEqual({ ok: false, code: "not_found" });
      expect((await biz(BIZ_B)).location).toBe("Thimphu");
    });

    it("rolls the profile back when the record cannot be written", async () => {
      const { saveProfile } = await import("@/lib/business/profile-update");
      await expect(saveProfile({ userId: OWNER, businessId: BIZ, audit: { ...ctx, actorId: "not-a-uuid" }, change: { location: "Paro" } })).rejects.toThrow(/refused/);
      expect((await biz()).location).toBe("Thimphu");
    });

    it("changes the password with its record, never the password, and ends the other sessions", async () => {
      const { changeOwnPassword } = await import("@/lib/auth/own-password");
      const before = (await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [OWNER])).rows[0].password_hash;
      await db.query(`INSERT INTO public.sessions (user_id, token_hash, expires_at) VALUES ($1, 'other-device', now() + interval '1 day')`, [OWNER]);
      expect(await changeOwnPassword({ userId: OWNER, newPassword: "BrandNew-Pass-9", audit: ctx })).toEqual({ ok: true });
      expect((await db.query(`SELECT count(*)::int AS n FROM public.sessions WHERE user_id = $1`, [OWNER])).rows[0].n).toBe(0);
      const after = (await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [OWNER])).rows[0].password_hash;
      expect(after).not.toBe(before);
      expect(bcrypt.compareSync("BrandNew-Pass-9", after)).toBe(true);
      const rows = await events("account.password.change");
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toMatch(/BrandNew|\$2[aby]\$/);
    });

    it("leaves the password alone when the record cannot be written", async () => {
      const { changeOwnPassword } = await import("@/lib/auth/own-password");
      const before = (await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [OWNER])).rows[0].password_hash;
      await expect(changeOwnPassword({ userId: OWNER, newPassword: "BrandNew-Pass-9", audit: { ...ctx, actorId: "not-a-uuid" } })).rejects.toThrow(/refused/);
      expect((await db.query(`SELECT password_hash FROM public.users WHERE id = $1`, [OWNER])).rows[0].password_hash).toBe(before);
    });
  });

  describe("payment corrections", () => {
    const ORDER = "88888888-0000-4000-8000-000000000001";
    const PAYMENT = "99999999-0000-4000-8000-000000000001";
    const participant = (over: object = {}) => ({ participant_id: "p1", person_index: 1, phone_number: "17123456", bank_name: "mBOB", journal_number: "J-1", amount: 100, ...over });
    beforeEach(async () => {
      await db.query(`INSERT INTO public.orders (id, business_id, table_id, items, total, payment_status) VALUES ($1, $2, $3, '[]', 100, 'completed')`, [ORDER, BIZ, TABLE]);
      await db.query(
        `INSERT INTO public.payments (id, order_id, business_id, payment_mode, split_strategy, total_amount, participants_json, bank_name, phone_number, journal_number)
         VALUES ($1, $2, $3, 'pay_all', 'none', 100, $4::jsonb, 'mBOB', '17123456', 'J-1')`,
        [PAYMENT, ORDER, BIZ, JSON.stringify([participant()])],
      );
    });

    it("records a corrected payment mode, once, and nothing when nothing changed", async () => {
      const { updatePayment } = await import("@/lib/actions/payment/actions");
      expect((await updatePayment(PAYMENT, { payment_mode: "pay_all" })).success).toBe(true);
      expect(await events()).toHaveLength(0);
      expect((await updatePayment(PAYMENT, { payment_mode: "split_bill", split_strategy: "equal" })).success).toBe(true);
      const [row] = await events("payment.update");
      expect(row).toMatchObject({ business_id: BIZ, target_label: "Table 4" });
      expect(row.changes).toEqual({ payment_mode: { from: "pay_all", to: "split_bill" }, split_strategy: { from: "none", to: "equal" } });
    });

    it("keeps the payment unchanged when the record cannot be written", async () => {
      const { updatePayment } = await import("@/lib/actions/payment/actions");
      asBrokenAudit();
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect((await updatePayment(PAYMENT, { payment_mode: "split_bill" })).success).toBe(false);
      spy.mockRestore();
      expect((await db.query(`SELECT payment_mode FROM public.payments WHERE id = $1`, [PAYMENT])).rows[0].payment_mode).toBe("pay_all");
    });

    it("records which participant details were corrected, never the numbers themselves", async () => {
      const { updatePaymentParticipant } = await import("@/lib/actions/payment/actions");
      expect((await updatePaymentParticipant(PAYMENT, "p1", { journal_number: "J-SECRET-777", phone_number: "17000099" })).success).toBe(true);
      const [row] = await events("payment.participant.update");
      expect(row.detail).toMatchObject({ participant: "Person 1", fields: ["phone_number", "journal_number"], table: "4" });
      expect(JSON.stringify(row)).not.toMatch(/J-SECRET|17000099|17123456/);
      expect((await updatePaymentParticipant(PAYMENT, "p1", { bank_name: "Cash" })).success).toBe(true);
      expect((await events("payment.participant.update"))[1].changes).toEqual({ method: { from: "mBOB", to: "Cash" } });
    });
  });
});
