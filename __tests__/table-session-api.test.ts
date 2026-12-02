import { describe, expect, it } from "vitest";
import {
  STATUS_WORDS,
  explain,
  groupByPerson,
  isAtTable,
  lineToStep,
  personName,
  resumeHere,
  sendWords,
  shortName,
  SCOPE_WORDS,
  itemsThisRound,
  whoSendsWords,
  firstOrderNotice,
  takeBackWords,
} from "@/components/customer-menu/tableSessionApi";
import { statusFor } from "@/lib/sessions/http";

describe("explain", () => {
  it("has plain words for the refusals a guest can meet", () => {
    for (const reason of ["bad_name", "blocked", "wrong_table", "list_locked", "list_full", "not_a_member", "dish_unavailable", "not_allowed"]) {
      expect(explain(reason)).not.toMatch(/went wrong/);
    }
  });

  it("never shows a code or an unknown reason", () => {
    expect(explain("some_new_reason")).toBe("Something went wrong. Please try again.");
    expect(explain(undefined)).toBe("Something went wrong. Please try again.");
  });

  it("says the same thing for every too-fast refusal the server answers with 429", () => {
    for (const reason of ["too_fast", "too_many_drafts", "too_many_requests", "table_busy"]) expect(statusFor(reason)).toBe(429);
    for (const reason of ["too_fast", "too_many_drafts", "table_busy"]) expect(explain(reason)).toBe(explain("too_fast"));
  });

  it("tells a table that has hit its request limit to wait a few minutes, not a moment", () => {
    expect(explain("too_many_requests")).toBe("This table has had a lot of requests just now. Please wait a few minutes and try again.");
  });
});

describe("someone no longer at the table (plan next-party 3.9)", () => {
  it("keeps their name on their dishes, marked as left, never an anonymous guest", () => {
    expect(personName({ guestNumber: 3, nickname: "Sonam", left: true }, 1)).toBe("Sonam (left the table)");
    expect(personName({ guestNumber: 3, nickname: null, left: true }, 1)).toBe("Guest 3 (left the table)");
    expect(personName({ guestNumber: 3, nickname: "Sonam", left: false }, 1)).toBe("Sonam");
  });
});

describe("names", () => {
  it("puts 'You' on the reader and the nickname on a friend", () => {
    expect(personName({ guestNumber: 1, nickname: "Karma" }, 1)).toBe("You (Karma)");
    expect(personName({ guestNumber: 2, nickname: "Pema" }, 1)).toBe("Pema");
  });

  it("falls back to the guest number when there is no name", () => {
    expect(personName({ guestNumber: 3, nickname: null }, 1)).toBe("Guest 3");
    expect(personName({ guestNumber: 3, nickname: "  " }, 1)).toBe("Guest 3");
    expect(shortName({ guestNumber: 4, nickname: null })).toBe("Guest 4");
  });
});

describe("groupByPerson", () => {
  const line = (id: string, guestNumber: number | null) => ({
    id,
    addedBy: guestNumber === null ? null : { guestNumber, nickname: `G${guestNumber}` },
  });

  it("lists the reader first and the others in the order they joined", () => {
    const groups = groupByPerson([line("a", 3), line("b", 2), line("c", 1), line("d", 2)], 2);
    expect(groups.map((g) => g.person?.guestNumber)).toEqual([2, 1, 3]);
    expect(groups[0].lines.map((l) => l.id)).toEqual(["b", "d"]);
  });

  it("puts a line of an earlier session (no person) in a group of its own", () => {
    const groups = groupByPerson([line("a", null), line("b", 1)], 5);
    expect(groups.map((g) => g.person?.guestNumber ?? null)).toEqual([null, 1]);
    expect(groups.flatMap((g) => g.lines).length).toBe(2);
  });
});

describe("isAtTable", () => {
  const member = { state: "member", tableId: "t1" } as const;

  it("is true only for a member of the table whose menu is on screen", () => {
    expect(isAtTable(member, "t1")).toBe(true);
  });

  it("is false for a member of another table: scanning T2 while admitted at T1", () => {
    expect(isAtTable(member, "t2")).toBe(false);
  });

  it("is false for someone who is not a member, or before the first answer", () => {
    expect(isAtTable({ state: "none" }, "t1")).toBe(false);
    expect(isAtTable({ state: "visitor" }, "t1")).toBe(false);
    expect(isAtTable(null, "t1")).toBe(false);
    expect(isAtTable(undefined, "t1")).toBe(false);
  });
});

describe("lineToStep", () => {
  const line = (id: string, note: string | null) => ({ id, note });

  it("steps the plain line, even when a noted one came after it", () => {
    const own = [line("plain", null), line("noted", "less spicy")];
    expect(lineToStep(own)?.id).toBe("plain");
  });

  it("steps the plain line when the noted ones came first", () => {
    const own = [line("noted", "less spicy"), line("plain", null)];
    expect(lineToStep(own)?.id).toBe("plain");
  });

  it("falls back to the newest line when none is plain", () => {
    const own = [line("a", "no onion"), line("b", "less spicy")];
    expect(lineToStep(own)?.id).toBe("b");
  });

  it("has nothing to step for an empty list", () => {
    expect(lineToStep([])).toBeUndefined();
  });
});

describe("resumeHere", () => {
  const offer = { state: "can_resume", tableId: "t1" };
  const waiting = { state: "waiting", tableId: "t1", requestId: "r1" };

  it("offers the old table's recovery on that table's own menu", () => {
    expect(resumeHere(offer, "t1")).toBe(offer);
    expect(resumeHere(waiting, "t1")).toBe(waiting);
  });

  it("ignores an idle-closed T1 cookie on T2's menu, so Add starts T2 normally", () => {
    expect(resumeHere(offer, "t2")).toBeNull();
    expect(resumeHere(waiting, "t2")).toBeNull();
  });

  it("has nothing to offer without an offer", () => {
    expect(resumeHere(null, "t1")).toBeNull();
    expect(resumeHere(undefined, "t1")).toBeNull();
    expect(resumeHere({ state: "none" }, "t1")).toBeNull();
  });
});

describe("sending", () => {
  it("has plain words for what a send, an undo or a cancel can be refused with", () => {
    const sendReasons = [
      "nothing_to_send", "already_waiting", "table_open", "not_open", "not_captain", "list_changed", "already_sent",
      "bad_lines", "key_reused", "request_withdrawn", "too_many_sends", "request_pending", "order_conflict", "too_fast",
    ];
    for (const reason of sendReasons) expect(sendWords(reason)).not.toMatch(/went wrong|_/);
    for (const reason of ["undo_over", "too_late", "not_undoable", "nothing_to_undo", "not_allowed", "not_found"]) {
      expect(takeBackWords(reason)).not.toMatch(/went wrong|_/);
    }
    expect(sendWords("something_new")).toMatch(/went wrong/);
  });

  it("says 'waiting for staff' for a line the owner has not accepted yet", () => {
    expect(STATUS_WORDS.waiting).toBe("Waiting for staff");
    expect(STATUS_WORDS.sent).toBe("Sent");
  });
});

describe("saying who sends, and what each number is (audit F13)", () => {
  it("tells a phone that may not send who does, and what happens to its dishes", () => {
    expect(whoSendsWords("Pema", true)).toBe("Pema sends the first order. Add your dishes and they will go with it.");
    expect(whoSendsWords("Pema", false)).toBe("Pema sends the orders at this table. Add your dishes and they will go with the next one.");
    expect(whoSendsWords(null, true)).toMatch(/^The person who started this order sends the first order/);
    expect(whoSendsWords("  ", false)).toMatch(/^The person who started this order sends the orders at this table/);
  });

  it("names the scope of the three numbers", () => {
    expect(SCOPE_WORDS.yours).toBe("Your quantity");
    expect(SCOPE_WORDS.tableBill).toBe("Table bill so far");
    expect(itemsThisRound(1)).toBe("1 item this round");
    expect(itemsThisRound(4)).toBe("4 items this round");
  });
});

describe("firstOrderNotice (plan next-party 3.5)", () => {
  it("tells a declined first order apart from one nobody answered, and never sends the guests to the counter", () => {
    expect(firstOrderNotice("declined")).toBe("The restaurant didn't accept this order. Check your list and send it again.");
    expect(firstOrderNotice("expired")).toBe("We couldn't confirm your table in time. Send your order again.");
    for (const last of ["declined", "expired"] as const) expect(firstOrderNotice(last)).not.toMatch(/counter|ask the owner/i);
  });

  it("says nothing for a draft whose first order was never sent, or an answer without the field", () => {
    expect(firstOrderNotice(null)).toBeNull();
    expect(firstOrderNotice(undefined)).toBeNull();
  });
});
