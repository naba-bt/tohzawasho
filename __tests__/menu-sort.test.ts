import { describe, expect, it } from "vitest";
import { sortMenuByName } from "@/lib/utils/menu-sort";

const category = (name: string, items: string[]) => ({ name, display_order: 0, items: items.map((n) => ({ name: n })) });

describe("the menu management lists", () => {
  it("put categories and their items in alphabetical order, ignoring case", () => {
    const sorted = sortMenuByName([
      category("soup", ["Tomato", "chicken", "Beef"]),
      category("Beer", ["Serja", "druk Supreme"]),
      category("Main Course", ["Salmon", "Tenderloin"]),
    ]);
    expect(sorted.map((c) => c.name)).toEqual(["Beer", "Main Course", "soup"]);
    expect(sorted.map((c) => c.items.map((i) => i.name))).toEqual([
      ["druk Supreme", "Serja"],
      ["Salmon", "Tenderloin"],
      ["Beef", "chicken", "Tomato"],
    ]);
  });

  it("read numbers as numbers and ignore accents", () => {
    const [only] = sortMenuByName([category("Beer", ["Beer 100", "Beer 20", "Élan", "Eagle"])]);
    expect(only.items.map((i) => i.name)).toEqual(["Beer 20", "Beer 100", "Eagle", "Élan"]);
  });

  it("do not change the list they were given, and keep every other field", () => {
    const original = [category("B", ["y", "x"]), category("A", [])];
    const sorted = sortMenuByName(original);
    expect(original.map((c) => c.name)).toEqual(["B", "A"]);
    expect(original[0].items.map((i) => i.name)).toEqual(["y", "x"]);
    expect(sorted[0]).toEqual({ name: "A", display_order: 0, items: [] });
  });

  it("handle an empty menu", () => {
    expect(sortMenuByName([])).toEqual([]);
  });
});
