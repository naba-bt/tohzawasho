import { describe, expect, it } from "vitest";
import { lineDelta } from "@/lib/orders/line-delta";

const line = (item_name: string, quantity: number, size_name: string | null = "Regular") => ({ item_name, size_name, quantity });

describe("lineDelta: what an edit of an order's dishes changed", () => {
  it("names the dishes that went up and the ones that went down, with how many", () => {
    expect(lineDelta([line("Momo", 2), line("Tea", 1)], [line("Momo", 1), line("Thukpa", 3)])).toEqual({
      added: ["3 × Thukpa (Regular)"],
      removed: ["1 × Momo (Regular)", "1 × Tea (Regular)"],
    });
  });

  it("is empty when the dishes are the same, even in another order or split over lines", () => {
    expect(lineDelta([line("Momo", 1), line("Tea", 1), line("Momo", 1)], [line("Tea", 1), line("Momo", 2)])).toEqual({ added: [], removed: [] });
  });

  it("tells sizes apart, and leaves the size out when there is none", () => {
    expect(lineDelta([line("Tea", 1, "Small")], [line("Tea", 1, "Large"), line("Water", 2, null)])).toEqual({
      added: ["1 × Tea (Large)", "2 × Water"],
      removed: ["1 × Tea (Small)"],
    });
  });
});
