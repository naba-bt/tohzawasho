import { describe, expect, it } from "vitest";
import {
  forgetLeftNote,
  forgetLeftTable,
  forgetVisit,
  leftNoteFor,
  leftTableFor,
  loadLeftNote,
  loadVisit,
  rememberLeftTable,
  restaurantMenuPath,
  returnedToLeftTable,
  saveLeftNote,
  saveVisit,
  visitToRecord,
  visitToSend,
} from "@/components/customer-menu/visitNote";

// The visit a browser tab records at a table, and sends with every read of it (plan next-party 3.8, PR 7).

const memoryStore = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
};

describe("which visit a tab sends", () => {
  it("sends the visit it recorded, only at that same table", () => {
    const note = { tableId: "t1", visitId: "v1" };
    expect(visitToSend(note, "t1")).toBe("v1");
    expect(visitToSend(note, "t2")).toBeNull(); // another table's page in this tab: a fresh entry there
    expect(visitToSend(null, "t1")).toBeNull(); // a fresh scan, a new tab: no visit, a new visitor as before
  });
});

describe("which visit a tab records", () => {
  it("records a visit only when it is let in at this table, as captain or member", () => {
    expect(visitToRecord({ state: "member", tableId: "t1", visitId: "v1" }, "t1")).toEqual({ tableId: "t1", visitId: "v1" });
    expect(visitToRecord({ state: "member", tableId: "t2", visitId: "v1" }, "t1")).toBeNull(); // another table's member
    expect(visitToRecord({ state: "visitor" }, "t1")).toBeNull(); // still waiting to be let in
    expect(visitToRecord({ state: "none" }, "t1")).toBeNull();
    expect(visitToRecord(undefined, "t1")).toBeNull();
  });

  it("follows the next visit after a close that did not end the visit (the new one replaces the old)", () => {
    const store = memoryStore();
    saveVisit(store, { tableId: "t1", visitId: "v1" });
    saveVisit(store, visitToRecord({ state: "member", tableId: "t1", visitId: "v2" }, "t1")!);
    expect(loadVisit(store)).toEqual({ tableId: "t1", visitId: "v2" });
    forgetVisit(store);
    expect(loadVisit(store)).toBeNull();
  });
});

describe("going back to a table the tab left", () => {
  const left = { businessId: "biz-a", tableNumber: "4" };

  it("leaves again at once on Back, forward or a page restored from the browser's memory", () => {
    expect(returnedToLeftTable({ navigation: "back_forward", left })).toEqual(left);
    expect(returnedToLeftTable({ navigation: "navigate", restored: true, left })).toEqual(left); // bfcache: the page was not reloaded
  });

  it("does not stop a link that is typed or scanned again, or a reload: that is a new visit", () => {
    expect(returnedToLeftTable({ navigation: "navigate", left })).toBeNull();
    expect(returnedToLeftTable({ navigation: "reload", left })).toBeNull();
    expect(returnedToLeftTable({ navigation: undefined, left })).toBeNull();
  });

  it("does nothing for a table the tab never left", () => {
    expect(returnedToLeftTable({ navigation: "back_forward", left: null })).toBeNull();
  });

  it("remembers each table the tab left, and forgets one when a fresh visit starts there", () => {
    const store = memoryStore();
    expect(leftTableFor(store, "t1")).toBeNull();
    rememberLeftTable(store, "t1", left);
    rememberLeftTable(store, "t2", { businessId: "biz-a", tableNumber: "5" });
    expect(leftTableFor(store, "t1")).toEqual(left);
    forgetLeftTable(store, "t1");
    expect(leftTableFor(store, "t1")).toBeNull();
    expect(leftTableFor(store, "t2")).toEqual({ businessId: "biz-a", tableNumber: "5" }); // the other table is kept
    forgetLeftTable(store, "t2");
    expect(store.getItem("tzs-left-tables")).toBeNull();
  });

  it("survives broken or blocked storage, and a wrong shape", () => {
    const broken = { getItem: () => "{not json", setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(leftTableFor(broken, "t1")).toBeNull();
    expect(() => rememberLeftTable(broken, "t1", left)).not.toThrow();
    expect(() => forgetLeftTable(broken, "t1")).not.toThrow();
    expect(leftTableFor(null, "t1")).toBeNull();
    const wrongShape = { ...memoryStore(), getItem: () => JSON.stringify({ t1: { businessId: 1 } }) };
    expect(leftTableFor(wrongShape, "t1")).toBeNull();
  });
});

describe("the tab's storage", () => {
  it("survives broken or blocked storage: the tab then behaves like a fresh entry", () => {
    const broken = { getItem: () => "{not json", setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(loadVisit(broken)).toBeNull();
    expect(() => saveVisit(broken, { tableId: "t1", visitId: "v1" })).not.toThrow();
    expect(() => forgetVisit(broken)).not.toThrow();
    expect(loadVisit(null)).toBeNull();
    const wrongShape = { ...memoryStore(), getItem: () => JSON.stringify({ tableId: 1 }) };
    expect(loadVisit(wrongShape)).toBeNull();
  });

  it("keeps the 'your visit has ended' note for the restaurant's menu until it is closed", () => {
    const store = memoryStore();
    saveLeftNote(store, { tableNumber: "4", businessId: "biz-a" });
    expect(loadLeftNote(store)).toEqual({ tableNumber: "4", businessId: "biz-a" });
    forgetLeftNote(store);
    expect(loadLeftNote(store)).toBeNull();
  });

  it("shows the note only on the menu of the restaurant whose table the tab left (review of #170)", () => {
    const note = { tableNumber: "4", businessId: "biz-a" };
    expect(leftNoteFor(note, "biz-a")).toEqual(note);
    expect(leftNoteFor(note, "biz-b")).toBeNull(); // the same tab opening another restaurant's menu later
    expect(leftNoteFor(null, "biz-a")).toBeNull();
    // a note saved before it carried the restaurant is not shown anywhere
    const store = memoryStore();
    store.setItem("tzs-visit-ended", JSON.stringify({ tableNumber: "4" }));
    expect(loadLeftNote(store)).toBeNull();
  });

  it("sends the tab to the restaurant's menu", () => {
    expect(restaurantMenuPath("22222222-0000-0000-0000-00000000000a")).toBe("/menu/22222222-0000-0000-0000-00000000000a");
  });
});
