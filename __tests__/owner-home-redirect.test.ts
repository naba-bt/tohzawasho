// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// /owner-dashboard sends a closed restaurant's people to the Dashboard, but a restaurant admin who may not see it goes straight to Orders.
const state = vi.hoisted(() => ({ access: null as unknown, open: false }));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/auth/roles", () => ({ requirePermission: async () => state.access }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.open ? { id: "u" } : null } }) },
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: { id: "b" } });
      q.then = (ok: (v: unknown) => unknown) =>
        ok({ data: [{ day_of_week: "x", opening_time: "00:00", closing_time: "23:59", is_closed: false }] });
      return q;
    },
  }),
}));

async function landing(query: Record<string, string> = {}): Promise<string> {
  const { default: OwnerHome } = await import("@/app/owner-dashboard/page");
  try {
    await OwnerHome({ searchParams: Promise.resolve(query) });
  } catch (e) {
    return (e as Error).message.replace("REDIRECT:", "");
  }
  return "";
}

beforeEach(() => {
  state.open = false;
});

describe("/owner-dashboard", () => {
  it("sends someone who may see the Dashboard to it when the restaurant is closed", async () => {
    state.access = { ok: true };
    expect(await landing()).toBe("/owner-dashboard/dashboard");
  });

  it("sends a restaurant admin without the Dashboard straight to Orders", async () => {
    state.access = { ok: false, error: "Not allowed" };
    expect(await landing()).toBe("/owner-dashboard/order");
  });

  it("leaves a signed-out visitor to the Dashboard's own guard", async () => {
    state.access = { ok: false, error: "User not authenticated" };
    expect(await landing()).toBe("/owner-dashboard/dashboard");
  });

  // A person the proxy sent here from a page they may not use keeps the notice on the way to the page that opens.
  it("keeps the no-access notice on the way to the Dashboard, and to Orders for a refused admin", async () => {
    state.access = { ok: true };
    expect(await landing({ notice: "no_access" })).toBe("/owner-dashboard/dashboard?notice=no_access");
    state.access = { ok: false, error: "Not allowed" };
    expect(await landing({ notice: "no_access" })).toBe("/owner-dashboard/order?notice=no_access");
  });

  it("carries nothing else from the address", async () => {
    state.access = { ok: true };
    expect(await landing({ notice: "something_else", x: "1" })).toBe("/owner-dashboard/dashboard");
  });
});
