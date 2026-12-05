// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RoleGrantsView } from "@/components/permissions/RoleGrantsView";
import type { RoleGrantRow } from "@/lib/actions/permissions/actions";

const admin: RoleGrantRow = {
  role: "restaurant-admin",
  permissions: [
    { permission: "analytics:view", granted: true },
    { permission: "audit:view", granted: false },
  ],
  pages: ["Dashboard", "Orders", "Settings"],
};
const waiter: RoleGrantRow = {
  role: "waiter",
  permissions: [{ permission: "menu:edit", granted: false }],
  pages: ["Orders"],
};
const noop = () => {};
const render = (roles: RoleGrantRow[], activeRole = "") =>
  renderToStaticMarkup(
    createElement(RoleGrantsView, { roles, history: [], activeRole, pending: false, onSelect: noop, onFlip: noop }),
  );

describe("the Roles and permissions view", () => {
  it("offers the Dashboard as a switch for restaurant admins, marked sensitive, with the page in their menu", () => {
    const html = render([admin, waiter]);
    expect(html).toContain("See the Dashboard");
    expect(html).toContain("Sensitive");
    expect(html).toContain("Pages in their menu");
    expect(html).toMatch(/>Dashboard</);
    expect(html).toContain("1 of 2 extra permissions are allowed");
  });

  it("shows one role at a time, with a tab for each", () => {
    const html = render([admin, waiter], "waiter");
    expect(html).toContain('role="tablist"');
    expect(html).toContain("Edit the menu");
    expect(html).not.toContain("See the Dashboard");
  });

  it("has no tabs for a single role, and says so when nothing is allowed", () => {
    const html = render([{ ...waiter }]);
    expect(html).not.toContain('role="tablist"');
    expect(html).toContain("Nothing extra is allowed yet.");
  });

  it("wires each tab to its panel, keeps only the selected tab in the tab order, and puts the count in the tab's own text", () => {
    const html = render([admin, waiter]);
    expect(html).toContain('id="role-tab-restaurant-admin"');
    expect(html).toContain('aria-controls="role-panel-restaurant-admin"');
    expect(html).toContain('id="role-panel-restaurant-admin"');
    expect(html).toContain('aria-labelledby="role-tab-restaurant-admin"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("extra allowed</span>");
    expect(html).not.toContain('aria-label="1 extra allowed"');
  });

  it("lists only the selected role's recent changes", () => {
    const history = [
      { id: "1", at: "2026-12-01T10:00:00Z", actor_role: "restaurant-owner", role: "restaurant-admin", permission: "analytics:view", granted: true },
      { id: "2", at: "2026-12-01T11:00:00Z", actor_role: "restaurant-owner", role: "waiter", permission: "menu:edit", granted: true },
    ];
    const html = renderToStaticMarkup(
      createElement(RoleGrantsView, { roles: [admin, waiter], history, activeRole: "restaurant-admin", pending: false, onSelect: noop, onFlip: noop }),
    );
    expect(html).toContain("Recent changes to restaurant admins");
    expect(html.match(/Allowed<\/span>/g)?.length).toBe(1);
  });

  it("says there is nothing to choose with no roles", () => {
    expect(render([])).toContain("nothing to choose");
  });
});
