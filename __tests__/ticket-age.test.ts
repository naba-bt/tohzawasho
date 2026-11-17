import { describe, expect, it } from "vitest";
import { formatElapsed, readyText, ticketAgeText, waitingText } from "@/lib/utils/ticket-age";
import type { StationTicket, StationTicketLine } from "@/lib/orders/service";

const MIN = 60_000;
const NOW = Date.parse("2026-11-17T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const line = (over: Partial<StationTicketLine>): StationTicketLine => ({
  id: "l",
  menu_item_id: "m",
  size_id: "s",
  item_name: "Momo",
  size_name: "Regular",
  quantity: 1,
  note: null,
  status: "pending",
  placed_at: ago(0),
  ready_at: null,
  ...over,
});
const ticket = (lines: StationTicketLine[]): StationTicket => ({
  order_id: "o",
  table_id: "t",
  table_number: "4",
  special_note: null,
  lines,
});

describe("formatElapsed", () => {
  it("reads by size", () => {
    expect(formatElapsed(30_000)).toBe("just now");
    expect(formatElapsed(12 * MIN)).toBe("12 min");
    expect(formatElapsed(59 * MIN)).toBe("59 min");
    expect(formatElapsed(200 * MIN)).toBe("3 h 20 min");
    expect(formatElapsed(180 * MIN)).toBe("3 h");
    expect(formatElapsed((2 * 24 + 18) * 60 * MIN)).toBe("2 d 18 h");
    expect(formatElapsed(24 * 60 * MIN)).toBe("1 d");
  });

  it("never goes negative when the clocks differ a little", () => {
    expect(formatElapsed(-5 * MIN)).toBe("just now");
  });
});

describe("labels", () => {
  it("labels waiting and ready", () => {
    expect(waitingText(ago(12 * MIN), NOW)).toBe("Waiting 12 min");
    expect(readyText(ago(3 * MIN), NOW)).toBe("Ready 3 min ago");
    expect(readyText(ago(10_000), NOW)).toBe("Ready just now");
  });
});

describe("ticketAgeText", () => {
  it("counts from the oldest line that is not ready, not from the first round", () => {
    const t = ticket([
      line({ status: "ready", placed_at: ago(90 * MIN), ready_at: ago(60 * MIN) }),
      line({ status: "pending", placed_at: ago(2 * MIN) }),
      line({ status: "preparing", placed_at: ago(5 * MIN) }),
    ]);
    expect(ticketAgeText(t, NOW)).toBe("Waiting 5 min");
  });

  it("counts a Ready ticket from its newest ready line", () => {
    const t = ticket([
      line({ status: "ready", placed_at: ago(40 * MIN), ready_at: ago(20 * MIN) }),
      line({ status: "ready", placed_at: ago(40 * MIN), ready_at: ago(3 * MIN) }),
    ]);
    expect(ticketAgeText(t, NOW)).toBe("Ready 3 min ago");
  });
});
