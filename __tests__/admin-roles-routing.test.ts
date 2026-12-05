import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ROLES } from "@/lib/auth/permissions";
import { homeFor, isPlatformRole, isRestaurantManagerRole, isStaffRole, needsFirstLoginSetup } from "@/lib/auth/routing";
import { accountPath, landingPath } from "@/lib/auth/landing";

// Where each role is sent and which area it may open (the proxy), for the two sub-admin roles as well as the
// existing ones. Showing or hiding things is only about where people are sent; the server decides what is allowed.

const state = vi.hoisted(() => ({ session: null as null | Record<string, unknown> }));
vi.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE: "sid",
  getContextByToken: vi.fn(async () => state.session),
}));
import { proxy } from "@/proxy";

const asRole = (role: string, extra: Record<string, unknown> = {}) => {
  state.session = { id: "u1", email: "x@example.test", role, status: "approved", first_login: false, business_name: "Cafe", phone_number: null, employer_business_id: "biz-1", ...extra };
};
const go = (path: string) => proxy(new NextRequest(`http://localhost:3000${path}`, { headers: { cookie: "sid=token" } }));
const outcome = (res: Response) =>
  res.headers.get("x-middleware-next") === "1" ? "allowed" : `redirect:${new URL(res.headers.get("location") ?? "http://x/?").pathname}`;

beforeEach(() => {
  state.session = null;
});

describe("which area a role belongs to", () => {
  it("puts every role in exactly one area", () => {
    for (const role of ROLES) {
      const areas = [isPlatformRole(role), isRestaurantManagerRole(role), isStaffRole(role)].filter(Boolean);
      expect(areas, role).toHaveLength(1);
    }
  });

  it("knows nothing about an unknown role", () => {
    for (const role of ["owner", "admin", "", null, undefined, "SUPER-ADMIN"]) {
      expect(isPlatformRole(role)).toBe(false);
      expect(isRestaurantManagerRole(role)).toBe(false);
      expect(isStaffRole(role)).toBe(false);
      expect(homeFor(role)).toBeNull();
    }
  });

  it("only the owner and the super admin have a first-login setup", () => {
    expect(ROLES.filter((r) => needsFirstLoginSetup(r))).toEqual(["super-admin", "restaurant-owner"]);
  });
});

describe("where signing in lands", () => {
  const land = (role: string, first_login = false) => landingPath({ role, first_login });

  it.each([
    ["super-admin", "/super-admin-dashboard/dashboard"],
    ["platform-admin", "/super-admin-dashboard/dashboard"],
    ["restaurant-owner", "/owner-dashboard"],
    ["restaurant-admin", "/owner-dashboard"],
    ["waiter", "/owner-dashboard/order"],
    ["kitchen", "/owner-dashboard/order"],
    ["bar", "/owner-dashboard/order"],
  ])("%s lands on %s", (role, path) => {
    expect(land(role)).toBe(path);
  });

  it("sends a first login to the setup page, whatever the role (as before)", () => {
    expect(land("restaurant-owner", true)).toBe("/information-setup");
  });

  it("keeps the old fallback for a role it does not know: the order page, which refuses it", () => {
    expect(land("something-else")).toBe("/owner-dashboard/order");
  });

  it("keeps the account page of each area", () => {
    expect(accountPath("super-admin")).toBe("/super-admin-dashboard/account");
    expect(accountPath("platform-admin")).toBe("/super-admin-dashboard/account");
    expect(accountPath("restaurant-owner")).toBe("/owner-dashboard/profile");
    expect(accountPath("restaurant-admin")).toBe("/owner-dashboard/profile");
  });
});

describe("platform admin", () => {
  beforeEach(() => asRole("platform-admin", { employer_business_id: null }));

  it("opens the platform pages", async () => {
    for (const path of ["/super-admin-dashboard/dashboard", "/super-admin-dashboard/restaurants", "/super-admin-dashboard/pending-registrations", "/super-admin-dashboard/account"]) {
      expect(outcome(await go(path))).toBe("allowed");
    }
  });

  it("is sent to the platform dashboard from every restaurant page", async () => {
    for (const path of ["/owner-dashboard", "/owner-dashboard/order", "/owner-dashboard/employee", "/owner-dashboard/settings"]) {
      expect(outcome(await go(path))).toBe("redirect:/super-admin-dashboard/dashboard");
    }
  });

  it("is not sent to a business setup it does not have", async () => {
    asRole("platform-admin", { employer_business_id: null, first_login: true });
    expect(outcome(await go("/super-admin-dashboard/dashboard"))).toBe("allowed");
  });
});

describe("restaurant admin", () => {
  beforeEach(() => asRole("restaurant-admin"));

  it("opens every restaurant page, not only the order page", async () => {
    for (const path of ["/owner-dashboard", "/owner-dashboard/dashboard", "/owner-dashboard/menu-setup", "/owner-dashboard/employee", "/owner-dashboard/order", "/owner-dashboard/settings"]) {
      expect(outcome(await go(path))).toBe("allowed");
    }
  });

  it("is sent to the restaurant dashboard from the platform pages", async () => {
    for (const path of ["/super-admin-dashboard/dashboard", "/super-admin-dashboard/restaurants"]) {
      expect(outcome(await go(path))).toBe("redirect:/owner-dashboard");
    }
  });

  it("is not sent to the owner's business setup", async () => {
    asRole("restaurant-admin", { first_login: true });
    expect(outcome(await go("/owner-dashboard/employee"))).toBe("allowed");
  });

  it("can read bills, as the owner can", async () => {
    expect(outcome(await go("/receipt/abc"))).toBe("allowed");
  });
});

describe("the existing roles are unchanged", () => {
  it("the owner still opens restaurant pages and still has the first-login setup", async () => {
    asRole("restaurant-owner");
    expect(outcome(await go("/owner-dashboard/settings"))).toBe("allowed");
    expect(outcome(await go("/super-admin-dashboard/dashboard"))).toBe("redirect:/owner-dashboard");
    asRole("restaurant-owner", { first_login: true });
    expect(outcome(await go("/owner-dashboard"))).toBe("redirect:/information-setup");
  });

  it("the super admin still opens platform pages, is kept off restaurant pages, and has the first-login setup", async () => {
    asRole("super-admin", { employer_business_id: null });
    expect(outcome(await go("/super-admin-dashboard/restaurants"))).toBe("allowed");
    expect(outcome(await go("/owner-dashboard"))).toBe("redirect:/super-admin-dashboard/dashboard");
    asRole("super-admin", { employer_business_id: null, first_login: true });
    expect(outcome(await go("/super-admin-dashboard/dashboard"))).toBe("redirect:/information-setup");
  });

  it("a role the app does not know is sent to /login from both areas", async () => {
    for (const role of ["owner", "admin", "root"]) {
      asRole(role);
      expect(outcome(await go("/owner-dashboard"))).toBe("redirect:/login");
      expect(outcome(await go("/super-admin-dashboard/dashboard"))).toBe("redirect:/login");
    }
  });
});
