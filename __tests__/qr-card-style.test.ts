import { describe, expect, it } from "vitest";
import {
  DEFAULT_QR_CARD_STYLE,
  contrast,
  derivePalette,
  ensureContrast,
  isDefaultStyle,
  mix,
  normalizeHex,
  readableOn,
  sanitizeQrCardStyle,
  styleWarnings,
  toTitleCase,
} from "@/lib/qr-card/style";

describe("QR card style: what may be saved", () => {
  it("gives the standard card for anything that is not a style", () => {
    for (const bad of [null, undefined, 5, "red", [], {}]) {
      expect(sanitizeQrCardStyle(bad)).toEqual(DEFAULT_QR_CARD_STYLE);
    }
  });

  it("keeps good fields and tidies colours", () => {
    const s = sanitizeQrCardStyle({ background: "#fff8f0", accent: "2f7d5b", text: "#000", titleFont: "playfair-display", textFont: "lora", border: "double", nameCase: "title" });
    expect(s).toEqual({
      background: "#FFF8F0",
      accent: "#2F7D5B",
      text: "#000000",
      titleFont: "playfair-display",
      textFont: "lora",
      border: "double",
      nameCase: "title",
    });
  });

  it("falls back field by field, so one bad value does not lose the rest", () => {
    const s = sanitizeQrCardStyle({
      background: "javascript:alert(1)",
      accent: "#2F6FA8",
      text: "<script>",
      titleFont: "comic-sans",
      textFont: "bebas-neue",
      border: "fret",
      nameCase: "shout",
    });
    expect(s.background).toBe(DEFAULT_QR_CARD_STYLE.background);
    expect(s.accent).toBe("#2F6FA8");
    expect(s.text).toBeNull();
    expect(s.titleFont).toBeNull();
    expect(s.textFont).toBeNull(); // Bebas Neue is for titles only, not small text
    expect(s.border).toBe("fret");
    expect(s.nameCase).toBe(DEFAULT_QR_CARD_STYLE.nameCase);
  });

  it("never lets an object through as a colour", () => {
    const s = sanitizeQrCardStyle({ background: { toString: () => "#000000" }, accent: ["#000000"] });
    expect(s.background).toBe(DEFAULT_QR_CARD_STYLE.background);
    expect(s.accent).toBe(DEFAULT_QR_CARD_STYLE.accent);
  });

  it("allows a card with no border", () => {
    expect(sanitizeQrCardStyle({ border: "none" }).border).toBe("none");
  });

  it("knows the standard card", () => {
    expect(isDefaultStyle(DEFAULT_QR_CARD_STYLE)).toBe(true);
    expect(isDefaultStyle({ ...DEFAULT_QR_CARD_STYLE, border: "double" })).toBe(false);
  });
});

describe("QR card style: colours", () => {
  it("normalises hex codes", () => {
    expect(normalizeHex("#abc")).toBe("#AABBCC");
    expect(normalizeHex("c97f4f")).toBe("#C97F4F");
    expect(normalizeHex("#12345")).toBeNull();
    expect(normalizeHex("zzzzzz")).toBeNull();
  });

  it("picks black text on light backgrounds and white on dark ones", () => {
    expect(readableOn("#FFFFFF")).toBe("#0F0F0F");
    expect(readableOn("#FFF8F0")).toBe("#0F0F0F");
    expect(readableOn("#1F1D1B")).toBe("#FFFFFF");
  });

  it("measures contrast", () => {
    expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 0);
    expect(contrast("#777777", "#777777")).toBeCloseTo(1, 5);
  });

  it("nudges a colour until it can be read", () => {
    const fixed = ensureContrast("#DDDDDD", "#FFFFFF", 3);
    expect(contrast(fixed, "#FFFFFF")).toBeGreaterThanOrEqual(3);
    expect(ensureContrast("#000000", "#FFFFFF", 3)).toBe("#000000");
  });

  it("makes the icon wash a lighter tint of the accent over the background", () => {
    const p = derivePalette({ ...DEFAULT_QR_CARD_STYLE, accent: "#2F6FA8" });
    expect(p.wash).toBe(mix("#FFFFFF", "#2F6FA8", 0.16));
    expect(contrast(p.iconLine, p.wash)).toBeGreaterThanOrEqual(3);
  });

  it("keeps the step numbers white on the copper accent, and dark only on a very light accent", () => {
    expect(derivePalette(DEFAULT_QR_CARD_STYLE).badgeText).toBe("#FFFFFF");
    expect(derivePalette({ ...DEFAULT_QR_CARD_STYLE, accent: "#2F6FA8" }).badgeText).toBe("#FFFFFF");
    expect(derivePalette({ ...DEFAULT_QR_CARD_STYLE, accent: "#F2E7A0" }).badgeText).toBe("#0F0F0F");
  });

  it("uses the chosen text colour, or an automatic one", () => {
    expect(derivePalette(DEFAULT_QR_CARD_STYLE).ink).toBe("#0F0F0F");
    expect(derivePalette({ ...DEFAULT_QR_CARD_STYLE, text: "#1E3A5F" }).ink).toBe("#1E3A5F");
    expect(derivePalette({ ...DEFAULT_QR_CARD_STYLE, background: "#1F1D1B" }).ink).toBe("#FFFFFF");
  });

  it("warns in plain words about hard-to-read choices", () => {
    expect(styleWarnings(DEFAULT_QR_CARD_STYLE)).toEqual([]);
    expect(styleWarnings({ ...DEFAULT_QR_CARD_STYLE, text: "#EEEEEE" }).join(" ")).toMatch(/hard to read/);
    expect(styleWarnings({ ...DEFAULT_QR_CARD_STYLE, accent: "#F8F8F8" }).join(" ")).toMatch(/faint/);
  });
});

describe("QR card style: the name", () => {
  it("makes title case", () => {
    expect(toTitleCase("THE OLD FACTORY")).toBe("The Old Factory");
    expect(toTitleCase("cafe de-paro (thimphu)")).toBe("Cafe De-Paro (Thimphu)");
  });
});
