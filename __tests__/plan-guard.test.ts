import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_PLAN } from "@/lib/plans/features";
import type { PlanAccess } from "@/lib/plans/state";

// How a plan's "no" reaches people (docs/plans/subscription-plans.md, 12.5): the words, the status of a route, the page they
// are sent to, and what happens when the subscription cannot be read. Who is signed in and what the plan is are given here;
// the same rules against real rows are in subscription-enforcement-db.test.ts.

const state = vi.hoisted(() => ({
  context: null as null | { userId: string; role: string | null; businessId: string | null },
  plan: null as unknown,
  reads: 0,
  denied: [] as string[],
}));

vi.mock("@/lib/auth/business", () => ({ getCurrentUserContext: async () => state.context }));
vi.mock("@/lib/audit/security", () => ({ noteAccessDenied: async (_user: string, permission: string) => void state.denied.push(permission) }));
vi.mock("@/lib/plans/subscription", () => ({
  currentPlanAccess: async () => {
    state.reads += 1;
    if (state.plan instanceof Error) throw state.plan;
    return state.plan;
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { planHome, requirePagePermission, requirePlanForPage } from "@/lib/auth/page-guard";
import { homeAfterRefusal, isRefusal } from "@/lib/auth/refusal";
import { FORBIDDEN_MESSAGE, getEffectivePermissions, holdsPermission, requirePermission, requirePermissionForRoute } from "@/lib/auth/roles";
import { permissionsOf } from "@/lib/auth/permissions";

const PREMIUM: PlanAccess = { plan: "premium", settleBefore: null };
const BASIC: PlanAccess = { plan: "basic", settleBefore: null };
const ENDED: PlanAccess = { plan: "none", settleBefore: null };
const NOT_IN_PLAN = "Your plan does not include this";
const HAS_ENDED = "Your subscription has ended";
const UNREADABLE = "We could not check your subscription. Please try again.";

const signIn = (role: string, businessId: string | null = "biz") => {
  state.context = { userId: "u1", role, businessId };
};
const sentTo = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return (error as Error).message.replace("REDIRECT:", "");
  }
  return "stays";
};

beforeEach(() => {
  signIn("restaurant-owner");
  state.plan = PREMIUM;
  state.reads = 0;
  state.denied = [];
  vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "true");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("requirePermission and the plan", () => {
  it("refuses what the plan does not include, in words of its own, and does not log it as someone trying what they may not", async () => {
    state.plan = BASIC;
    expect(await requirePermission("order:create")).toEqual({ ok: false, error: NOT_IN_PLAN });
    state.plan = ENDED;
    expect(await requirePermission("menu:edit")).toEqual({ ok: false, error: HAS_ENDED });
    expect(state.denied).toEqual([]);
    signIn("kitchen");
    await requirePermission("menu:edit"); // the role may not: that is noted, as ever
    expect(state.denied).toEqual(["menu:edit"]);
  });

  it("lets through what the plan includes, also after it has ended", async () => {
    state.plan = BASIC;
    expect((await requirePermission("menu:edit")).ok).toBe(true);
    state.plan = ENDED;
    expect((await requirePermission("billing:view")).ok).toBe(true);
    expect(state.denied).toEqual([]);
  });

  it("asks the role first: someone who may not do it is not told about the plan", async () => {
    state.plan = BASIC;
    signIn("kitchen");
    expect(await requirePermission("menu:edit")).toEqual({ ok: false, error: FORBIDDEN_MESSAGE });
    expect(state.reads).toBe(0);
  });

  it("never asks about a plan for platform staff, even when none can be read", async () => {
    state.plan = new Error("database is down");
    signIn("super-admin", null);
    expect((await requirePermission("restaurant:list")).ok).toBe(true);
    expect(await holdsPermission("restaurant:list")).toBe(true);
    expect((await getEffectivePermissions())?.permissions).toEqual(permissionsOf("super-admin"));
    expect(state.reads).toBe(0);
  });

  it("refuses when the subscription cannot be read, says that, and does not log it as someone's refusal", async () => {
    state.plan = new Error("database is down");
    expect(await requirePermission("menu:edit")).toEqual({ ok: false, error: UNREADABLE });
    expect(await holdsPermission("menu:edit")).toBe(false);
    expect((await getEffectivePermissions())?.permissions.sort()).toEqual(["billing:manage", "billing:view"]);
    expect(state.denied).toEqual([]);
  });

  it("answers a route with 403 and the reason, so a person who is allowed is not told Access denied", async () => {
    const answer = async () => {
      const guard = await requirePermissionForRoute("analytics:view");
      return guard.ok ? "ok" : [guard.response.status, (await guard.response.json()).error];
    };
    expect(await answer()).toBe("ok");
    state.plan = BASIC;
    expect(await answer()).toEqual([403, NOT_IN_PLAN]);
    state.plan = ENDED;
    expect(await answer()).toEqual([403, HAS_ENDED]);
    state.plan = new Error("database is down");
    expect(await answer()).toEqual([403, UNREADABLE]);
    signIn("kitchen");
    expect(await answer()).toEqual([403, "Access denied"]);
    state.context = null;
    expect(await answer()).toEqual([401, "Unauthorized"]);
  });
});

describe("holdsPermission and getEffectivePermissions", () => {
  it("say what the server would allow, without recording anything", async () => {
    state.plan = BASIC;
    expect(await holdsPermission("order:view")).toBe(false);
    expect(await holdsPermission("waiter-call:answer")).toBe(true);
    const shown = (await getEffectivePermissions())!.permissions;
    expect(shown.sort()).toEqual(permissionsOf("restaurant-owner").filter((p) => PERMISSION_PLAN[p as keyof typeof PERMISSION_PLAN] !== "premium").sort());
    expect(state.denied).toEqual([]);
  });

  it("read the subscription once, however many permissions there are", async () => {
    await getEffectivePermissions();
    expect(state.reads).toBe(1);
  });
});

describe("pages", () => {
  it("send a Basic owner to Tables with the reason, and an owner whose subscription has ended to Billing, which gives it itself", async () => {
    state.plan = BASIC;
    expect(await sentTo(() => requirePagePermission("payment:history"))).toBe("/owner-dashboard/tables?notice=not_in_plan");
    expect(await sentTo(() => requirePlanForPage("order:view"))).toBe("/owner-dashboard/tables?notice=not_in_plan");
    expect(await planHome()).toBe("/owner-dashboard/tables");
    state.plan = ENDED;
    expect(await sentTo(() => requirePagePermission("table:manage"))).toBe("/owner-dashboard/billing");
    expect(await sentTo(() => requirePlanForPage("order:view"))).toBe("/owner-dashboard/billing");
    expect(await planHome()).toBe("/owner-dashboard/billing");
  });

  it("never send anyone to a page that would send them on again", async () => {
    state.plan = BASIC;
    expect(await sentTo(() => requirePagePermission("table:manage"))).toBe("stays");
    state.plan = ENDED;
    expect(await sentTo(() => requirePagePermission("billing:view"))).toBe("stays");
  });

  it("keep the old answers for everyone else", async () => {
    expect(await sentTo(() => requirePagePermission("payment:history"))).toBe("stays");
    expect(await sentTo(() => requirePlanForPage("order:view"))).toBe("stays");
    expect(await planHome()).toBeNull();
    signIn("waiter");
    expect(await sentTo(() => requirePagePermission("payment:history"))).toBe("/owner-dashboard/order?notice=no_access");
    state.context = null;
    expect(await sentTo(() => requirePagePermission("payment:history"))).toBe("/login");
    expect(await sentTo(() => requirePlanForPage("order:view"))).toBe("stays"); // the page's own checks decide
  });

  it("show the error page, and send nobody round, when the subscription cannot be read", async () => {
    state.plan = new Error("database is down");
    expect(await sentTo(() => requirePagePermission("payment:history"))).toBe(UNREADABLE);
    expect(await sentTo(() => requirePlanForPage("order:view"))).toBe("database is down");
  });

  it("ask nothing at all while the plans are not enforced", async () => {
    vi.stubEnv("SUBSCRIPTIONS_ENFORCED", "");
    state.plan = ENDED;
    expect(await sentTo(() => requirePlanForPage("order:view"))).toBe("stays");
    expect(await planHome()).toBeNull();
    expect(state.reads).toBe(0);
  });
});

describe("a refusal that came back from an action", () => {
  it("goes home by the plan, or as before", () => {
    expect(homeAfterRefusal("/owner-dashboard/order", NOT_IN_PLAN)).toBe("/owner-dashboard/tables?notice=not_in_plan");
    expect(homeAfterRefusal("/owner-dashboard/order", HAS_ENDED)).toBe("/owner-dashboard/billing");
    expect(homeAfterRefusal("/owner-dashboard/order", FORBIDDEN_MESSAGE)).toBe("/owner-dashboard/order?notice=no_access");
    expect(homeAfterRefusal("/owner-dashboard/order", "Could not load")).toBe("/owner-dashboard/order");
  });

  it("counts as one for a route's status", () => {
    for (const error of [NOT_IN_PLAN, HAS_ENDED, FORBIDDEN_MESSAGE]) expect(isRefusal(error), error).toBe(true);
    for (const error of ["Business not found", undefined]) expect(isRefusal(error), String(error)).toBe(false);
  });
});
