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

  it("says there is nothing to choose with no roles", () => {
    expect(render([])).toContain("nothing to choose");
  });
});
