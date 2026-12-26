/** Reads the files of an uncompressed ZIP of text, from its directory, as Word does. */
export function unzipText(zip: ArrayBuffer): Record<string, string> {
  const view = new DataView(zip);
  const text = (at: number, length: number) => new TextDecoder().decode(new Uint8Array(zip, at, length));
  const end = zip.byteLength - 22;
  const files: Record<string, string> = {};
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    files[text(at + 46, nameLength)] = text(start, view.getUint32(at + 24, true));
    at += 46 + nameLength;
  }
  return files;
}
