import { describe, expect, it } from "vitest";
import {
  forgetLeftNote,
  forgetVisit,
  leftNoteFor,
  loadLeftNote,
  loadVisit,
  restaurantMenuPath,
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
