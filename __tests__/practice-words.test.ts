import { describe, expect, it } from "vitest";
import { practiceProgress, practiceStatusWords } from "@/lib/utils/practice";

describe("the practice card's words", () => {
  it("uses the same words as the screens", () => {
    expect(practiceStatusWords("pending")).toBe("Waiting");
    expect(practiceStatusWords("preparing")).toBe("Being made");
    expect(practiceStatusWords("ready")).toBe("Ready to serve");
    expect(practiceStatusWords("served")).toBe("Served");
    expect(practiceStatusWords("something-new")).toBe("something-new");
  });

  it("says done only when every line has been served", () => {
    expect(practiceProgress({ active: false, lines: [] })).toBe("none");
    expect(practiceProgress({ active: true, lines: [{ status: "served" }, { status: "ready" }] })).toBe("running");
    expect(practiceProgress({ active: true, lines: [{ status: "served" }, { status: "served" }] })).toBe("done");
    // a cancelled line is not something left to do
    expect(practiceProgress({ active: true, lines: [{ status: "served" }, { status: "cancelled" }] })).toBe("done");
    expect(practiceProgress({ active: true, lines: [{ status: "cancelled" }] })).toBe("running");
  });
});
