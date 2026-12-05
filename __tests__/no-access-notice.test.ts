import { describe, expect, it, vi } from "vitest";

// The "you don't have access" notice goes only with a real refusal. A page that failed to load, or whose permission
// check threw, sends the person home quietly: saying "no access" for a database error would be wrong.

vi.mock("@/lib/auth/roles", () => ({
  FORBIDDEN_MESSAGE: "You do not have permission to do this",
  requirePermission: vi.fn(),
}));

import { homeAfterRefusal } from "@/lib/auth/refusal";

describe("homeAfterRefusal", () => {
  it("adds the notice for a refusal", () => {
    expect(homeAfterRefusal("/super-admin-dashboard/dashboard", "You do not have permission to do this")).toBe(
      "/super-admin-dashboard/dashboard?notice=no_access",
    );
  });

  it("adds nothing for a failed load, a thrown check or a signed-out person", () => {
    expect(homeAfterRefusal("/super-admin-dashboard/dashboard", "Failed to load the sign-in methods")).toBe("/super-admin-dashboard/dashboard");
    expect(homeAfterRefusal("/super-admin-dashboard/dashboard", undefined)).toBe("/super-admin-dashboard/dashboard");
    expect(homeAfterRefusal("/super-admin-dashboard/dashboard", "User not authenticated")).toBe("/super-admin-dashboard/dashboard");
  });
});
