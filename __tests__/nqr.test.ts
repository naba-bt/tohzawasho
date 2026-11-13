import { describe, expect, it } from "vitest";
import { buildDynamicQr, crc16, parseMerchantNqr } from "@/lib/utils/nqr";

const STATIC_NQR_PAYLOAD =
  "000201010211091694009400084887895204000053030645802BT5918HEMANTH  LEPCHA   6006Thimpu62280208177733260812mBoBCustomer63040554";

describe("nqr", () => {
  it("reproduces the CRC of the original static QR", () => {
    const body = STATIC_NQR_PAYLOAD.slice(0, -4);
    expect(crc16(body)).toBe(STATIC_NQR_PAYLOAD.slice(-4));
  });

  it("builds a dynamic QR with amount and a valid CRC", () => {
    const qr = buildDynamicQr(STATIC_NQR_PAYLOAD, 350);
    expect(qr).toContain("010212");
    expect(qr).toContain("53030645406350.005802BT");
    expect(crc16(qr.slice(0, -4))).toBe(qr.slice(-4));
  });

  it.each([
    ["BNB", "000201010211091694009401107108315204999953030645802BT5915HEMANTH LEPCHA 6019THIMPHU-HEAD OFFICE62120208177733266304DD1F"],
    ["BDB", "000201010211091694009404742647225204888853030645802BT5919MR. HEMANTH LEPCHA 6012THIMPHU MAIN6212020817773326630459DB"],
    ["DK", "000201010211091694009405839059805204599953030645802BT5914Hemanth Lepcha6007Thimphu62530211975177733260520202611130932199070970810DKCustomer63040C1D"],
  ])("handles %s static QRs", (_bank, payload) => {
    expect(crc16(payload.slice(0, -4))).toBe(payload.slice(-4));
    const qr = buildDynamicQr(payload, 125.5);
    expect(qr).toContain("010212");
    expect(qr).toContain("5406125.50");
    expect(crc16(qr.slice(0, -4))).toBe(qr.slice(-4));
  });

  it("rejects non-positive amounts", () => {
    expect(() => buildDynamicQr(STATIC_NQR_PAYLOAD, 0)).toThrow();
  });

  it("parses merchant details and rejects bad payloads", () => {
    expect(parseMerchantNqr(STATIC_NQR_PAYLOAD)).toEqual({
      merchantName: "HEMANTH  LEPCHA",
      city: "Thimpu",
    });
    expect(() => parseMerchantNqr("hello")).toThrow();
    expect(() =>
      parseMerchantNqr(STATIC_NQR_PAYLOAD.slice(0, -4) + "0000"),
    ).toThrow(/altered/);
  });
});
