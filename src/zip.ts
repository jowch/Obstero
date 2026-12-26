/** A minimal ZIP writer, for .docx files. Files are stored uncompressed, which every ZIP reader accepts. */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

/** Makes a ZIP of text files, given as path → content, in that order. */
export function zipText(files: Record<string, string>): ArrayBuffer {
  const encoder = new TextEncoder();
  const local: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = encoder.encode(path);
    const data = encoder.encode(content);
    const crc = crc32(data);
    // Both headers hold these fields, in this order, from a different position.
    const header = (size: number, signature: number, at: number): DataView => {
      const view = new DataView(new ArrayBuffer(size));
      view.setUint32(0, signature, true);
      view.setUint16(at, 20, true); // version needed: 2.0
      view.setUint16(at + 2, 0x800, true); // names are UTF-8
      view.setUint16(at + 8, 0x21, true); // 1 January 1980, the earliest date there is
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, data.length, true); // compressed size
      view.setUint32(at + 18, data.length, true);
      view.setUint16(at + 22, name.length, true);
      return view;
    };
    const entry = header(46, 0x02014b50, 6);
    entry.setUint16(4, 20, true); // made by version 2.0
    entry.setUint32(42, offset, true);
    directory.push(new Uint8Array(entry.buffer as ArrayBuffer), name);
    local.push(new Uint8Array(header(30, 0x04034b50, 4).buffer as ArrayBuffer), name, data);
    offset += 30 + name.length + data.length;
  }
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
  const count = Object.keys(files).length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);

  const out = new Uint8Array(offset + directorySize + 22);
  let at = 0;
  for (const part of [...local, ...directory, new Uint8Array(end.buffer)]) {
    out.set(part, at);
    at += part.length;
  }
  return out.buffer;
}
