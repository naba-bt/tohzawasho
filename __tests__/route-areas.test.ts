import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// What the proxy does with an address when nobody is signed in (lib/auth/route-areas.ts): public pages open, guarded
// areas go to /login, and an address that matches no page is left alone so the app's 404 page answers it (it used to
// go to /login, so a mistyped link looked like a login problem). The last test is the safety net for that rule: a page
// that is in neither list would be a 404 for everyone.

const state = vi.hoisted(() => ({ session: null as null | Record<string, unknown> }));

vi.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE: "sid",
  getContextByToken: vi.fn(async () => state.session),
}));

import { proxy } from "@/proxy";
import { OWNER_DASHBOARD_PAGES, PLATFORM_DASHBOARD_PAGES, isDashboardPage, isProtectedPath, isPublicPath } from "@/lib/auth/route-areas";
import { withNoAccessNotice } from "@/lib/auth/routing";

const signedOut = (path: string) => proxy(new NextRequest(`http://localhost:3000${path}`));
const outcome = (res: Response) =>
  res.headers.get("x-middleware-next") === "1"
    ? "allowed"
    : `redirect:${new URL(res.headers.get("location") ?? "http://x/?").pathname}`;

beforeEach(() => {
  state.session = null;
});

describe("signed out", () => {
  it("opens every public page, the business owners page and the Google verification file included", async () => {
    for (const path of ["/", "/about", "/business-owners", "/restaurants", "/contact", "/login", "/signup/google", "/t/abc123", "/menu/xyz", "/googlef5a9e7be3fb18854.html"]) {
      expect(outcome(await signedOut(path)), path).toBe("allowed");
    }
  });

  it("is sent to /login from every guarded area", async () => {
    for (const path of [
      "/owner-dashboard",
      "/owner-dashboard/order",
      "/super-admin-dashboard/dashboard",
      "/receipt/abc",
      "/menu-preview",
      "/information-setup",
    ]) {
      expect(outcome(await signedOut(path)), path).toBe("redirect:/login");
    }
  });

  it("gets the 404 page, not /login, for an address that matches no page", async () => {
    for (const path of ["/nope", "/abuot", "/owner-dashboardx", "/receipts", "/some/deep/path"]) {
      expect(outcome(await signedOut(path)), path).toBe("allowed");
    }
  });

  it("keeps the 404 rule to whole path segments", () => {
    expect(isProtectedPath("/owner-dashboard")).toBe(true);
    expect(isProtectedPath("/owner-dashboard/x")).toBe(true);
    expect(isProtectedPath("/owner-dashboardx")).toBe(false);
    expect(isPublicPath("/t")).toBe(true);
    expect(isPublicPath("/tx")).toBe(false);
  });
});

describe("signed in", () => {
  it("still gets the 404 page for an address that matches no page", async () => {
    state.session = { id: "u1", role: "restaurant-owner", status: "approved", first_login: false };
    const res = await proxy(new NextRequest("http://localhost:3000/nope", { headers: { cookie: "sid=token" } }));
    expect(outcome(res)).toBe("allowed");
  });
});

describe("a person sent away from a page they may not use", () => {
  const signedInAs = (role: string) => {
    state.session = { id: "u1", role, status: "approved", first_login: false, employer_business_id: "biz-1" };
  };
  const location = async (path: string) =>
    (await proxy(new NextRequest(`http://localhost:3000${path}`, { headers: { cookie: "sid=token" } }))).headers.get("location");

  it("is told so on the page they land on", async () => {
    signedInAs("waiter");
    expect(await location("/owner-dashboard/settings")).toBe("http://localhost:3000/owner-dashboard/order?notice=no_access");
    signedInAs("restaurant-owner");
    expect(await location("/super-admin-dashboard/dashboard")).toBe("http://localhost:3000/owner-dashboard?notice=no_access");
    signedInAs("super-admin");
    expect(await location("/owner-dashboard/order")).toBe("http://localhost:3000/super-admin-dashboard/dashboard?notice=no_access");
  });

  it("is not told anything for the bare dashboard address, which is only their home", async () => {
    for (const role of ["waiter", "kitchen", "bar"]) {
      signedInAs(role);
      expect(await location("/owner-dashboard"), role).toBe("http://localhost:3000/owner-dashboard/order");
      expect(await location("/owner-dashboard/"), role).toBe("http://localhost:3000/owner-dashboard/order");
    }
  });

  it("is not told they have no access for an address that matches no page", async () => {
    signedInAs("waiter");
    expect(await location("/owner-dashboard/nope")).toBe("http://localhost:3000/owner-dashboard/order");
    expect(await location("/owner-dashboard/order/nope/deeper")).toBe(null); // order pages are theirs: not sent anywhere
    expect(await location("/super-admin-dashboard/nope")).toBe("http://localhost:3000/owner-dashboard/order");
    signedInAs("restaurant-owner");
    expect(await location("/super-admin-dashboard/nope")).toBe("http://localhost:3000/owner-dashboard");
    signedInAs("super-admin");
    expect(await location("/owner-dashboard/nope")).toBe("http://localhost:3000/super-admin-dashboard/dashboard");
  });

  it("is still told for a page that exists, in either dashboard", async () => {
    signedInAs("waiter");
    expect(await location("/owner-dashboard/settings/")).toBe("http://localhost:3000/owner-dashboard/order?notice=no_access");
    signedInAs("restaurant-owner");
    expect(await location("/super-admin-dashboard/restaurants")).toBe("http://localhost:3000/owner-dashboard?notice=no_access");
  });

  it("adds the mark to an address with or without a query", () => {
    expect(withNoAccessNotice("/owner-dashboard/order")).toBe("/owner-dashboard/order?notice=no_access");
    expect(withNoAccessNotice("/owner-dashboard/order?a=1")).toBe("/owner-dashboard/order?a=1&notice=no_access");
  });

  it("is not told anything when the redirect is to the sign-in", async () => {
    expect(await location("/owner-dashboard/order")).toBe("http://localhost:3000/login"); // no session: signedInAs not called
  });
});

// --- every page under app/ is public or guarded ---------------------------------------------------------------------

const APP_DIR = join(process.cwd(), "app");

function pagePaths(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) found.push(...pagePaths(full));
    else if (/^page\.(tsx|ts|jsx|js)$/.test(name)) {
      const segments = relative(APP_DIR, dir)
        .split(sep)
        .filter((segment) => segment && !/^\(.*\)$/.test(segment)); // route groups are not part of the address
      found.push(`/${segments.join("/")}`);
    }
  }
  return found;
}

describe("the list of dashboard pages", () => {
  it("is exactly the pages under app/owner-dashboard and app/super-admin-dashboard", () => {
    const pages = pagePaths(APP_DIR);
    const real = (area: string) => pages.filter((path) => path === area || path.startsWith(`${area}/`)).sort();
    expect([...OWNER_DASHBOARD_PAGES].sort(), "update OWNER_DASHBOARD_PAGES in lib/auth/route-areas.ts").toEqual(real("/owner-dashboard"));
    expect([...PLATFORM_DASHBOARD_PAGES].sort(), "update PLATFORM_DASHBOARD_PAGES in lib/auth/route-areas.ts").toEqual(real("/super-admin-dashboard"));
  });

  it("ignores a trailing slash and anything that is not a page", () => {
    expect(isDashboardPage("/owner-dashboard/tables/")).toBe(true);
    expect(isDashboardPage("/owner-dashboard")).toBe(true);
    expect(isDashboardPage("/owner-dashboard/nope")).toBe(false);
    expect(isDashboardPage("/super-admin-dashboard")).toBe(false); // that address has no page
    expect(isDashboardPage("/super-admin-dashboard/billing/5f0c")).toBe(true); // a page for one restaurant
    expect(isDashboardPage("/super-admin-dashboard/billing/5f0c/more")).toBe(false);
    expect(isDashboardPage("/super-admin-dashboard/billingx")).toBe(false);
  });
});

describe("the pages under app/", () => {
  it("is each in the public list or under a guarded area", () => {
    const pages = pagePaths(APP_DIR);
    expect(pages.length).toBeGreaterThan(10); // the walk found the pages
    const unlisted = pages.filter((path) => !isPublicPath(path) && !isProtectedPath(path));
    expect(unlisted, "add these to lib/auth/route-areas.ts, or they are a 404 for everyone").toEqual([]);
  });
});
