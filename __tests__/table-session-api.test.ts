import { describe, expect, it } from "vitest";
import {
  STATUS_WORDS,
  explain,
  groupByPerson,
  isAtTable,
  lineToStep,
  nextRequestKey,
  personName,
  resumeHere,
  rowsToSend,
  sendWords,
  shortName,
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
    for (const reason of ["too_fast", "too_many_drafts", "too_many_requests", "table_busy"]) {
      expect(statusFor(reason)).toBe(429);
      expect(explain(reason)).toBe(explain("too_fast"));
    }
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
  it("names only the rows that can still be ordered, with the versions the guest reviewed", () => {
    const rows = [
      { id: "a", version: 3, available: true },
      { id: "b", version: 1, available: false },
      { id: "c", version: 7, available: true },
    ];
    expect(rowsToSend(rows)).toEqual([
      { id: "a", version: 3 },
      { id: "c", version: 7 },
    ]);
    expect(rowsToSend([{ id: "b", version: 1, available: false }])).toEqual([]);
  });

  it("keeps the request key while the same rows are sent again, so a retry is safe", () => {
    const rows = [
      { id: "a", version: 3 },
      { id: "c", version: 7 },
    ];
    let n = 0;
    const make = () => `key-${++n}`;
    const first = nextRequestKey(null, rows, make);
    const again = nextRequestKey(first, [...rows].reverse(), make); // the same rows in another order
    expect(again).toBe(first);
    expect(n).toBe(1);
  });

  it("makes a new key as soon as a row, or its version, differs: one key never names two sends", () => {
    const first = nextRequestKey(null, [{ id: "a", version: 3 }], () => "one");
    expect(nextRequestKey(first, [{ id: "a", version: 4 }], () => "two").id).toBe("two");
    expect(nextRequestKey(first, [{ id: "a", version: 3 }, { id: "b", version: 1 }], () => "three").id).toBe("three");
  });

  it("gives a key the server accepts (8 to 64 characters)", () => {
    const { id } = nextRequestKey(null, [{ id: "a", version: 1 }]);
    expect(id.length).toBeGreaterThanOrEqual(8);
    expect(id.length).toBeLessThanOrEqual(64);
  });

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
