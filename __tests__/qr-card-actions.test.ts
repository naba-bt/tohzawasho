import { beforeEach, describe, expect, it, vi } from "vitest";

// Only the owner may read the QR card editor's data or change how the printed card looks. A waiter, a
// kitchen or bar user, or a role that cannot be read is refused before the database is touched.

const state = vi.hoisted(() => ({
  role: null as string | null,
  reads: 0,
  updates: [] as Array<{ values: Record<string, unknown>; id: string }>,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/business", () => ({
  getCurrentUserContext: vi.fn(async () => ({ userId: "u1", role: state.role, businessId: "biz-1" })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    from(table: string) {
      return {
        select() {
          state.reads += 1;
          const row =
            table === "business_information"
              ? { user_id: "owner-1", logo_url: null, qr_card_style: { accent: "#2F7D5B" } }
              : { business_name: "The Old Factory" };
          return { eq: () => ({ single: async () => ({ data: row, error: null }) }) };
        },
        update(values: Record<string, unknown>) {
          return {
            eq: async (_column: string, id: string) => {
              state.updates.push({ values, id });
              return { error: null };
            },
          };
        },
      };
    },
  })),
}));

import { getQrCardEditorData, saveQrCardStyle } from "@/lib/actions/qr-card/actions";
import { DEFAULT_QR_CARD_STYLE } from "@/lib/qr-card/style";

beforeEach(() => {
  state.role = null;
  state.reads = 0;
  state.updates = [];
});

describe("QR card actions: who may use them", () => {
  for (const role of ["waiter", "kitchen", "bar", "super-admin", "someone-new", null]) {
    it(`refuses a ${role ?? "user with no readable role"}`, async () => {
      state.role = role;

      const read = await getQrCardEditorData();
      expect(read.success).toBe(false);
      expect(read.data).toBeUndefined();

      const saved = await saveQrCardStyle({ ...DEFAULT_QR_CARD_STYLE, accent: "#2F7D5B" });
      expect(saved.success).toBe(false);

      expect(state.reads).toBe(0);
      expect(state.updates).toEqual([]);
    });
  }

  it("lets the owner read the saved look", async () => {
    state.role = "restaurant-owner";
    const read = await getQrCardEditorData();
    expect(read.success).toBe(true);
    expect(read.data?.style.accent).toBe("#2F7D5B");
    expect(read.data?.restaurantName).toBe("The Old Factory");
  });

  it("lets the owner save a look, only for their own business", async () => {
    state.role = "restaurant-owner";
    const saved = await saveQrCardStyle({ ...DEFAULT_QR_CARD_STYLE, accent: "#2F7D5B", border: "double" });
    expect(saved.success).toBe(true);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].id).toBe("biz-1");
    expect(state.updates[0].values.qr_card_style).toMatchObject({ accent: "#2F7D5B", border: "double" });
  });

  it("stores nothing for the standard card, so it follows the default", async () => {
    state.role = "restaurant-owner";
    const saved = await saveQrCardStyle(DEFAULT_QR_CARD_STYLE);
    expect(saved.success).toBe(true);
    expect(state.updates[0].values.qr_card_style).toBeNull();
  });

  it("checks what the owner sends, so a bad value cannot be stored", async () => {
    state.role = "restaurant-owner";
    await saveQrCardStyle({ background: "javascript:alert(1)", accent: "#2F7D5B", border: "nope" });
    const stored = state.updates[0].values.qr_card_style as Record<string, unknown>;
    expect(stored.background).toBe(DEFAULT_QR_CARD_STYLE.background);
    expect(stored.border).toBe(DEFAULT_QR_CARD_STYLE.border);
  });
});
