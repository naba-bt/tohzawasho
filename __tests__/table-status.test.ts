import { describe, expect, it } from "vitest";
import { DISH_ROW_ORDER, statusCounts, statusPills, tableRank } from "@/lib/utils/table-status";
import type { ItemStatus } from "@/lib/types/order";

const line = (status: ItemStatus, quantity = 1) => ({ status, quantity });

describe("a table's status pills", () => {
  it("counts portions, not lines", () => {
    expect(statusCounts([line("preparing", 3), line("preparing", 1), line("ready", 2)])).toEqual({ pending: 0, preparing: 4, ready: 2, served: 0 });
  });

  it("puts ready first, then not started, preparing and served, and only says what is there", () => {
    const pills = statusPills([line("served", 2), line("preparing", 3), line("pending"), line("ready", 2)]);
    expect(pills.map((p) => p.text)).toEqual(["2 ready to serve", "1 not started", "3 preparing", "2 served"]);
    expect(pills[0].attention).toBe(true);
    expect(statusPills([line("pending", 2)]).map((p) => p.text)).toEqual(["2 not started"]);
  });

  it("says it is ready to pay when everything is served, and says nothing for an empty tab", () => {
    expect(statusPills([line("served"), line("served", 2)]).map((p) => p.text)).toEqual(["All served · ready to pay"]);
    expect(statusPills([])).toEqual([]);
  });
});

describe("which table comes first", () => {
  it("ready to serve, then not started, then preparing, then all served, then empty", () => {
    const ranks = [
      tableRank([line("preparing"), line("ready")]),
      tableRank([line("pending"), line("preparing")]),
      tableRank([line("preparing")]),
      tableRank([line("served")]),
      tableRank([]),
      tableRank(null),
    ];
    expect(ranks).toEqual([0, 1, 2, 3, 4, 4]);
  });

  it("orders the dishes inside a card the same way", () => {
    const statuses: ItemStatus[] = ["served", "preparing", "pending", "ready"];
    expect([...statuses].sort((a, b) => DISH_ROW_ORDER[a] - DISH_ROW_ORDER[b])).toEqual(["ready", "pending", "preparing", "served"]);
  });
});
