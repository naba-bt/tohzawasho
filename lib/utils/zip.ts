// A minimal ZIP writer: files are stored, not compressed. The QR cards are PNG images, which are already
// compressed, so storing them costs nothing and keeps this to one small file with no dependency.
// The whole archive is built in memory and has no ZIP64 support, so it suits up to a few hundred cards (each a few
// hundred KB); the format itself limits it to 65,535 files and 4 GB.

export interface ZipFile {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(d.getFullYear(), 1980);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** The bytes of a ZIP archive holding the files, in order. Names are written as UTF-8. */
export function buildZip(files: ZipFile[], now: Date = new Date()): ArrayBuffer {
  const encoder = new TextEncoder();
  const names = files.map((f) => encoder.encode(f.name));
  const { time, date } = dosDateTime(now);

  const local = files.reduce((n, f, i) => n + 30 + names[i].length + f.data.length, 0);
  const central = files.reduce((n, _f, i) => n + 46 + names[i].length, 0);
  const buffer = new ArrayBuffer(local + central + 22);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const offsets: number[] = [];
  const checksums: number[] = [];
  let pos = 0;
  files.forEach((file, i) => {
    const crc = crc32(file.data);
    checksums.push(crc);
    offsets.push(pos);
    view.setUint32(pos, 0x04034b50, true); // local file header
    view.setUint16(pos + 4, 20, true); // version needed
    view.setUint16(pos + 6, 0x0800, true); // flags: name is UTF-8
    view.setUint16(pos + 8, 0, true); // method: stored
    view.setUint16(pos + 10, time, true);
    view.setUint16(pos + 12, date, true);
    view.setUint32(pos + 14, crc, true);
    view.setUint32(pos + 18, file.data.length, true); // compressed size
    view.setUint32(pos + 22, file.data.length, true); // size
    view.setUint16(pos + 26, names[i].length, true);
    view.setUint16(pos + 28, 0, true); // no extra field
    bytes.set(names[i], pos + 30);
    bytes.set(file.data, pos + 30 + names[i].length);
    pos += 30 + names[i].length + file.data.length;
  });

  const centralStart = pos;
  files.forEach((file, i) => {
    view.setUint32(pos, 0x02014b50, true); // central directory header
    view.setUint16(pos + 4, 20, true); // version made by
    view.setUint16(pos + 6, 20, true); // version needed
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, time, true);
    view.setUint16(pos + 14, date, true);
    view.setUint32(pos + 16, checksums[i], true);
    view.setUint32(pos + 20, file.data.length, true);
    view.setUint32(pos + 24, file.data.length, true);
    view.setUint16(pos + 28, names[i].length, true);
    view.setUint16(pos + 30, 0, true); // extra
    view.setUint16(pos + 32, 0, true); // comment
    view.setUint16(pos + 34, 0, true); // disk
    view.setUint16(pos + 36, 0, true); // internal attributes
    view.setUint32(pos + 38, 0, true); // external attributes
    view.setUint32(pos + 42, offsets[i], true);
    bytes.set(names[i], pos + 46);
    pos += 46 + names[i].length;
  });

  view.setUint32(pos, 0x06054b50, true); // end of central directory
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, files.length, true);
  view.setUint16(pos + 10, files.length, true);
  view.setUint32(pos + 12, pos - centralStart, true);
  view.setUint32(pos + 16, centralStart, true);
  view.setUint16(pos + 20, 0, true);
  return buffer;
}

/** The bytes inside a `data:` URL (base64). */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
