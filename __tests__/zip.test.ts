import { describe, expect, it } from "vitest";
import { buildZip, crc32, dataUrlToBytes } from "@/lib/utils/zip";

describe("zip writer", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("writes a readable archive: entries, names, sizes, checksums and contents", () => {
    const files = [
      { name: "T1-menu-qr-card.png", data: new Uint8Array([1, 2, 3, 4, 5]) },
      { name: "Table é.png", data: new TextEncoder().encode("hello") },
    ];
    const zip = buildZip(files, new Date(2026, 11, 1, 10, 30, 0));
    const view = new DataView(zip);
    const bytes = new Uint8Array(zip);

    // End of central directory: the last 22 bytes
    const end = zip.byteLength - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    let pos = view.getUint32(end + 16, true);

    files.forEach((file) => {
      expect(view.getUint32(pos, true)).toBe(0x02014b50);
      expect(view.getUint32(pos + 16, true)).toBe(crc32(file.data));
      expect(view.getUint32(pos + 24, true)).toBe(file.data.length);
      const nameLength = view.getUint16(pos + 28, true);
      const name = new TextDecoder().decode(bytes.slice(pos + 46, pos + 46 + nameLength));
      expect(name).toBe(file.name);
      // The local header it points at holds the same name, followed by the file's bytes
      const local = view.getUint32(pos + 42, true);
      expect(view.getUint32(local, true)).toBe(0x04034b50);
      const dataStart = local + 30 + view.getUint16(local + 26, true);
      expect(Array.from(bytes.slice(dataStart, dataStart + file.data.length))).toEqual(Array.from(file.data));
      pos += 46 + nameLength;
    });
  });

  it("reads the bytes of a data URL", () => {
    expect(Array.from(dataUrlToBytes("data:image/png;base64,AQIDBA=="))).toEqual([1, 2, 3, 4]);
  });
});
