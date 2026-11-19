import { describe, expect, it } from "vitest";
import { batchTitle, dishName, plural, tableLabel } from "@/lib/utils/prep-list";

const base = { opened_at: "2026-11-19T06:10:00.000Z", closes_at: "2026-11-19T06:15:00.000Z", closed_at: null as string | null };
const at = (iso: string) => new Date(iso).getTime();

describe("batchTitle", () => {
  it("counts the minutes left in a batch that is still collecting, rounding up", () => {
    expect(batchTitle({ ...base, status: "open" }, at("2026-11-19T06:12:00.000Z"))).toBe("Collecting orders, 3 min left");
    expect(batchTitle({ ...base, status: "open" }, at("2026-11-19T06:14:01.000Z"))).toBe("Collecting orders, 1 min left");
  });

  it("says it is about to be sent once the time is up, not a negative number", () => {
    expect(batchTitle({ ...base, status: "open" }, at("2026-11-19T06:15:00.000Z"))).toBe("Collecting orders, about to be sent");
    expect(batchTitle({ ...base, status: "open" }, at("2026-11-19T07:00:00.000Z"))).toBe("Collecting orders, about to be sent");
  });

  it("shows 'from to' for a closed batch, using the time it was really closed (Send now)", () => {
    const early = batchTitle({ ...base, status: "sent", closed_at: "2026-11-19T06:12:00.000Z" }, 0);
    const full = batchTitle({ ...base, status: "sent", closed_at: null }, 0);
    expect(early).toMatch(/ to /);
    expect(early).not.toBe(full); // 06:12 is not 06:15, whatever the time zone
  });
});

describe("tableLabel", () => {
  it("writes a table number the way a kitchen says it", () => {
    expect(tableLabel("4")).toBe("T4");
    expect(tableLabel("T4")).toBe("T4");
    expect(tableLabel("t12")).toBe("T12");
  });
  it("leaves a table that has a name as it is", () => {
    expect(tableLabel("Garden 3")).toBe("Garden 3");
    expect(tableLabel("Terrace")).toBe("Terrace");
  });
});

describe("dishName and plural", () => {
  it("hides the size 'Regular' and shows any other", () => {
    expect(dishName({ item_name: "Pork Momo", size_name: "Regular" })).toBe("Pork Momo");
    expect(dishName({ item_name: "Pork Momo", size_name: "Large" })).toBe("Pork Momo (Large)");
  });
  it("counts in plain words", () => {
    expect(plural(1, "table")).toBe("1 table");
    expect(plural(2, "table")).toBe("2 tables");
    expect(plural(0, "dish", "dishes")).toBe("0 dishes");
    expect(plural(1, "dish", "dishes")).toBe("1 dish");
  });
});
