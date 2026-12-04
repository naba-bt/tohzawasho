import { beforeEach, describe, expect, it, vi } from "vitest";

// A guest menu page is cached for 15 minutes (ISR). Only a restaurant or table that does not exist may become a 404,
// which Next keeps with the page. Any other failure (the database timed out) must be thrown, so Next keeps serving the
// last good page and tries again on the next request (review of #170). This matters most for the restaurant's own
// menu, where every phone goes when its visit at a table ends.

const state = vi.hoisted(() => ({
  restaurant: { success: true, data: {} } as { success: boolean; data?: unknown; error?: string },
  table: { success: true, data: {} } as { success: boolean; data?: unknown; error?: string },
}));

vi.mock("@/lib/actions/table/actions", () => ({
  getPublicRestaurantMenu: vi.fn(async () => state.restaurant),
  getPublicMenuDataByToken: vi.fn(async () => state.table),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
// The pages' client component is not rendered here.
vi.mock("@/app/t/[token]/client", () => ({ default: () => null }));

import RestaurantMenuPage from "@/app/menu/[businessId]/page";
import TableMenuPage from "@/app/t/[token]/page";

const restaurantPage = () => RestaurantMenuPage({ params: Promise.resolve({ businessId: "22222222-0000-0000-0000-000000000001" }) });
const tablePage = () => TableMenuPage({ params: Promise.resolve({ token: "abc123def456" }) });

beforeEach(() => {
  state.restaurant = { success: true, data: {} };
  state.table = { success: true, data: {} };
});

describe("the restaurant's menu page", () => {
  it("is a 404 for a restaurant that does not exist", async () => {
    state.restaurant = { success: false, error: "Restaurant not found" };
    await expect(restaurantPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("throws any other failure, so no 404 is cached for a restaurant that exists", async () => {
    state.restaurant = { success: false, error: "connection timeout" };
    await expect(restaurantPage()).rejects.toThrow("connection timeout");
  });

  it("renders the menu when it loads", async () => {
    await expect(restaurantPage()).resolves.toBeTruthy();
  });
});

describe("a table's menu page", () => {
  it("is a 404 for a table or restaurant that does not exist", async () => {
    state.table = { success: false, error: "Table not found or inactive" };
    await expect(tablePage()).rejects.toThrow("NEXT_NOT_FOUND");
    state.table = { success: false, error: "Restaurant not found" };
    await expect(tablePage()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("throws any other failure", async () => {
    state.table = { success: false, error: "connection timeout" };
    await expect(tablePage()).rejects.toThrow("connection timeout");
  });
});
