import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Waiter, kitchen and bar staff may only reach the order page. Bills are for owners and waiters
// (kitchen and bar are sent back to the order page). Owners and the super-admin keep their own areas.

const state = vi.hoisted(() => ({
  session: null as null | Record<string, unknown>,
}));

vi.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE: "sid",
  getContextByToken: vi.fn(async () => state.session),
}));

import { proxy } from "@/proxy";

const asRole = (role: string, extra: Record<string, unknown> = {}) => {
  state.session = {
    id: "u1",
    email: "x@example.test",
    role,
    status: "approved",
    first_login: false,
    business_name: "Cafe",
    phone_number: null,
    employer_business_id: "biz-1",
    ...extra,
  };
};

const go = (path: string) =>
  proxy(new NextRequest(`http://localhost:3000${path}`, { headers: { cookie: "sid=token" } }));

const outcome = (res: Response) =>
  res.headers.get("x-middleware-next") === "1"
    ? "allowed"
    : `redirect:${new URL(res.headers.get("location") ?? "http://x/?").pathname}`;

beforeEach(() => {
  state.session = null;
});

describe.each(["waiter", "kitchen", "bar"])("%s staff", (role) => {
  beforeEach(() => asRole(role));

  it("reaches the order page", async () => {
    expect(outcome(await go("/owner-dashboard/order"))).toBe("allowed");
  });

  it("is sent back to the order page from every other owner page", async () => {
    for (const path of [
      "/owner-dashboard/dashboard",
      "/owner-dashboard/menu-setup",
      "/owner-dashboard/employee",
      "/owner-dashboard/transactions",
      "/owner-dashboard/settings",
    ]) {
      expect(outcome(await go(path))).toBe("redirect:/owner-dashboard/order");
    }
  });

  it("is sent to the order page, not the super-admin area", async () => {
    expect(outcome(await go("/super-admin-dashboard/dashboard"))).toBe("redirect:/owner-dashboard/order");
  });

  it("does not need the first-login business setup", async () => {
    asRole(role, { first_login: true });
    expect(outcome(await go("/owner-dashboard/order"))).toBe("allowed");
  });
});

describe("bills", () => {
  it("are kept from kitchen and bar staff", async () => {
    for (const role of ["kitchen", "bar"]) {
      asRole(role);
      expect(outcome(await go("/receipt/abc"))).toBe("redirect:/owner-dashboard/order");
    }
  });

  it("stay open to a waiter and the owner", async () => {
    for (const role of ["waiter", "restaurant-owner"]) {
      asRole(role);
      expect(outcome(await go("/receipt/abc"))).toBe("allowed");
    }
  });
});

describe("a role the proxy does not know", () => {
  it("gets none of the owner pages", async () => {
    asRole("made-up");
    expect(outcome(await go("/owner-dashboard/order"))).toBe("redirect:/login");
  });
});

describe("owner and super-admin are unchanged", () => {
  it("lets the owner reach every owner page", async () => {
    asRole("restaurant-owner", { employer_business_id: null });
    expect(outcome(await go("/owner-dashboard/dashboard"))).toBe("allowed");
    expect(outcome(await go("/owner-dashboard/employee"))).toBe("allowed");
  });

  it("sends an owner away from the super-admin area, and a super-admin away from owner pages", async () => {
    asRole("restaurant-owner", { employer_business_id: null });
    expect(outcome(await go("/super-admin-dashboard/dashboard"))).toBe("redirect:/owner-dashboard/dashboard");
    asRole("super-admin", { employer_business_id: null });
    expect(outcome(await go("/owner-dashboard/order"))).toBe("redirect:/super-admin-dashboard/dashboard");
  });
});
