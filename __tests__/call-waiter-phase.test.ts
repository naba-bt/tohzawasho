import { describe, expect, it } from "vitest";
import { phase } from "@/components/customer-menu/CallWaiter";

// What the guest's Call waiter button shows for each state of its call. Staff have only Done now: once they press it
// the guest simply gets the plain button back, not "This call has ended" (the waiter has just been to the table).

const ended = (reason: string) => ({ callId: "c", status: "ended" as const, reason });

describe("the guest's call button", () => {
  it("offers a call when there is none", () => {
    expect(phase(null)).toBe("idle");
  });

  it("says the waiter has been called while the call is open", () => {
    expect(phase({ callId: "c", status: "open", reason: null })).toBe("called");
  });

  it("goes back to the plain button after staff press Done, or the guests cancel", () => {
    expect(phase(ended("done"))).toBe("idle");
    expect(phase(ended("guests_cancelled"))).toBe("idle");
  });

  it("says nobody answered when the call ran out of time", () => {
    expect(phase(ended("unanswered"))).toBe("unanswered");
  });

  it("says the call has ended when the table was reset or calls were switched off", () => {
    expect(phase(ended("table_reset"))).toBe("ended");
    expect(phase(ended("switched_off"))).toBe("ended");
  });

  it("still shows On the way for a call answered that way on the previous release", () => {
    expect(phase({ callId: "c", status: "on_the_way", reason: null })).toBe("on_the_way");
  });
});
