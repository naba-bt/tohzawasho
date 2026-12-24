import { describe, expect, it } from "vitest";
import { hasArrived, JUST_IN_MS, newBadge, nextArrivals, quantitiesOf, withoutArrivals, type Arrivals } from "@/lib/utils/station-arrivals";

// What wears the red "New" badge on the kitchen's and bar's board, read by read: plain lines in, badges out.

type Line = { id: string; status: "pending" | "preparing" | "ready"; quantity: number };
const line = (id: string, quantity = 1, status: Line["status"] = "pending"): Line => ({ id, status, quantity });
const T0 = 1_000_000;
const NONE: Arrivals = new Map();

// Reads the queue once for each list, 10 seconds apart, as the screen does.
function reads(...lists: Line[][]): Arrivals {
  let arrivals = NONE;
  let known: ReadonlyMap<string, number> | null = null;
  lists.forEach((lines, i) => {
    arrivals = nextArrivals(arrivals, known, lines, T0 + i * 10_000);
    known = quantitiesOf(lines);
  });
  return arrivals;
}

describe("what is new on a station's board", () => {
  it("marks nothing that was there when the screen opened", () => {
    expect(newBadge([line("a")], reads([line("a")], [line("a")]))).toBeNull();
    expect(hasArrived(null, line("a"))).toBe(false);
  });

  it("says New on a dish that arrived since", () => {
    expect(newBadge([line("b", 2)], reads([line("a")], [line("a"), line("b", 2)]))).toBe("New");
  });

  it("says how many joined a dish that was already waiting (another table's order)", () => {
    const now = [line("a", 3), line("b", 2)];
    expect(newBadge(now, reads([line("a", 3)], now))).toBe("+2 new");
  });

  it("counts portions staff added to a line that was already there, and adds up what joins later", () => {
    expect(newBadge([line("a", 3)], reads([line("a", 1)], [line("a", 3)]))).toBe("+2 new");
    expect(newBadge([line("a", 4)], reads([line("a", 1)], [line("a", 3)], [line("a", 4)]))).toBe("+3 new");
    expect(hasArrived(quantitiesOf([line("a", 1)]), line("a", 3))).toBe(true);
  });

  it("takes portions removed again off what is new first", () => {
    expect(newBadge([line("a", 2)], reads([line("a", 1)], [line("a", 3)], [line("a", 2)]))).toBe("+1 new");
    expect(newBadge([line("a", 1)], reads([line("a", 1)], [line("a", 3)], [line("a", 1)]))).toBeNull();
    expect(hasArrived(quantitiesOf([line("a", 3)]), line("a", 2))).toBe(false);
  });

  it("does not mark a dish that came back to New: dragged back, or an Undo", () => {
    const arrivals = reads([line("a", 1, "preparing")], [line("a")]);
    expect(newBadge([line("a")], arrivals)).toBeNull();
    expect(newBadge([line("b")], reads([], [line("b")], [line("b", 1, "preparing")], [line("b")]))).toBeNull();
  });

  it("goes when the dish is started, when its card is tapped, and by itself after 3 minutes", () => {
    const arrived = reads([], [line("a"), line("b")]);
    expect(reads([], [line("a")], [line("a", 1, "preparing")]).size).toBe(0);
    const tapped = withoutArrivals(arrived, [line("a")]);
    expect([newBadge([line("a")], tapped), newBadge([line("b")], tapped)]).toEqual([null, "New"]);
    const at = T0 + 10_000;
    const same = quantitiesOf([line("a")]);
    expect(nextArrivals(arrived, same, [line("a")], at + JUST_IN_MS - 1).size).toBe(1);
    expect(nextArrivals(arrived, same, [line("a")], at + JUST_IN_MS).size).toBe(0);
  });
});
