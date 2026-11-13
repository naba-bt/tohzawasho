// EMVCo merchant-presented QR (Bhutan NQR) helpers.

function crc16(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function parseTlv(payload: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let i = 0;
  while (i < payload.length) {
    const tag = payload.slice(i, i + 2);
    const len = Number(payload.slice(i + 2, i + 4));
    if (!/^\d{2}$/.test(tag) || !Number.isInteger(len)) {
      throw new Error("Invalid QR payload");
    }
    const value = payload.slice(i + 4, i + 4 + len);
    if (value.length !== len) throw new Error("Invalid QR payload");
    out.push([tag, value]);
    i += 4 + len;
  }
  return out;
}

const tlv = (tag: string, value: string) =>
  `${tag}${String(value.length).padStart(2, "0")}${value}`;

/**
 * Turns a static merchant QR payload into a dynamic one carrying `amount`
 * (tag 54), with the CRC (tag 63) recomputed.
 */
export function buildDynamicQr(staticPayload: string, amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Amount must be greater than 0");
  }
  const fields = parseTlv(staticPayload).filter(
    ([tag]) => tag !== "63" && tag !== "54",
  );
  const result: Array<[string, string]> = [];
  for (const [tag, value] of fields) {
    if (tag === "01") result.push([tag, "12"]);
    else result.push([tag, value]);
  }
  // Tags must stay in ascending order; 54 goes after 53 and before 58.
  const idx = result.findIndex(([tag]) => Number(tag) > 54);
  const amountField: [string, string] = ["54", amount.toFixed(2)];
  if (idx === -1) result.push(amountField);
  else result.splice(idx, 0, amountField);

  const body = result.map(([t, v]) => tlv(t, v)).join("") + "6304";
  return body + crc16(body);
}

export interface StaticNqrInfo {
  merchantName: string;
  city: string;
}

/**
 * Validates a merchant QR payload (EMVCo format, CRC, Bhutan country code) and
 * returns the merchant's display details. Throws with a readable message.
 */
export function parseMerchantNqr(payload: string): StaticNqrInfo {
  const text = payload.trim();
  let fields: Array<[string, string]>;
  try {
    fields = parseTlv(text);
  } catch {
    throw new Error("This is not a valid payment QR");
  }
  const get = (tag: string) => fields.find(([t]) => t === tag)?.[1];
  if (get("00") !== "01" || !text.slice(-8).startsWith("6304")) {
    throw new Error("This is not a valid payment QR");
  }
  if (crc16(text.slice(0, -4)) !== text.slice(-4).toUpperCase()) {
    throw new Error("This payment QR is damaged or has been altered");
  }
  if (get("58") !== "BT") {
    throw new Error("Only Bhutan payment QR codes are supported");
  }
  const hasAccount = fields.some(([t]) => Number(t) >= 2 && Number(t) <= 51);
  if (!hasAccount) throw new Error("This QR has no account details");
  return {
    merchantName: (get("59") ?? "").trim(),
    city: (get("60") ?? "").trim(),
  };
}

export { crc16 };
