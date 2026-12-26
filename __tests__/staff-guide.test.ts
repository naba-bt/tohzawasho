import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import GuidePage from "@/app/owner-dashboard/guide/page";
import { newBadge } from "@/lib/utils/station-arrivals";

// The printed guide must use the words the screens use (plan 9.5 rule 7), or a guide that says "Done" next to a
// screen that says "Ready" does more harm than none. The guide is rendered, and each button word it teaches is
// looked for in the source of the screen that shows it.

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const text = renderToStaticMarkup(createElement(GuidePage)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the printed guide", () => {
  it("teaches the status words on a table and the kitchen's two buttons", () => {
    for (const word of ["Not started", "Preparing", "Ready to serve", "Ready to pay", "Start", "Ready"]) expect(text).toContain(word);
  });

  it("uses the words on the kitchen and bar screen", () => {
    // the screen, and the panel on it that says what the owner cancelled (its button is Got it)
    const station = read("components/station/StationScreen.tsx") + read("components/station/CancelledPanel.tsx");
    for (const word of ["Start", "Ready", "Got it", "Undo"]) {
      // a button whose whole label is this word
      expect(station, word).toMatch(new RegExp(`>\\s*${word}\\s*</button>`));
      expect(text).toContain(word);
    }
  });

  it("teaches the badge of a dish that just arrived", () => {
    expect(newBadge([{ id: "a", status: "pending", quantity: 2 }], new Map([["a", { at: 0, quantity: 2 }]]))).toBe("New");
    expect(newBadge([{ id: "a", status: "pending", quantity: 5 }], new Map([["a", { at: 0, quantity: 2 }]]))).toBe("+2 new");
    expect(text).toMatch(/red New badge/);
    expect(text).toContain("+2 new");
  });

  it("teaches the Bulk card the stations show", () => {
    expect(read("components/station/StationScreen.tsx")).toMatch(/>\s*Bulk\s*</);
    expect(text).toContain("Bulk");
  });

  it("does not teach a button the stations no longer have (Sold out is the owner's, in Menu)", () => {
    expect(read("components/station/StationScreen.tsx")).not.toMatch(/>\s*(Sold out|Cancel)\s*</);
    expect(text).not.toMatch(/Tap\s+Sold out/);
    expect(text).toContain("Menu page");
  });

  it("uses the words on the table card's status menu and the Orders tabs", () => {
    const menu = read("components/order/ItemStatusDropdown.tsx");
    expect(menu).toContain('pending: "Not started"');
    expect(menu).toContain('preparing: "Preparing"');
    expect(read("components/order/TableFilters.tsx")).toContain('pay: "Ready to pay"');
    expect(read("components/order/ReadyToServe.tsx")).toContain('title="Ready to serve"');
    for (const word of ["Not started", "Preparing", "Ready to pay", "Ready to serve"]) expect(text).toContain(word);
  });

  it("no longer teaches a Practice table (it was removed)", () => {
    expect(text).not.toContain("Practice table");
    expect(text).not.toContain("Try it");
  });

  it("says how to add the app to the Home Screen on Android and iPhone", () => {
    expect(text).toContain("Install app"); // Android (Chrome)
    expect(text).toContain("Add to Home Screen"); // iPhone (Safari)
  });

  it("prints only the guide", () => {
    const html = renderToStaticMarkup(createElement(GuidePage));
    expect(html).toContain('id="staff-guide"');
    expect(html).toContain("@media print");
  });
});
