import { describe, expect, it } from "vitest";
import { MAX_NOTE, cleanNote, lineKey } from "@/components/customer-menu/useOrderList";

// The customer's order list keeps a dish with a note apart from the same dish without one, so the
// kitchen sees "Momo, less spicy" and plain "Momo" as two lines.

describe("cleanNote", () => {
  it("trims, collapses spaces and treats an empty note as none", () => {
    expect(cleanNote("  less   spicy \n please ")).toBe("less spicy please");
    expect(cleanNote("   ")).toBeNull();
    expect(cleanNote(null)).toBeNull();
    expect(cleanNote(undefined)).toBeNull();
  });

  it("keeps a note within the kitchen's limit", () => {
    expect(cleanNote("a".repeat(MAX_NOTE + 50))).toHaveLength(MAX_NOTE);
  });
});

describe("lineKey", () => {
  it("is unchanged for a dish without a note", () => {
    expect(lineKey("momo", null)).toBe("momo");
    expect(lineKey("momo", "Full")).toBe("momo::Full");
  });

  it("gives a noted dish its own line", () => {
    expect(lineKey("momo", null, "less spicy")).not.toBe(lineKey("momo", null));
    expect(lineKey("momo", "Full", "less spicy")).not.toBe(lineKey("momo", "Full", "no onion"));
  });
});
