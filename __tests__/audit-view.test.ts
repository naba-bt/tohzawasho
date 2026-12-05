import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityView } from "@/components/audit/ActivityView";
import type { ActivityPage } from "@/lib/actions/audit/actions";
import { parseActivityQuery } from "@/lib/audit/activity-query";
import type { ActivityRow } from "@/lib/audit/query";

// The Activity list as markup (docs/plans/audit-logging.md, section 9): what a viewer is shown, and not shown.

const SUPER = { role: "super-admin", businessId: null, grants: [] as string[] };
const row = (over: Partial<ActivityRow> = {}): ActivityRow => ({
  feedId: "a:1", at: "2026-03-01T10:00:00.000Z", category: "audit", action: "menu.item.update", outcome: "success", actorId: null,
  actorRole: "restaurant-owner", actorLabel: "Kinley", businessId: "22222222-0000-0000-0000-00000000000a", restaurant: "Momo House",
  targetType: "menu_item", targetId: "5", targetLabel: "Momo", changes: { price: { from: 120, to: 140 } }, detail: {}, requestId: "req-12345678",
  ip: null, userAgent: null, ...over,
});
const page = (over: Partial<ActivityPage> = {}, params: Record<string, string> = {}): ActivityPage => ({
  query: parseActivityQuery(params, SUPER, new Date("2026-12-05T10:00:00Z")),
  rows: [row()], nextCursor: null, windowDays: null, can: { security: true, export: true }, groups: ["money", "menu"], options: [{ id: "22222222-0000-0000-0000-00000000000a", name: "Momo House" }], ...over,
});
const html = (activity: ActivityPage, mode: "platform" | "restaurant" = "platform") =>
  renderToStaticMarkup(createElement(ActivityView, { activity, mode, basePath: "/x/activity" }));

describe("ActivityView", () => {
  it("tells a platform viewer who gave no start date that only the last 90 days are shown", () => {
    const out = html(page({ windowDays: 90 }, {}));
    expect(out).toContain("Showing the last 90 days");
    expect(html(page({}, {}))).not.toContain("Showing the last");
  });

  it("shows a row as a sentence with its restaurant, group and time, and expands to before and after", () => {
    const out = html(page());
    expect(out).toContain("Kinley");
    expect(out).toContain("changed Momo");
    expect(out).toContain("Momo House");
    expect(out).toContain("<details");
    expect(out).toContain("Nu. 120 → Nu. 140");
    expect(out).not.toContain("menu.item.update");
    expect(out).not.toContain("{");
  });

  it("labels every filter control", () => {
    const out = html(page());
    for (const label of ["Where", "Done by", "What", "From", "To"]) expect(out).toContain(`>${label}</span>`);
  });

  it("offers the security tab, the export and the platform-only filters only when allowed", () => {
    expect(html(page())).toContain("Sign-ins and refusals");
    expect(html(page())).toContain("Export CSV");
    const limited = html(page({ can: { security: false, export: false } }));
    expect(limited).not.toContain("Sign-ins and refusals");
    expect(limited).not.toContain("Export CSV");
    const restaurant = html(page({ can: { security: false, export: false } }), "restaurant");
    expect(restaurant).not.toContain(">Where</span>");
    expect(restaurant).not.toContain("Export CSV");
  });

  it("makes the export a POST form that says it is recorded and requires a range", () => {
    const out = html(page());
    expect(out).toContain('method="post"');
    expect(out).toContain('action="/api/admin/activity/export"');
    expect(out).toContain("is itself recorded");
    expect(out).toMatch(/name="from"[^>]*required|required[^>]*name="from"/);
  });

  it("says nothing has been recorded when nothing is filtered, and nothing matches when something is", () => {
    expect(html(page({ rows: [] }))).toContain("Nothing has been recorded yet");
    expect(html(page({ rows: [] }, { group: "menu" }))).toContain("Nothing matches these filters");
  });

  it("shows removable chips and a Clear filters link when filtered", () => {
    const out = html(page({}, { group: "menu", from: "2026-03-01", to: "2026-03-05" }));
    expect(out).toContain("Active filters");
    expect(out).toContain("Clear filters");
    expect(out).toContain("What: Menu");
  });

  it("pages with an Older link carrying the cursor, and a way back", () => {
    const out = html(page({ nextCursor: "abc" }, {}));
    expect(out).toContain("Older");
    expect(out).toContain("cursor=abc");
    expect(html(page({}, {}))).not.toContain("Back to newest");
  });

  it("shows IP and device only in the platform security table, with text on every result badge", () => {
    const sec = row({ category: "security", action: "auth.login.failure", actorLabel: null, ip: "203.0.113.9", userAgent: "Chrome", detail: { reason: "wrong password" }, outcome: "failed" });
    const out = html(page({ rows: [sec] }, { tab: "security" }));
    expect(out).toContain("203.0.113.9");
    expect(out).toContain("Unknown account");
    expect(out).toContain("Failed");
    const owner = html(page({ rows: [{ ...sec, ip: null, userAgent: null }], can: { security: true, export: false } }, { tab: "security" }), "restaurant");
    expect(owner).not.toContain("203.0.113.9");
    expect(owner).not.toContain("<table");
  });

  it("escapes what staff typed", () => {
    const out = html(page({ rows: [row({ targetLabel: "<img src=x onerror=alert(1)>", actorLabel: "<b>x</b>" })] }));
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<b>x</b>");
  });
});
