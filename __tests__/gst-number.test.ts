import { describe, expect, it } from "vitest";
import { GST_NUMBER_MAX_LENGTH, normalizeGstNumber } from "@/lib/billing/gst-number";

describe("normalizeGstNumber", () => {
  it("treats an empty or missing field as no GST No", () => {
    for (const blank of ["", "   ", "\t\n", null, undefined]) {
      expect(normalizeGstNumber(blank), JSON.stringify(blank)).toEqual({ ok: true, value: null });
    }
  });

  it("keeps a number as typed, with the spaces tidied", () => {
    expect(normalizeGstNumber("GST-12345/A")).toEqual({ ok: true, value: "GST-12345/A" });
    expect(normalizeGstNumber("  BT 123.456  789 ")).toEqual({ ok: true, value: "BT 123.456 789" });
    expect(normalizeGstNumber("0012345")).toEqual({ ok: true, value: "0012345" });
  });

  it("refuses anything that does not belong in a number", () => {
    for (const bad of ["<script>", "12345; DROP", "GST#1", "ab\u0000cd", "-12345", "ग्स्ट123", "a_b"]) {
      expect(normalizeGstNumber(bad), bad).toMatchObject({ ok: false });
    }
  });

  it("allows exactly the maximum length and refuses one more", () => {
    expect(normalizeGstNumber("A".repeat(GST_NUMBER_MAX_LENGTH))).toMatchObject({ ok: true });
    expect(normalizeGstNumber("A".repeat(GST_NUMBER_MAX_LENGTH + 1))).toMatchObject({ ok: false });
  });
});
