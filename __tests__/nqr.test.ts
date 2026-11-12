import { describe, expect, it } from "vitest";
import { buildDynamicQr, crc16 } from "@/lib/utils/nqr";
import { STATIC_NQR_PAYLOAD } from "@/lib/constants/payment-qr";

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

  it("rejects non-positive amounts", () => {
    expect(() => buildDynamicQr(STATIC_NQR_PAYLOAD, 0)).toThrow();
  });
});
