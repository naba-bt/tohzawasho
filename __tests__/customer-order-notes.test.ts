import { describe, expect, it } from "vitest";
import { MAX_NOTE, MAX_QTY, changeNote, cleanNote, lineKey } from "@/components/customer-menu/useOrderList";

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

describe("changeNote", () => {
  const line = (note: string | null, qty: number) => ({
    key: lineKey("rice", null, note),
    itemId: "rice",
    size: null,
    qty,
    note,
  });

  it("joins a line into the one with the same note", () => {
    const result = changeNote([line(null, 3), line("less spicy", 4)], lineKey("rice", null, "less spicy"), null);
    expect(result.ok).toBe(true);
    expect(result.lines).toEqual([line(null, 7)]);
  });

  it("allows a join that reaches the limit exactly", () => {
    const result = changeNote([line(null, 8), line("less spicy", 12)], lineKey("rice", null, "less spicy"), null);
    expect(result.ok).toBe(true);
    expect(result.lines).toEqual([line(null, MAX_QTY)]);
  });

  it("refuses a join past the limit and keeps both lines as they were", () => {
    const lines = [line(null, 12), line("less spicy", 12)];
    const result = changeNote(lines, lineKey("rice", null, "less spicy"), null);
    expect(result.ok).toBe(false);
    expect(result.lines).toBe(lines);
    expect(result.lines.reduce((sum, l) => sum + l.qty, 0)).toBe(24);
  });

  it("moves a line to its new note when no line has it yet", () => {
    const result = changeNote([line(null, 5)], lineKey("rice", null), "no onion");
    expect(result.ok).toBe(true);
    expect(result.lines).toEqual([line("no onion", 5)]);
  });

  it("changes nothing when the note stays the same", () => {
    const lines = [line("less spicy", 5)];
    expect(changeNote(lines, lines[0].key, "  less   spicy ")).toEqual({ lines, ok: true });
  });
});
