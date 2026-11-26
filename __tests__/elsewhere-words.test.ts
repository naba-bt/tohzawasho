import { describe, expect, it } from "vitest";
import { elsewhereNotice } from "@/components/customer-menu/elsewhereWords";

// What a guest is told when the phone already has an order at another table (audit F19, issue #131).

describe("elsewhereNotice", () => {
  it("is nothing when there is no other order", () => {
    expect(elsewhereNotice([])).toBeNull();
    expect(elsewhereNotice(null)).toBeNull();
    expect(elsewhereNotice(undefined)).toBeNull();
  });

  it("names the table and what became of the order, says it is a separate bill, and links to the table", () => {
    const notice = elsewhereNotice([{ tableNumber: "1", tableToken: "abc123", state: "preparing" }])!;
    expect(notice.text).toBe("You already have an order at Table 1 (being prepared). Ordering here starts a separate bill.");
    expect(notice.links).toEqual([{ label: "Go to Table 1", href: "/t/abc123" }]);
  });

  it("has words for each state", () => {
    const word = (state: "waiting_owner" | "preparing" | "ready" | "served") =>
      elsewhereNotice([{ tableNumber: "4", tableToken: "x", state }])!.text;
    expect(word("waiting_owner")).toContain("(waiting for the owner)");
    expect(word("ready")).toContain("(ready)");
    expect(word("served")).toContain("(served, not paid yet)");
  });

  it("lists several tables, with a link to each", () => {
    const notice = elsewhereNotice([
      { tableNumber: "1", tableToken: "a", state: "preparing" },
      { tableNumber: "2", tableToken: "b", state: "ready" },
      { tableNumber: "3", tableToken: "c", state: "served" },
    ])!;
    expect(notice.text).toBe("You already have orders at Table 1, Table 2 and Table 3. Ordering here starts a separate bill.");
    expect(notice.links.map((l) => l.href)).toEqual(["/t/a", "/t/b", "/t/c"]);
  });

  it("keeps a token that is not plain text from breaking the link", () => {
    expect(elsewhereNotice([{ tableNumber: "1", tableToken: "a b/c", state: "ready" }])!.links[0].href).toBe("/t/a%20b%2Fc");
  });
});
