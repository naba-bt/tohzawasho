import { describe, expect, it } from "vitest";
import { DISMISSED_MAX_AGE_MS, loadDismissed, saveDismissed, type NoticeStorage } from "@/lib/client/station-notices";
import { dishesText, splitCancellation, type CancelledLine } from "@/lib/utils/station-queue";

function memory(initial: Record<string, string> = {}): NoticeStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => void (data[k] = v),
    removeItem: (k) => void delete data[k],
  };
}

const NOW = Date.parse("2026-12-04T10:00:00Z");

describe("a dismissed notice stays dismissed after a reload", () => {
  it("remembers what a cook tapped Got it on", () => {
    const storage = memory();
    saveDismissed(storage, "biz", "kitchen", ["o1|t1", "o2|t2"], NOW);
    expect([...loadDismissed(storage, "biz", "kitchen", NOW + 60_000)].sort()).toEqual(["o1|t1", "o2|t2"]);
  });

  it("keeps earlier dismissals when more are added", () => {
    const storage = memory();
    saveDismissed(storage, "biz", "kitchen", ["o1|t1"], NOW);
    saveDismissed(storage, "biz", "kitchen", ["o2|t2"], NOW + 1000);
    expect([...loadDismissed(storage, "biz", "kitchen", NOW + 2000)].sort()).toEqual(["o1|t1", "o2|t2"]);
  });

  it("keeps the kitchen, the bar and each restaurant apart", () => {
    const storage = memory();
    saveDismissed(storage, "biz", "kitchen", ["o1|t1"], NOW);
    expect(loadDismissed(storage, "biz", "bar", NOW).size).toBe(0);
    expect(loadDismissed(storage, "other", "kitchen", NOW).size).toBe(0);
  });

  it("forgets a dismissal once its notice is long gone, so the list cannot grow", () => {
    const storage = memory();
    saveDismissed(storage, "biz", "kitchen", ["old"], NOW);
    saveDismissed(storage, "biz", "kitchen", ["new"], NOW + DISMISSED_MAX_AGE_MS + 1000);
    expect([...loadDismissed(storage, "biz", "kitchen", NOW + DISMISSED_MAX_AGE_MS + 2000)]).toEqual(["new"]);
  });

  it("works with no storage, and with storage that refuses or holds rubbish", () => {
    expect(() => saveDismissed(null, "biz", "kitchen", ["o1|t1"], NOW)).not.toThrow();
    expect(loadDismissed(null, "biz", "kitchen", NOW).size).toBe(0);
    const refusing: NoticeStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {},
    };
    expect(() => saveDismissed(refusing, "biz", "kitchen", ["x"], NOW)).not.toThrow();
    expect(loadDismissed(refusing, "biz", "kitchen", NOW).size).toBe(0);
    for (const rubbish of ["not json", "[1,2]", '{"a":"x"}', "null", '{"a":1e999}']) {
      const storage = memory({ tzs_station_notices_biz_kitchen: rubbish });
      expect(loadDismissed(storage, "biz", "kitchen", NOW).size).toBe(0);
    }
  });
});

const line = (over: Partial<CancelledLine> & Pick<CancelledLine, "id" | "item_name" | "quantity" | "started">): CancelledLine => ({
  size_name: "Regular",
  ...over,
});

describe("only a dish that was being made calls for Stop making", () => {
  const lines = [
    line({ id: "1", item_name: "Ema Datshi", quantity: 1, started: false }),
    line({ id: "2", item_name: "Pork Momo", size_name: "Large", quantity: 2, started: true }),
    line({ id: "3", item_name: "Ema Datshi", quantity: 2, started: false }),
  ];

  it("splits a table's cancelled dishes into those to stop and those that simply left the screen", () => {
    const { stop, left } = splitCancellation(lines);
    expect(stop.map((l) => l.id)).toEqual(["2"]);
    expect(left.map((l) => l.id)).toEqual(["1", "3"]);
  });

  it("a table with nothing started has nothing to stop", () => {
    expect(splitCancellation(lines.filter((l) => !l.started)).stop).toEqual([]);
  });

  it("says each dish once, with its portions and size", () => {
    expect(dishesText(lines)).toBe("3 × Ema Datshi, 2 × Pork Momo (Large)");
    expect(dishesText([])).toBe("");
  });
});
