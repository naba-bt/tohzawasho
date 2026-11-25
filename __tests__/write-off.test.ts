import { describe, expect, it } from "vitest";
import { cleanWriteOffNote, foodAlreadyMade, foodSummary, money } from "@/lib/utils/write-off";

describe("the reason for writing off a bill", () => {
  it("is tidied: trimmed, with runs of spaces and line breaks made one space", () => {
    expect(cleanWriteOffNote("  Guests left   without\npaying ")).toBe("Guests left without paying");
  });

  it("is required: nothing, blanks, or too few characters is refused", () => {
    for (const bad of [undefined, null, 5, {}, "", "   ", "\n\n", "ab", " a "]) expect(cleanWriteOffNote(bad)).toBeNull();
    expect(cleanWriteOffNote("abc")).toBe("abc");
  });

  it("is at most 200 characters", () => {
    expect(cleanWriteOffNote("x".repeat(200))).toHaveLength(200);
    expect(cleanWriteOffNote("x".repeat(201))).toBeNull();
  });
});

describe("how the bill at stake is described", () => {
  it("lists only what is on the table, in the order the food moves", () => {
    expect(foodSummary({ waiting: 3, preparing: 1, ready: 1, served: 2 })).toBe("2 served, 1 ready, 1 being prepared, 3 not started");
    expect(foodSummary({ waiting: 2, preparing: 0, ready: 0, served: 0 })).toBe("2 not started");
    expect(foodSummary({ waiting: 0, preparing: 0, ready: 0, served: 0 })).toBe("");
  });

  it("knows when food has already been made", () => {
    expect(foodAlreadyMade({ waiting: 4, preparing: 0, ready: 0, served: 0 })).toBe(false);
    expect(foodAlreadyMade({ waiting: 0, preparing: 1, ready: 0, served: 0 })).toBe(true);
    expect(foodAlreadyMade({ waiting: 0, preparing: 0, ready: 0, served: 1 })).toBe(true);
  });

  it("writes the amount like the rest of the screens", () => {
    expect(money(230)).toBe("Nu. 230.00");
  });
});
