import { describe, expect, it } from "vitest";
import { isValidPrice, MAX_PRICE, parsePriceInput } from "@/lib/utils/price-input";

// What an owner types as a price is checked strictly. parseFloat would have read "12abc" as 12 and "1,200" as 1,
// and a dish would have been saved at the wrong price without a word.

describe("parsePriceInput", () => {
  it("reads plain numbers", () => {
    expect(parsePriceInput("150")).toBe(150);
    expect(parsePriceInput(" 150 ")).toBe(150);
    expect(parsePriceInput("0")).toBe(0);
    expect(parsePriceInput("12.5")).toBe(12.5);
    expect(parsePriceInput("12.50")).toBe(12.5);
  });

  it("reads thousands separators only in the right places", () => {
    expect(parsePriceInput("1,200")).toBe(1200);
    expect(parsePriceInput("12,500.50")).toBe(12500.5);
    expect(parsePriceInput("1,20")).toBeNull();
    expect(parsePriceInput("1,2000")).toBeNull();
    expect(parsePriceInput(",200")).toBeNull();
  });

  it("refuses anything else, so nothing is silently cut short", () => {
    for (const text of ["", "  ", "12abc", "abc", "-50", "+50", "1e3", "1.234", "1..2", "Nu. 150", "15 0", "0x10", "Infinity", "NaN"]) {
      expect(parsePriceInput(text), text).toBeNull();
    }
  });

  it("refuses an absurd amount", () => {
    expect(parsePriceInput(String(MAX_PRICE))).toBe(MAX_PRICE);
    expect(parsePriceInput(String(MAX_PRICE + 1))).toBeNull();
    expect(parsePriceInput("99999999999")).toBeNull();
  });
});

describe("isValidPrice", () => {
  it("accepts a finite number from 0 up to the limit", () => {
    expect(isValidPrice(0)).toBe(true);
    expect(isValidPrice(150.5)).toBe(true);
    expect(isValidPrice(MAX_PRICE)).toBe(true);
  });

  it("refuses everything else", () => {
    for (const value of [-1, -0.01, MAX_PRICE + 1, NaN, Infinity, -Infinity, "150", null, undefined]) {
      expect(isValidPrice(value), String(value)).toBe(false);
    }
  });
});
