import { describe, expect, it } from "vitest";
import { isPageStuck, OVERLAY_SELECTOR } from "@/lib/ui/stuck-page";

describe("isPageStuck", () => {
  it("is stuck when clicks are off and nothing is open", () => {
    expect(isPageStuck({ bodyPointerEvents: "none", openOverlays: 0 })).toBe(true);
  });

  it("is not stuck while a dialog or menu is open (it owns the lock)", () => {
    expect(isPageStuck({ bodyPointerEvents: "none", openOverlays: 1 })).toBe(false);
    expect(isPageStuck({ bodyPointerEvents: "none", openOverlays: 3 })).toBe(false);
  });

  it("is not stuck when clicks are on", () => {
    expect(isPageStuck({ bodyPointerEvents: "", openOverlays: 0 })).toBe(false);
    expect(isPageStuck({ bodyPointerEvents: "auto", openOverlays: 0 })).toBe(false);
  });

  it("looks for dialogs, alert dialogs, menus and listboxes", () => {
    for (const role of ["dialog", "alertdialog", "menu", "listbox"]) expect(OVERLAY_SELECTOR).toContain(`[role="${role}"]`);
  });
});
