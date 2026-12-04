import { describe, expect, it } from "vitest";
import { askedAgo, blockedLeftText, clockTime, endsIn, guestLabel, guestLines, leftLines, notServedSentence, pendingCount, waitingLines } from "@/components/requests/helpers";
import { nameNoticeFrom } from "@/lib/sessions/name-notice";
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

describe("how long a phone stays blocked", () => {
  const now = Date.parse("2026-11-20T10:00:00.000Z");
  it("reads the time left in minutes, then whole hours, and never says zero", () => {
    expect(blockedLeftText("2026-11-20T10:00:10.000Z", now)).toBe("1 min");
    expect(blockedLeftText("2026-11-20T10:40:00.000Z", now)).toBe("40 min");
    expect(blockedLeftText("2026-11-20T11:00:00.000Z", now)).toBe("1 hour");
    expect(blockedLeftText("2026-11-21T09:50:00.000Z", now)).toBe("24 hours");
    expect(blockedLeftText("2026-11-20T09:00:00.000Z", now)).toBe("1 min");
  });

  it("is not a request: blocked phones do not add to the badge", () => {
    expect(pendingCount({ ...board({}), blockedTables: [{}, {}] } as unknown as SessionBoard)).toBe(0);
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

// Who is at the table (plan next-party 3.7): what the owner reads under each name.
describe("who is at the table", () => {
  const now = Date.parse("2026-12-01T09:40:00Z"); // 3:40 pm in Bhutan
  const at = (bhutanTime: string) => new Date(`2026-12-01T${bhutanTime}:00+06:00`).toISOString();
  const guest = (over: Partial<Parameters<typeof guestLines>[0]> = {}) => ({
    guest_number: 2, name: "Karma", is_captain: false, joined_at: at("15:31"), started_order: false, ...over,
  });

  it("writes times in Bhutan time, and 'just now' within the last minute", () => {
    expect(clockTime(at("15:31"), now)).toBe("3:31 pm");
    expect(clockTime(new Date(now - 20_000).toISOString(), now)).toBe("just now");
  });

  it("puts the name first and keeps the guest number and when they came in underneath", () => {
    expect(guestLines(guest(), now)).toEqual({ title: "Karma", detail: "Guest 2 · joined 3:31 pm", earlier: null });
    expect(guestLines(guest({ guest_number: 1, name: "Pema", is_captain: true, started_order: true, joined_at: at("15:28") }), now)).toEqual({
      title: "Pema",
      detail: "Guest 1 · started the order 3:28 pm",
      earlier: null,
    });
    // given the table, or back from an idle table: not the one who started it, so "joined" (the badge says Captain)
    expect(guestLines(guest({ is_captain: true, joined_at: at("15:35") }), now).detail).toBe("Guest 2 · joined 3:35 pm");
  });

  it("shows a guest whose name may not be shown as 'Guest 2', with no time when there is none", () => {
    expect(guestLines(guest({ name: null }), now)).toEqual({ title: "Guest 2", detail: "joined 3:31 pm", earlier: null });
    expect(guestLines(guest({ name: null, joined_at: null }), now)).toEqual({ title: "Guest 2", detail: null, earlier: null });
  });

  it("says when someone let back in was removed, and the guest number they had then", () => {
    expect(guestLines(guest({ guest_number: 3, name: "Sonam", joined_at: at("15:36"), removed_at: at("15:33"), was_guest: 2 }), now)).toEqual({
      title: "Sonam",
      detail: "Guest 3 · back 3:36 pm",
      earlier: "removed 3:33 pm (was Guest 2)",
    });
    // no name to show: the same, by number
    expect(guestLines(guest({ guest_number: 3, name: null, joined_at: at("15:36"), removed_at: at("15:33"), was_guest: 2 }), now)).toEqual({
      title: "Guest 3",
      detail: "back 3:36 pm",
      earlier: "removed 3:33 pm (was Guest 2)",
    });
  });

  it("says who is waiting and since when", () => {
    expect(waitingLines({ guest_number: 4, name: "Sonam", asked_at: new Date(now - 2 * 60_000).toISOString() }, now)).toEqual({ title: "Sonam", detail: "Guest 4 · asked 2 min ago" });
    expect(waitingLines({ guest_number: 4, name: null, asked_at: new Date(now - 5_000).toISOString() }, now)).toEqual({ title: "Guest 4", detail: "asked just now" });
  });

  it("lists someone who was removed with when, so the owner still knows whose dishes they are", () => {
    expect(leftLines({ guest_number: 3, name: "Sonam", left_at: at("15:30") }, now)).toEqual({ title: "Sonam", detail: "Guest 3 · removed 3:30 pm" });
    expect(leftLines({ guest_number: 3, name: null, left_at: at("15:30") }, now)).toEqual({ title: "Guest 3", detail: "removed 3:30 pm" });
  });

  it("names a guest in the owner's questions only when there is a name to show", () => {
    expect(guestLabel("Karma", 2)).toBe("Karma (Guest 2)");
    expect(guestLabel(null, 2)).toBe("guest 2");
  });
});

describe("nameNoticeFrom (the X-Name-Notice header)", () => {
  it("reads a version and ignores anything else", () => {
    expect(nameNoticeFrom("2")).toBe(2);
    expect(nameNoticeFrom(" 2 ")).toBe(2);
    for (const bad of [null, undefined, "", "abc", "0", "-2", "2.5", "999", "2; drop"]) expect(nameNoticeFrom(bad)).toBeNull();
  });
});

describe("askedAgo", () => {
  it("never says 'just now ago'", () => {
    const now = Date.parse("2026-12-01T09:40:00Z");
    expect(askedAgo(new Date(now - 10_000).toISOString(), now)).toBe("Asked just now");
    expect(askedAgo(new Date(now - 3 * 60_000).toISOString(), now)).toBe("Asked 3 min ago");
  });
});

describe("notServedSentence (the owner's confirmation when a group stops ordering)", () => {
  it("says nothing when everything is served", () => {
    expect(notServedSentence([])).toBe("");
  });

  it("names one dish in the singular", () => {
    expect(notServedSentence([{ item_name: "Ema Datshi", size_name: "Regular", quantity: 1 }])).toBe(
      "1 dish is still being made for this group (1 × Ema Datshi). They stay on their bill.",
    );
  });

  it("counts portions, names sizes other than Regular, and lists each dish", () => {
    expect(
      notServedSentence([
        { item_name: "Ema Datshi", size_name: "Regular", quantity: 1 },
        { item_name: "Pork Momo", size_name: "Large", quantity: 2 },
      ]),
    ).toBe("3 dishes are still being made for this group (1 × Ema Datshi, 2 × Pork Momo (Large)). They stay on their bill.");
  });
});
