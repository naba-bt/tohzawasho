import { describe, expect, it } from "vitest";
import { billAskedText, billKey, endsIn, pendingCount } from "@/components/requests/helpers";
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

describe("a table asking for its bill", () => {
  const asking = (id: string, at: string | null) => ({ session_id: id, bill_requested_at: at });
  const withSessions = (sessions: object[]) => ({ ...board({}), sessions }) as unknown as SessionBoard;

  it("adds to the badge: the owner has been asked something", () => {
    expect(pendingCount(withSessions([asking("a", null), asking("b", "2026-11-20T10:00:00.000Z"), asking("c", "2026-11-20T10:01:00.000Z")]))).toBe(2);
    expect(pendingCount({ ...withSessions([asking("b", "2026-11-20T10:00:00.000Z")]), firstOrders: [{}], joins: [{}] } as unknown as SessionBoard)).toBe(3);
  });

  it("names each ask by its table and its time, so asking again later is a new bill to hear", () => {
    expect(billKey({ session_id: "s1", bill_requested_at: "2026-11-20T10:00:00.000Z" })).toBe("bill:s1:2026-11-20T10:00:00.000Z");
    expect(billKey({ session_id: "s1", bill_requested_at: "2026-11-20T10:05:00.000Z" })).not.toBe(
      billKey({ session_id: "s1", bill_requested_at: "2026-11-20T10:00:00.000Z" }),
    );
  });
});

describe("how the owner reads when a bill was asked for", () => {
  const now = Date.parse("2026-11-20T10:10:00.000Z");
  it("says just now under a minute, and minutes after", () => {
    expect(billAskedText("2026-11-20T10:09:40.000Z", now)).toBe("Bill asked for just now");
    expect(billAskedText("2026-11-20T10:06:00.000Z", now)).toBe("Bill asked for 4 min ago");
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
