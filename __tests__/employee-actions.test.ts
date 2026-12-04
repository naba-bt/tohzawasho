import { beforeEach, describe, expect, it, vi } from "vitest";

// The Employees server actions are thin: they ask the guard who is calling, ask for the caller's password where
// it is needed, and hand the work to lib/auth/accounts.ts (whose rules are tested against a real database in
// accounts-db.test.ts). These tests pin the wiring: the right permission, the restaurant from the guard and never
// from the request, the password asked BEFORE anything changes, and nothing done after a refusal.

const state = vi.hoisted(() => ({
  guard: { ok: true, userId: "user-1", businessId: "biz-1", role: "restaurant-owner" } as
    | { ok: true; userId: string; businessId: string; role: string }
    | { ok: false; error: string },
  asked: [] as string[],
  password: { ok: true } as { ok: true } | { ok: false; reason: string; error: string },
  signedIn: { id: "user-1", email: "owner@example.test" } as { id: string; email: string } | null,
  calls: [] as Array<[string, ...unknown[]]>,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "9.9.9.9" }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => state.signedIn }));
vi.mock("@/lib/auth/roles", () => ({
  requirePermission: async (permission: string) => {
    state.asked.push(permission);
    return state.guard;
  },
}));
// The actions ask confirmSensitive (a password, or a recent Google confirmation: reauth tests cover the latter).
// "confirmPassword" is the name this test has always used for that one check.
vi.mock("@/lib/auth/reauth", () => ({
  confirmSensitive: async (user: unknown, password: string) => {
    state.calls.push(["confirmPassword", user, password]);
    return state.password;
  },
}));
vi.mock("@/lib/auth/accounts", () => {
  const record = (name: string, result: unknown) => async (...args: unknown[]) => {
    state.calls.push([name, ...args]);
    return result;
  };
  return {
    createStaffAccount: record("createStaffAccount", { ok: true, id: "new-id", username: "new_user" }),
    removeAccount: record("removeAccount", { ok: true }),
    renameStaffAccount: record("renameStaffAccount", { ok: true, username: "x" }),
    resetAccountPassword: record("resetAccountPassword", { ok: true }),
    listStaff: record("listStaff", [
      { id: "w1", username: "w_one", role: "waiter", status: "approved", employer_business_id: "biz-1", first_login: false, created_at: "t", updated_at: "t" },
    ]),
    listAccountHistory: record("listAccountHistory", [{ id: "a1" }]),
  };
});

import {
  createWaiter,
  deleteWaiter,
  getAccountHistory,
  getWaiters,
  updateWaiterPassword,
  updateWaiterUsername,
} from "@/lib/actions/employee/actions";

const actor = { userId: "user-1", role: "restaurant-owner", businessId: "biz-1" };
const names = () => state.calls.map((c) => c[0]);

beforeEach(() => {
  state.guard = { ok: true, userId: "user-1", businessId: "biz-1", role: "restaurant-owner" };
  state.asked = [];
  state.password = { ok: true };
  state.signedIn = { id: "user-1", email: "owner@example.test" };
  state.calls = [];
});

describe("every employee action", () => {
  const all: Array<[string, () => Promise<{ success: boolean; error?: string }>]> = [
    ["getWaiters", () => getWaiters()],
    ["createWaiter", () => createWaiter({ username: "someone", password: "secret1", role: "waiter" })],
    ["deleteWaiter", () => deleteWaiter("target")],
    ["updateWaiterUsername", () => updateWaiterUsername("target", "new_name", "pw")],
    ["updateWaiterPassword", () => updateWaiterPassword("target", "new-password", "pw")],
  ];

  it.each(all)("%s asks for staff:manage", async (_name, run) => {
    await run();
    expect(state.asked).toEqual(["staff:manage"]);
  });

  it.each(all)("%s does nothing for a caller the guard refuses", async (_name, run) => {
    state.guard = { ok: false, error: "You do not have permission to do this" };
    expect(await run()).toEqual({ success: false, error: "You do not have permission to do this" });
    expect(state.calls).toEqual([]);
  });
});

describe("what the actions pass on", () => {
  it("uses the restaurant from the guard for every call, whatever the request says", async () => {
    state.guard = { ok: true, userId: "admin-1", businessId: "biz-9", role: "restaurant-admin" };
    const admin = { userId: "admin-1", role: "restaurant-admin", businessId: "biz-9" };
    await getWaiters();
    await createWaiter({ username: "someone", password: "secret1", role: "kitchen" });
    await deleteWaiter("t1");
    await updateWaiterUsername("t2", "new_name", "pw");
    await updateWaiterPassword("t3", "new-password", "pw");
    expect(state.calls.filter((c) => c[0] !== "confirmPassword")).toEqual([
      ["listStaff", "biz-9"],
      ["createStaffAccount", admin, { username: "someone", password: "secret1", role: "kitchen" }],
      ["removeAccount", admin, "t1"],
      ["renameStaffAccount", admin, "t2", "new_name"],
      ["resetAccountPassword", admin, "t3", "new-password"],
    ]);
  });

  it("returns the created account to the form", async () => {
    const result = await createWaiter({ username: "someone", password: "secret1", role: "kitchen" });
    expect(result).toMatchObject({
      success: true,
      waiter: { id: "new-id", username: "new_user", role: "kitchen", status: "approved", employer_business_id: "biz-1" },
    });
  });

  it("lists the staff in the form's shape", async () => {
    expect(await getWaiters()).toMatchObject({ success: true, waiters: [{ id: "w1", username: "w_one", role: "waiter" }] });
  });
});

describe("the password the caller must type again", () => {
  it("is asked for, with the signed-in user, before a username or password changes", async () => {
    await updateWaiterUsername("t", "new_name", "my-password");
    await updateWaiterPassword("t", "new-password", "my-password");
    expect(state.calls.filter((c) => c[0] === "confirmPassword")).toEqual([
      ["confirmPassword", state.signedIn, "my-password"],
      ["confirmPassword", state.signedIn, "my-password"],
    ]);
    expect(names().indexOf("confirmPassword")).toBeLessThan(names().indexOf("renameStaffAccount"));
  });

  it("stops the change when it is wrong, missing or throttled, and passes the message on", async () => {
    for (const error of ["Incorrect password", "Enter your password to continue", "Too many failed attempts. Please try again later."]) {
      state.password = { ok: false, reason: "wrong", error };
      state.calls = [];
      expect(await updateWaiterUsername("t", "new_name", "x")).toEqual({ success: false, error });
      expect(await updateWaiterPassword("t", "new-password", "x")).toEqual({ success: false, error });
      expect(names()).toEqual(["confirmPassword", "confirmPassword"]);
    }
  });

  it("is not needed to create or remove an account, as before", async () => {
    await createWaiter({ username: "someone", password: "secret1", role: "waiter" });
    await deleteWaiter("t");
    expect(names()).not.toContain("confirmPassword");
  });

  it("needs a signed-in session as well as the guard", async () => {
    state.signedIn = null;
    expect(await updateWaiterUsername("t", "new_name", "pw")).toEqual({ success: false, error: "Not authenticated" });
    expect(names()).toEqual([]);
  });
});

describe("a refusal from the account rules", () => {
  it("reaches the screen as the message, and nothing is reported as done", async () => {
    const refusal = { ok: false, error: "Account not found" };
    const accounts = await import("@/lib/auth/accounts");
    for (const name of ["createStaffAccount", "removeAccount", "renameStaffAccount", "resetAccountPassword"] as const) {
      vi.spyOn(accounts, name).mockResolvedValueOnce(refusal as never);
    }
    expect(await createWaiter({ username: "someone", password: "secret1", role: "waiter" })).toEqual({ success: false, error: "Account not found" });
    expect(await deleteWaiter("t")).toEqual({ success: false, error: "Account not found" });
    expect(await updateWaiterUsername("t", "new_name", "pw")).toEqual({ success: false, error: "Account not found" });
    expect(await updateWaiterPassword("t", "new-password", "pw")).toEqual({ success: false, error: "Account not found" });
  });
});

describe("getAccountHistory", () => {
  it("asks for account-audit:view and reads the caller's own restaurant", async () => {
    expect(await getAccountHistory()).toEqual({ success: true, entries: [{ id: "a1" }] });
    expect(state.asked).toEqual(["account-audit:view"]);
    expect(state.calls).toEqual([["listAccountHistory", "biz-1"]]);
  });

  it("is refused for a caller without the permission", async () => {
    state.guard = { ok: false, error: "You do not have permission to do this" };
    expect(await getAccountHistory()).toEqual({ success: false, error: "You do not have permission to do this" });
    expect(state.calls).toEqual([]);
  });
});
