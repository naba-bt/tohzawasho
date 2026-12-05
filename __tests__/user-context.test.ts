import { beforeEach, describe, expect, it, vi } from "vitest";

// getCurrentUserContext resolves the user, role and business for server actions. These
// tests pin the lookup rules the order and payment actions rely on.

const state = vi.hoisted(() => ({
  user: null as { id: string; email?: string } | null,
  businesses: [] as { id: string; user_id: string }[],
  profiles: [] as { id: string; role: string; employer_business_id: string | null; username?: string }[],
  profileError: false,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }) },
    from(table: string) {
      let column = "";
      let value: unknown;
      const query = {
        select: () => query,
        eq: (c: string, v: unknown) => {
          column = c;
          value = v;
          return query;
        },
        maybeSingle: async () => {
          if (table === "user_profiles" && state.profileError) {
            return { data: null, error: { message: "denied" } };
          }
          const rows: Record<string, unknown>[] =
            table === "business_information" ? state.businesses : state.profiles;
          return { data: rows.find((r) => r[column] === value) ?? null, error: null };
        },
      };
      return query;
    },
  }),
}));

import { getCurrentUserContext } from "@/lib/auth/business";

beforeEach(() => {
  state.user = { id: "u1" };
  state.businesses = [{ id: "biz-1", user_id: "u1" }];
  state.profiles = [{ id: "u1", role: "restaurant-owner", employer_business_id: null }];
  state.profileError = false;
});

describe("getCurrentUserContext", () => {
  it("returns null when nobody is signed in", async () => {
    state.user = null;
    expect(await getCurrentUserContext()).toBeNull();
  });

  it("gives an owner their own business and role", async () => {
    expect(await getCurrentUserContext()).toEqual({
      userId: "u1",
      role: "restaurant-owner",
      businessId: "biz-1",
      label: null,
    });
  });

  it("gives staff their employer's business", async () => {
    state.user = { id: "w1" };
    state.profiles = [{ id: "w1", role: "waiter", employer_business_id: "biz-9" }];
    expect(await getCurrentUserContext()).toEqual({
      userId: "w1",
      role: "waiter",
      businessId: "biz-9",
      label: null,
    });
  });

  it("labels the person by username, else by sign-in email, for the records that name them", async () => {
    state.user = { id: "w1", email: "w1@tzs.internal" };
    state.profiles = [{ id: "w1", role: "waiter", employer_business_id: "biz-9", username: "dorji" }];
    expect((await getCurrentUserContext())?.label).toBe("dorji");
    state.profiles = [{ id: "w1", role: "waiter", employer_business_id: "biz-9" }];
    expect((await getCurrentUserContext())?.label).toBe("w1@tzs.internal");
  });

  it("prefers the owned business over an employer", async () => {
    state.profiles = [{ id: "u1", role: "restaurant-owner", employer_business_id: "biz-9" }];
    expect((await getCurrentUserContext())?.businessId).toBe("biz-1");
  });

  it("leaves the role null when the profile cannot be read", async () => {
    state.profileError = true;
    expect(await getCurrentUserContext()).toEqual({
      userId: "u1",
      role: null,
      businessId: "biz-1",
      label: null,
    });
  });

  it("has no business for a user with neither", async () => {
    state.user = { id: "x" };
    state.businesses = [];
    state.profiles = [];
    expect(await getCurrentUserContext()).toEqual({
      userId: "x",
      role: null,
      businessId: null,
      label: null,
    });
  });
});
