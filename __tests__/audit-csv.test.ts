import { describe, expect, it } from "vitest";
import { activityCsvLine, activityToCsv, CSV_BOM, CSV_COLUMNS, CSV_HEADERS, csvCell, csvFileName, toCsv } from "@/lib/audit/csv";
import type { ActivityRow } from "@/lib/audit/query";

// The CSV encoder (docs/plans/audit-logging.md, test 8): spreadsheet formulas neutralized, RFC 4180 quoting, a fixed shape.

// A small RFC 4180 reader, so the round trip does not depend on the encoder's own idea of quoting.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\r" && text[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i++;
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const base: ActivityRow = {
  feedId: "a:1", at: "2026-03-01T10:00:00.000Z", category: "audit", action: "menu.item.update", outcome: "success",
  actorId: null, actorRole: "restaurant-owner", actorLabel: "Kinley", businessId: "22222222-0000-0000-0000-00000000000a",
  restaurant: "Momo House", targetType: "menu_item", targetId: "5", targetLabel: "Momo",
  changes: { price: { from: 120, to: 140 } }, detail: {}, requestId: "req-12345678", ip: null, userAgent: null,
};

describe("csvCell", () => {
  it("prefixes a text cell that a spreadsheet would run, for each trigger character", () => {
    for (const lead of ["=", "+", "-", "@", "\t", "\r"]) {
      const cell = csvCell(`${lead}HYPERLINK("http://evil","x")`);
      const decoded = parseCsv(cell)[0][0];
      expect(decoded.startsWith("'"), JSON.stringify(lead)).toBe(true);
      expect(decoded.slice(1).startsWith(lead)).toBe(true);
    }
  });

  it("leaves ordinary text and numbers alone, including a negative number", () => {
    expect(csvCell("Momo")).toBe("Momo");
    expect(csvCell("a-b")).toBe("a-b");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(Number.NaN)).toBe("");
  });

  it("survives commas, quotes, CR, LF and CRLF through a standard reader", () => {
    for (const text of ["a,b", 'say "hi"', "line1\nline2", "line1\r\nline2", "cr\rinside", 'all,"of\nthem']) {
      expect(parseCsv(csvCell(text))[0][0], JSON.stringify(text)).toBe(text);
    }
  });

  it("keeps non-Latin text, and the file starts with a byte-order mark", () => {
    const file = toCsv([["འབྲུག", "Café", "日本語"]]);
    expect(file.startsWith(CSV_BOM)).toBe(true);
    expect(parseCsv(file.slice(1))[1]).toEqual(["འབྲུག", "Café", "日本語"]);
  });
});

describe("the file", () => {
  it("has a fixed header row and CRLF line ends", () => {
    const file = toCsv([]);
    expect(file).toBe(`${CSV_BOM}${CSV_COLUMNS.join(",")}\r\n`);
  });

  it("neutralizes hostile restaurant, actor, target and user agent values in a whole row", () => {
    const row: ActivityRow = {
      ...base,
      restaurant: "=1+1", actorLabel: "@SUM(A1)", targetLabel: "+cmd", userAgent: "-2+3", ip: "=ip", requestId: "\tx",
      changes: { price: { from: "=1", to: "@x" } },
    };
    const parsed = parseCsv(activityToCsv([row]).slice(1));
    expect(parsed).toHaveLength(2);
    expect(parsed[1]).toHaveLength(CSV_COLUMNS.length);
    for (const cell of parsed[1]) expect(/^[=+\-@\t\r]/.test(cell), cell).toBe(false);
    expect(parsed[1][1]).toBe("'=1+1");
    expect(parsed[1][2]).toBe("'@SUM(A1)");
  });

  it("prefixes a sentence that itself starts with a trigger (a hostile actor label with no other text)", () => {
    // The sentence never starts with the actor, but a cell for "Done by" is the label alone.
    expect(activityCsvLine({ ...base, actorLabel: "=evil()" })[2]).toBe("=evil()");
    expect(parseCsv(activityToCsv([{ ...base, actorLabel: "=evil()" }]).slice(1))[1][2]).toBe("'=evil()");
  });

  it("writes what the page shows and nothing more: no IP or device on an audit row, the row's own on a security row", () => {
    const audit = parseCsv(activityToCsv([base]).slice(1))[1];
    expect(audit.slice(-2)).toEqual(["", ""]);
    const sec = parseCsv(activityToCsv([{ ...base, category: "security", action: "auth.login.failure", ip: "203.0.113.9", userAgent: "Chrome", detail: { reason: "bad password" } }]).slice(1))[1];
    expect(sec.slice(-2)).toEqual(["203.0.113.9", "Chrome"]);
  });

  it("describes the event and its change in words, with the time in UTC", () => {
    const [time, restaurant, who, role, group, what, result, details] = parseCsv(activityToCsv([base]).slice(1))[1];
    expect([time, restaurant, who, role, group, what, result]).toEqual(["2026-03-01T10:00:00.000Z", "Momo House", "Kinley", "Owner", "Menu", "changed Momo", "success"]);
    expect(details).toBe("Price: Nu. 120 -> Nu. 140");
  });

  it("uses a file name and headers with no user input", () => {
    expect(csvFileName(new Date("2026-03-01T10:00:00Z"))).toBe("activity-2026-03-01.csv");
    expect(CSV_HEADERS["Content-Type"]).toBe("text/csv; charset=utf-8");
    expect(CSV_HEADERS["Cache-Control"]).toBe("no-store");
    expect(CSV_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
  });
});
