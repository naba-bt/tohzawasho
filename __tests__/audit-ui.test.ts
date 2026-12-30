import { afterEach, describe, expect, it, vi } from "vitest";
import { activityChips, activityQueryString, parseActivityQuery, visibleGroups } from "@/lib/audit/activity-query";
import { changeLines, describeActor, describeEvent, describeRow, detailLines, formatValue, groupLabel, restaurantLabel, securityResult } from "@/lib/audit/describe";
import { AUDIT_ACTIONS, AUDIT_EVENTS, type EventDef } from "@/lib/audit/events";
import { encodeCursor } from "@/lib/audit/query-cursor";
import { isAuditUiEnabled } from "@/lib/audit/flag";
import { shows } from "@/lib/auth/permissions";
import { adminNavGroups, ownerNavGroups, OWNER_NAV_GROUPS } from "@/lib/owner/pages";
// Loaded here and not inside a test: the pages bring the whole icon library, which on a slow disk takes longer to read than a
// test may last.
import accountHistoryPage from "../app/super-admin-dashboard/account-history/page";
import platformPage from "../app/super-admin-dashboard/activity/page";
import restaurantPage from "../app/owner-dashboard/activity/page";

// The Activity screens' pure logic (docs/plans/audit-logging.md, test 7): the URL parser, the sentences, the navigation.

const NOW = new Date("2026-12-05T10:00:00Z");
const SUPER = { role: "super-admin", businessId: null, grants: [] as string[] };
const padmin = (grants: string[] = []) => ({ role: "platform-admin", businessId: null, grants });
const owner = { role: "restaurant-owner", businessId: "22222222-0000-0000-0000-00000000000a", grants: [] as string[] };
const adminA = (grants: string[] = []) => ({ role: "restaurant-admin", businessId: owner.businessId, grants });
const OTHER = "33333333-0000-0000-0000-00000000000c";

afterEach(() => {
  delete process.env.DELEGATED_PERMISSIONS_ENABLED;
  delete process.env.AUDIT_LOG_UI_ENABLED;
});

describe("parseActivityQuery", () => {
  it("defaults to the activity tab and the last 30 days", () => {
    const q = parseActivityQuery({}, SUPER, NOW);
    expect(q).toMatchObject({ tab: "activity", where: "all", by: "", group: "", outcome: "", from: "2012-11-05".replace("2012", "2026"), to: "", fromIsDefault: true });
  });

  it("reads an explicit empty range as 'no lower bound'", () => {
    const q = parseActivityQuery({ from: "", to: "" }, SUPER, NOW);
    expect([q.from, q.to, q.fromIsDefault]).toEqual(["", "", false]);
  });

  it("drops unknown, malformed and out-of-scope values", () => {
    const q = parseActivityQuery({ where: "not-a-uuid", by: "<script>", group: "nope", outcome: "weird", from: "2026-02-30", to: "tomorrow", cursor: "garbage", tab: "zzz" }, SUPER, NOW);
    expect(q).toMatchObject({ where: "all", by: "", group: "", outcome: "", to: "", cursor: "", tab: "activity" });
    expect(q.fromIsDefault).toBe(false); // the URL did mention a range, even if it was unusable
    expect(q.from).toBe("");
  });

  it("lets only a platform viewer pick a restaurant", () => {
    expect(parseActivityQuery({ where: OTHER }, SUPER, NOW).where).toBe(OTHER);
    expect(parseActivityQuery({ where: "platform" }, SUPER, NOW).where).toBe("platform");
    expect(parseActivityQuery({ where: OTHER }, owner, NOW).where).toBe("all");
    expect(parseActivityQuery({ where: "platform" }, owner, NOW).where).toBe("all");
  });

  it("falls back from a security tab the viewer may not open", () => {
    process.env.DELEGATED_PERMISSIONS_ENABLED = "true";
    expect(parseActivityQuery({ tab: "security" }, SUPER, NOW).tab).toBe("security");
    expect(parseActivityQuery({ tab: "security" }, owner, NOW).tab).toBe("security");
    expect(parseActivityQuery({ tab: "security" }, padmin(["platform:audit.view"]), NOW).tab).toBe("activity");
    expect(parseActivityQuery({ tab: "security" }, adminA(["audit:view"]), NOW).tab).toBe("activity");
  });

  it("offers only the groups the viewer may see", () => {
    process.env.DELEGATED_PERMISSIONS_ENABLED = "true";
    expect(visibleGroups(padmin(["platform:audit.view"]))).toEqual(["platform"]);
    const admin = visibleGroups(adminA(["audit:view"]));
    expect(admin).not.toContain("accounts");
    expect(admin).not.toContain("platform");
    expect(visibleGroups(owner)).toContain("accounts");
    expect(parseActivityQuery({ group: "accounts" }, adminA(["audit:view"]), NOW).group).toBe("");
    expect(parseActivityQuery({ group: "accounts" }, owner, NOW).group).toBe("accounts");
    expect(parseActivityQuery({ group: "money", tab: "security" }, SUPER, NOW).group).toBe(""); // security has no groups
  });

  it("keeps a valid cursor and drops a forged one", () => {
    const good = encodeCursor({ t: "2026-03-01T10:00:00.123456Z", f: "a:5" });
    expect(parseActivityQuery({ cursor: good }, SUPER, NOW).cursor).toBe(good);
    expect(parseActivityQuery({ cursor: Buffer.from('{"t":"x","f":"a:1"}').toString("base64url") }, SUPER, NOW).cursor).toBe("");
  });

  it("swaps a reversed range and bounds a very long one", () => {
    const swapped = parseActivityQuery({ from: "2026-03-10", to: "2026-03-01" }, SUPER, NOW);
    expect([swapped.from, swapped.to]).toEqual(["2026-03-01", "2026-03-10"]);
    const long = parseActivityQuery({ from: "2010-01-01", to: "2026-03-01" }, SUPER, NOW);
    expect(long.to).toBe("2026-03-01");
    expect(Date.parse("2026-03-01") - Date.parse(long.from)).toBeLessThanOrEqual(366 * 86_400_000);
  });

  it("reads the first of a repeated parameter", () => {
    expect(parseActivityQuery({ group: ["money", "menu"] }, SUPER, NOW).group).toBe("money");
  });
});

describe("activityQueryString and chips", () => {
  it("leaves defaults out and round-trips the rest", () => {
    const q = parseActivityQuery({ where: OTHER, by: "team", group: "menu", from: "2026-03-01", to: "2026-03-05" }, SUPER, NOW);
    const back = parseActivityQuery(Object.fromEntries(new URLSearchParams(activityQueryString(q))), SUPER, NOW);
    expect(back).toEqual(q);
    expect(activityQueryString(parseActivityQuery({}, SUPER, NOW))).toBe("");
  });

  it("gives every active filter a chip whose link drops only that filter", () => {
    const q = parseActivityQuery({ where: OTHER, by: "team", group: "menu", from: "2026-03-01", to: "2026-03-05" }, SUPER, NOW);
    const chips = activityChips(q, { where: { [OTHER]: "Tea Room" } });
    expect(chips.map((c) => c.key)).toEqual(["where", "by", "group", "range"]);
    const noGroup = chips.find((c) => c.key === "group")!;
    const parsed = parseActivityQuery(Object.fromEntries(new URLSearchParams(noGroup.without)), SUPER, NOW);
    expect(parsed).toMatchObject({ where: OTHER, by: "team", group: "", from: "2026-03-01" });
    expect(chips.find((c) => c.key === "where")!.label).toContain("Tea Room");
  });

  it("does not name a restaurant it was not told about, and shows no chip for the default range", () => {
    const q = parseActivityQuery({ where: OTHER }, SUPER, NOW);
    expect(activityChips(q, {})).toEqual([]);
  });
});

// A fixture row for every registry action, built from the registry's own allowlists.
function fixtureFor(action: string) {
  const def = AUDIT_EVENTS[action as keyof typeof AUDIT_EVENTS] as EventDef;
  const changes: Record<string, unknown> = {};
  for (const key of def.changes ?? []) changes[key] = key === "changed" ? true : { from: 1, to: 2 };
  const detail: Record<string, unknown> = {};
  for (const key of def.detail ?? []) detail[key] = "x";
  return { action, targetLabel: "Momo", changes, detail, actorLabel: "Kinley", actorRole: "restaurant-owner", businessId: "22222222-0000-0000-0000-00000000000a", restaurant: "Momo House" };
}

describe("describeEvent", () => {
  it("renders every registered action without throwing, with no id, key name or JSON in the sentence", () => {
    for (const action of AUDIT_ACTIONS) {
      const row = fixtureFor(action);
      const text = describeEvent(row);
      expect(text.length, action).toBeGreaterThan(3);
      expect(text, action).not.toMatch(/[{}]|undefined|null|\[object|22222222|"/);
      expect(text, action).not.toContain(action);
      for (const line of [...changeLines(row), ...detailLines(row)]) expect(JSON.stringify(line), action).not.toMatch(/\[object|undefined/);
    }
  });

  it("reads like a sentence, with money, percentages and switches in words", () => {
    expect(describeEvent({ action: "menu.item.update", targetLabel: "Momo", changes: { price: { from: 120, to: 140 } }, detail: {} })).toBe("changed Momo");
    expect(changeLines({ action: "menu.item.update", changes: { price: { from: 120, to: 140 }, hidden: { from: false, to: true } }, detail: {} })).toEqual([
      { field: "Price", from: "Nu. 120", to: "Nu. 140" },
      { field: "Hidden", from: "off", to: "on" },
    ]);
    expect(describeEvent({ action: "settings.waiter-call.update", changes: { enabled: { from: false, to: true } }, detail: {} })).toBe("changed waiter calls from off to on");
    expect(describeEvent({ action: "payment.refund", targetLabel: "Table 4", changes: { amount: { to: 250 } }, detail: {} })).toBe("refunded Nu. 250 on Table 4");
    expect(formatValue("gst_rate", 5)).toBe("5%");
    expect(formatValue("permission", "restaurant:list")).toBe("restaurant:list");
    expect(formatValue("until", "2026-12-05T07:14:05.367Z")).toBe("5 Dec, 13:14");
    expect(formatValue("role", "restaurant-admin")).toBe("Restaurant admin");
    expect(formatValue("fields", ["phone_number", "hours"])).toBe("phone number, hours");
    expect(formatValue("fields", [])).toBe("none");
    expect(formatValue("x", Array.from({ length: 9 }, (_, i) => `f${i}`))).toBe("9 items");
  });

  it("names a permission by its title and a role by its name", () => {
    expect(describeEvent({ action: "permission.grant", targetLabel: "table:manage", changes: {}, detail: { role: "waiter", permission: "table:manage" } })).toBe(
      "turned on Manage tables and QR codes for waiter",
    );
  });

  it("never prints an id when the name is missing, an unknown action, or a missing value", () => {
    expect(describeEvent({ action: "menu.item.delete", targetLabel: null, changes: {}, detail: {} })).toBe("removed this menu item from the menu");
    expect(describeEvent({ action: "totally.unknown", changes: {}, detail: {} })).toBe("made a change");
    expect(describeEvent({ action: "restaurant.features.update", targetLabel: "Momo", changes: { customer_ordering: { to: true } }, detail: {} })).toContain("from not set to on");
  });

  it("says when an event was refused or failed", () => {
    expect(describeEvent({ action: "menu.item.delete", targetLabel: "Momo", outcome: "denied", changes: {}, detail: {} })).toMatch(/^was refused/);
  });

  it("names the actor, falling back to the role and then to 'Someone'", () => {
    expect(describeActor({ actorLabel: " Kinley ", actorRole: "waiter" })).toBe("Kinley");
    expect(describeActor({ actorLabel: null, actorRole: "restaurant-owner" })).toBe("Owner");
    expect(describeActor({ actorLabel: null, actorRole: null })).toBe("Someone");
  });

  it("gives every registered action a readable timeline title, never a code, id or placeholder", () => {
    for (const action of AUDIT_ACTIONS) {
      const head = describeRow(fixtureFor(action));
      expect(head.title.length, action).toBeGreaterThan(3);
      expect(`${head.title} ${head.amount?.text ?? ""} ${head.note}`, action).not.toMatch(/[{}]|undefined|null|NaN|\[object|22222222/);
      expect(head.title, action).not.toContain(action);
    }
  });

  it("puts the figure that matters beside a short title for payments, discounts, day close and order edits", () => {
    expect(describeRow({ action: "payment.record", targetLabel: "Table T1", changes: { amount: { to: 274.5 }, method: { to: "mixed" } }, detail: {} })).toEqual({
      title: "Payment recorded · Table T1",
      amount: { text: "+ Nu. 274.50", tone: "in" },
      note: "Mixed methods",
    });
    expect(describeRow({ action: "payment.record", targetLabel: "a takeaway", changes: { amount: { to: 245 }, method: { to: "Cash" } }, detail: {} })).toMatchObject({
      title: "Payment recorded · Takeaway",
      note: "Cash",
    });
    expect(describeRow({ action: "payment.discount.apply", targetLabel: "Table T1", changes: { amount: { to: 50 } }, detail: { reason: "Regular guest" } })).toMatchObject({
      title: "Discount given · Table T1",
      amount: { text: "− Nu. 50.00", tone: "warn" },
    });
    expect(describeRow({ action: "day.close", targetLabel: "the day of 2026-12-07", changes: {}, detail: { revenue: 417.5 } })).toMatchObject({
      title: "Day closed · 7 Dec 2026",
      amount: { text: "Nu. 417.50", tone: "plain" },
    });
    expect(describeRow({ action: "order.update", targetLabel: "Table T1", changes: { total: { from: 92, to: 322 }, lines_added: ["Ema Datshi"] }, detail: {} })).toMatchObject({
      title: "Order edited · Table T1",
      amount: { text: "Nu. 92.00 → 322.00", tone: "muted" },
      note: "Added Ema Datshi",
    });
  });

  it("says first that an attempt was refused or failed, so it never reads like something that happened", () => {
    expect(describeRow({ action: "menu.item.delete", targetLabel: "Momo", outcome: "denied", changes: {}, detail: {} }).title).toBe("Refused: Removed Momo from the menu");
    expect(describeRow({ action: "auth.login.failure", outcome: "failed", changes: {}, detail: { reason: "wrong password" } }).title).toBe("Failed: Could not sign in (wrong password)");
    expect(describeRow({ action: "totally.unknown", changes: {}, detail: {} }).title).toBe("Made a change");
  });

  it("shows money with two decimals and day-close figures as money on screen, and leaves the export plain", () => {
    expect(changeLines({ action: "payment.discount.apply", changes: { amount: { from: null, to: 50 } }, detail: {} }, true)).toEqual([{ field: "Amount", from: "not set", to: "Nu. 50.00" }]);
    expect(changeLines({ action: "payment.discount.apply", changes: { amount: { from: null, to: 50 } }, detail: {} })).toEqual([{ field: "Amount", from: "not set", to: "Nu. 50" }]);
    expect(detailLines({ action: "day.close", changes: {}, detail: { revenue: 417.5, cash: 417.5, bank: 0 } }, true)).toEqual([
      { field: "Revenue", value: "Nu. 417.50" },
      { field: "Cash", value: "Nu. 417.50" },
      { field: "Bank", value: "Nu. 0.00" },
    ]);
    expect(detailLines({ action: "day.close", changes: {}, detail: { revenue: 417.5 } })).toEqual([{ field: "Revenue", value: "417.5" }]);
  });

  it("shows only registry keys in the expanded lists", () => {
    const row = { action: "menu.item.update", changes: { price: { from: 1, to: 2 }, secret_note: "x" }, detail: { order_id: "o1", sneaky: "y" } };
    expect(changeLines(row).map((l) => l.field)).toEqual(["Price"]);
    expect(detailLines(row)).toEqual([]);
  });

  it("labels restaurants, with the deleted ones kept readable", () => {
    expect(restaurantLabel({ businessId: null, restaurant: null })).toBe("Platform");
    expect(restaurantLabel({ businessId: "abcdef12-0000-0000-0000-000000000000", restaurant: null })).toBe("Deleted restaurant (abcdef12)");
    expect(restaurantLabel({ businessId: "x", restaurant: "Momo House" })).toBe("Momo House");
    expect(groupLabel("payment.refund")).toBe("Money");
    expect(securityResult("auth.login.failure")).toBe("Failed");
    expect(securityResult("access.denied")).toBe("Refused");
  });
});

describe("navigation", () => {
  it("shows Activity to an owner only while the pages are on", () => {
    expect(OWNER_NAV_GROUPS.flatMap((g) => g.items)).toContain("activity");
    expect(ownerNavGroups(true).flatMap((g) => g.items)).toContain("activity");
    expect(ownerNavGroups(false).flatMap((g) => g.items)).not.toContain("activity");
    const restaurant = ownerNavGroups(true).find((g) => g.label === "Restaurant")!;
    expect(restaurant.items).toEqual(["settings", "activity", "billing", "profile"]);
  });

  it("shows a restaurant admin Activity only with audit:view, and only while the pages are on", () => {
    expect(adminNavGroups(["audit:view"], true).flatMap((g) => g.items)).toContain("activity");
    expect(adminNavGroups([], true).flatMap((g) => g.items)).not.toContain("activity");
    expect(adminNavGroups(undefined, true).flatMap((g) => g.items)).not.toContain("activity");
    expect(adminNavGroups(["audit:view"], false).flatMap((g) => g.items)).not.toContain("activity");
  });

  it("shows a restaurant admin the Dashboard only when analytics:view was granted, first in Business, independent of Activity", () => {
    const items = (permissions: string[] | undefined, activity = true) => adminNavGroups(permissions, activity).flatMap((g) => g.items);
    expect(items(undefined)).not.toContain("dashboard");
    expect(items([])).not.toContain("dashboard");
    expect(items(["audit:view"])).not.toContain("dashboard");
    expect(items(["analytics:view"])).toContain("dashboard");
    expect(items(["analytics:view"])).not.toContain("activity");
    expect(items(["analytics:view", "audit:view"])).toEqual(expect.arrayContaining(["dashboard", "activity"]));
    expect(adminNavGroups(["analytics:view"], false).find((g) => g.label === "Business")?.items[0]).toBe("dashboard");
    expect(items(["analytics:view"], false)).toContain("dashboard"); // the Dashboard does not depend on the Activity switch
  });

  it("decides a link from what was granted, not from the role's defaults alone", () => {
    expect(shows("platform-admin", undefined, "platform:audit.view")).toBe(false); // defaults only
    expect(shows("platform-admin", ["platform:audit.view"], "platform:audit.view")).toBe(true); // granted
    expect(shows("super-admin", undefined, "platform:audit.view")).toBe(true);
    expect(shows("platform-admin", [], "platform:audit.view")).toBe(false);
  });
});

describe("the flag", () => {
  it("is off unless it is exactly 'true'", () => {
    expect(isAuditUiEnabled()).toBe(false);
    for (const v of ["1", "TRUE", "yes", ""]) {
      process.env.AUDIT_LOG_UI_ENABLED = v;
      expect(isAuditUiEnabled(), v).toBe(false);
    }
    process.env.AUDIT_LOG_UI_ENABLED = "true";
    expect(isAuditUiEnabled()).toBe(true);
  });
});

// Page-level: both flag states. The pages call notFound() when off, and the old account history redirects when on.
const nav = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    nav.calls.push("notFound");
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    nav.calls.push(`redirect:${to}`);
    throw new Error("NEXT_REDIRECT");
  },
}));
const actions = vi.hoisted(() => ({ platform: vi.fn(), restaurant: vi.fn() }));
vi.mock("@/lib/actions/audit/actions", () => ({
  getPlatformActivity: actions.platform,
  getRestaurantActivity: actions.restaurant,
  getPlatformAccountHistory: vi.fn(async () => ({ success: false, error: "x" })),
}));
vi.mock("@/lib/auth/page-guard", () => ({ requirePagePermission: vi.fn(async () => undefined) }));

describe("the pages in both flag states", () => {
  const params = { searchParams: Promise.resolve({}) };

  it("are not found while the flag is off, without asking for any data", async () => {
    nav.calls.length = 0;
    await expect(platformPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(restaurantPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(actions.platform).not.toHaveBeenCalled();
    expect(actions.restaurant).not.toHaveBeenCalled();
  });

  it("leaves the old account history alone while off, and redirects it to Activity when on", async () => {
    nav.calls.length = 0;
    await expect(accountHistoryPage(params)).rejects.toThrow("NEXT_REDIRECT");
    expect(nav.calls).not.toContain("redirect:/super-admin-dashboard/activity"); // off: it ran its own flow (and refused the mocked failure)
    nav.calls.length = 0;
    process.env.AUDIT_LOG_UI_ENABLED = "true";
    await expect(accountHistoryPage(params)).rejects.toThrow("NEXT_REDIRECT");
    expect(nav.calls).toEqual(["redirect:/super-admin-dashboard/activity"]);
  });

  it("shows a plain error, with no cause, when loading fails", async () => {
    process.env.AUDIT_LOG_UI_ENABLED = "true";
    actions.platform.mockResolvedValue({ success: false, error: "Could not load activity" });
    const element = (await platformPage(params)) as { props: { children: unknown[] } };
    expect(JSON.stringify(element)).toContain("Could not load activity");
    expect(JSON.stringify(element)).not.toContain("ECONNREFUSED");
  });
});
