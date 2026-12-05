import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// What a granted permission opens for a waiter (plan phase 1b): the proxy lets a waiter reach exactly the pages a
// permission can open, and only while delegation is on; the sidebar shows the pages whose permission was granted; each page
// asks for its permission before it shows anything.

const state = vi.hoisted(() => ({
  session: null as null | Record<string, unknown>,
  access: { ok: false, error: "x" } as { ok: true } | { ok: false; error: string },
  redirected: [] as string[],
}));

vi.mock("@/lib/auth/session", () => ({ SESSION_COOKIE: "sid", getContextByToken: vi.fn(async () => state.session) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    state.redirected.push(to);
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/auth/roles", () => ({ requirePermission: vi.fn(async () => state.access) }));

import { proxy } from "@/proxy";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { DELEGABLE, can, isDelegable, type Permission } from "@/lib/auth/permissions";
import { GRANTABLE_PAGES, GRANTABLE_PAGE_PATHS, STAFF_NAV_GROUPS, staffNavGroups } from "@/lib/owner/pages";

const asRole = (role: string) => {
  state.session = { id: "u1", email: "x@example.test", role, status: "approved", first_login: false, business_name: "Cafe", phone_number: null, employer_business_id: "biz-1" };
};
const go = (path: string) => proxy(new NextRequest(`http://localhost:3000${path}`, { headers: { cookie: "sid=token" } }));
const outcome = (res: Response) =>
  res.headers.get("x-middleware-next") === "1" ? "allowed" : `redirect:${new URL(res.headers.get("location") ?? "http://x/?").pathname}`;

beforeEach(() => {
  state.session = null;
  state.redirected = [];
  state.access = { ok: false, error: "You do not have permission to do this" };
  vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("the proxy", () => {
  it("lets a waiter reach the pages a permission can open, while delegation is on", async () => {
    asRole("waiter");
    for (const path of GRANTABLE_PAGE_PATHS) expect(outcome(await go(path)), path).toBe("allowed");
  });

  it("still sends a waiter away from every other owner page", async () => {
    asRole("waiter");
    for (const path of ["/owner-dashboard/employee", "/owner-dashboard/settings", "/owner-dashboard/profile", "/owner-dashboard/guide", "/owner-dashboard/setup"]) {
      expect(outcome(await go(path)), path).toBe("redirect:/owner-dashboard/order");
    }
  });

  it("sends a waiter away from those pages while delegation is off", async () => {
    vi.stubEnv("DELEGATED_PERMISSIONS_ENABLED", "false");
    asRole("waiter");
    for (const path of GRANTABLE_PAGE_PATHS) expect(outcome(await go(path)), path).toBe("redirect:/owner-dashboard/order");
  });

  it("never lets kitchen or bar reach them: nothing can be granted to those roles", async () => {
    for (const role of ["kitchen", "bar"]) {
      asRole(role);
      for (const path of GRANTABLE_PAGE_PATHS) expect(outcome(await go(path)), `${role} ${path}`).toBe("redirect:/owner-dashboard/order");
    }
  });
});

describe("the pages a grant can open", () => {
  it("each need a permission that can be granted to a waiter and that a waiter lacks by default", () => {
    for (const permission of Object.values(GRANTABLE_PAGES)) {
      expect(isDelegable("waiter", permission), permission).toBe(true);
      expect(can("waiter", permission), permission).toBe(false);
    }
  });

  it("cover every permission that can be granted to a waiter and has a page of its own", () => {
    const withoutPage = Object.keys(DELEGABLE).filter((p) => isDelegable("waiter", p) && !(Object.values(GRANTABLE_PAGES) as string[]).includes(p));
    // These act inside the order page: closing tables and taking payment.
    expect(withoutPage.sort()).toEqual(["payment:record", "session:answer"]);
  });
});

describe("the waiter's sidebar", () => {
  it("is Orders alone with nothing granted, or with grants that open no page", () => {
    expect(staffNavGroups(undefined)).toEqual(STAFF_NAV_GROUPS);
    expect(staffNavGroups([])).toEqual(STAFF_NAV_GROUPS);
    expect(staffNavGroups(["session:answer", "payment:record", "order:create"])).toEqual(STAFF_NAV_GROUPS);
  });

  it("adds exactly the pages whose permission was granted", () => {
    expect(staffNavGroups(["table:manage", "payment:history"])).toEqual([
      { label: "Service", items: ["order"] },
      { label: "Business", items: ["tables", "transactions"] },
    ]);
    const all = staffNavGroups(Object.values(GRANTABLE_PAGES))[1];
    expect(all.items.sort()).toEqual(["dashboard", "menu-setup", "tables", "transactions"]);
  });
});

describe("requirePagePermission", () => {
  it("lets a person with the permission through without redirecting", async () => {
    state.access = { ok: true };
    await expect(requirePagePermission("table:manage" as Permission)).resolves.toBeUndefined();
    expect(state.redirected).toEqual([]);
  });

  it("sends a refused person back to the order page, and a signed-out one to login", async () => {
    await expect(requirePagePermission("table:manage")).rejects.toThrow("NEXT_REDIRECT");
    state.access = { ok: false, error: "User not authenticated" };
    await expect(requirePagePermission("table:manage")).rejects.toThrow("NEXT_REDIRECT");
    expect(state.redirected).toEqual(["/owner-dashboard/order?notice=no_access", "/login"]);
  });
});
