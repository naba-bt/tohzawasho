import { describe, expect, it } from "vitest";
import { endsIn, pendingCount } from "@/components/requests/helpers";
import type { SessionBoard } from "@/lib/actions/session/actions";

const board = (counts: Partial<Record<"firstOrders" | "largeOrders" | "resumes" | "joins" | "sessions", number>>): SessionBoard =>
  ({
    orderingEnabled: true,
    firstOrders: Array(counts.firstOrders ?? 0).fill({}),
    largeOrders: Array(counts.largeOrders ?? 0).fill({}),
    resumes: Array(counts.resumes ?? 0).fill({}),
    joins: Array(counts.joins ?? 0).fill({}),
    sessions: Array(counts.sessions ?? 0).fill({}),
  }) as unknown as SessionBoard;

describe("the Requests badge", () => {
  it("counts what the owner must answer, not the tables that are ordering", () => {
    expect(pendingCount(null)).toBe(0);
    expect(pendingCount(board({}))).toBe(0);
    expect(pendingCount(board({ sessions: 4 }))).toBe(0);
    expect(pendingCount(board({ firstOrders: 2, largeOrders: 1, resumes: 1, joins: 3, sessions: 5 }))).toBe(7);
  });
});

describe("how long a request will wait", () => {
  const now = Date.parse("2026-11-18T10:00:00Z");
  it("says when it ends, and 'ending now' once it has", () => {
    expect(endsIn("2026-11-18T10:03:00Z", now)).toBe("ends in 3 min");
    expect(endsIn("2026-11-18T10:00:20Z", now)).toBe("ends in under a minute");
    expect(endsIn("2026-11-18T10:00:00Z", now)).toBe("ending now");
    expect(endsIn("2026-11-18T09:50:00Z", now)).toBe("ending now");
  });
});
