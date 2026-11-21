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

  it("says done once every line is ready, since the practice table cannot be served from the Tables list", () => {
    expect(practiceProgress({ active: false, lines: [] })).toBe("none");
    expect(practiceProgress({ active: true, lines: [{ status: "ready" }, { status: "preparing" }] })).toBe("running");
    expect(practiceProgress({ active: true, lines: [{ status: "ready" }, { status: "ready" }] })).toBe("done");
    expect(practiceProgress({ active: true, lines: [{ status: "served" }, { status: "ready" }] })).toBe("done");
    // a cancelled line is not something left to do
    expect(practiceProgress({ active: true, lines: [{ status: "ready" }, { status: "cancelled" }] })).toBe("done");
    expect(practiceProgress({ active: true, lines: [{ status: "cancelled" }] })).toBe("running");
  });
});
