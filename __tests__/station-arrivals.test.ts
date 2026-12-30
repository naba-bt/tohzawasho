import { describe, expect, it } from "vitest";
import { hasArrived, JUST_IN_MS, newBadge, nextArrivals, nextToShow, quantitiesOf, withoutArrivals, withoutExpired, type Arrivals } from "@/lib/utils/station-arrivals";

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

  it("goes after 3 minutes also when no read gets through, each dish at its own time", () => {
    const arrived = reads([], [line("a")], [line("a"), line("b")]); // a at 10 seconds, b at 20
    const end = T0 + 10_000 + JUST_IN_MS;
    expect(withoutExpired(arrived, end - 1)).toBe(arrived); // the same object: nothing to draw again
    expect([...withoutExpired(arrived, end).keys()]).toEqual(["b"]);
    expect(withoutExpired(arrived, end + 10_000).size).toBe(0);
  });
});

describe("the button that brings up the new cards", () => {
  const view = { top: 100, bottom: 600 };
  const card = (key: string, top: number, height: number) => ({ key, top, bottom: top + height });
  // Taps the button once for each card shown, and moves the cards as the screen would.
  const taps = (n: number, heights: number[]) => {
    const total = heights.reduce((a, b) => a + b, 0);
    let scrolled = 0;
    let last: string | null = null;
    return Array.from({ length: n }, () => {
      let top = view.top - scrolled;
      const cards = heights.map((h, i) => {
        const c = card(`c${i + 1}`, top, h);
        top += h;
        return c;
      });
      const next = nextToShow(cards, view, last)!;
      last = next.key;
      const [height, room] = [next.bottom - next.top, view.bottom - view.top];
      const to = scrolled + (height > room ? next.top - view.top : next.top - view.top - (room - height) / 2);
      scrolled = Math.max(0, Math.min(to, total - room));
      return next.key;
    });
  };

  it("skips the ones already in view, goes down one by one and starts again", () => {
    expect(taps(4, [250, 250, 400, 400])).toEqual(["c3", "c4", "c1", "c3"]);
  });

  it("goes past a bulk card that is taller than the column", () => {
    expect(taps(4, [700, 200, 700])).toEqual(["c1", "c2", "c3", "c1"]);
  });

  it("starts from the top when the last one is gone, and has nothing to show without new cards", () => {
    expect(nextToShow([card("a", 700, 100), card("b", 800, 100)], view, "started")?.key).toBe("a");
    expect(nextToShow([], view, null)).toBeNull();
  });
});
