/**
 * On macOS, Safari and Firefox each keep a page's custom clipboard types in a pasteboard entry of
 * their own, and ignore the one Chromium (Obsidian) writes. Zite adds both entries after its copy.
 *
 * Safari keeps a page's custom clipboard types (such as Google Docs' slice) in one macOS
 * pasteboard entry, com.apple.WebKit.custom-pasteboard-data, and hands them only to pages of
 * the origin that wrote them. This is the entry as written by Docs in Safari (captured December
 * 2026):
 *
 *   u32 version (1), string origin,
 *   u64 count, then count × (string type, string value or null),
 *   u64 count, then count × string type (the order types were set in).
 *
 * Integers are little-endian. A string is u32 length, a u8 flag (1: Latin-1 bytes follow,
 * 0: UTF-16LE), then the characters; a null string is length 0xFFFFFFFF alone.
 */

export const WEBKIT_CUSTOM_TYPE = "com.apple.WebKit.custom-pasteboard-data";
export const DOCS_ORIGIN = "https://docs.google.com";

export const FIREFOX_CUSTOM_TYPE = "org.mozilla.custom-clipdata";

/** Every character fits in one byte (U+0000 to U+00FF). */
function isLatin1(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xff) return false;
  return true;
}

export function encodeWebKitCustomData(origin: string, data: [string, string | null][]): Uint8Array {
  const parts: number[] = [];
  const u32 = (n: number) => parts.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  const u64 = (n: number) => {
    u32(n);
    u32(0);
  };
  const str = (s: string | null) => {
    if (s === null) return u32(0xffffffff);
    u32(s.length);
    const latin1 = isLatin1(s);
    parts.push(latin1 ? 1 : 0);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (latin1) parts.push(c);
      else parts.push(c & 0xff, c >>> 8);
    }
  };
  u32(1);
  str(origin);
  u64(data.length);
  for (const [type, value] of data) {
    str(type);
    str(value);
  }
  u64(data.length);
  for (const [type] of data) str(type);
  return Uint8Array.from(parts);
}

/**
 * Firefox's entry, from DataTransfer.cpp in its source: for each type, u32 1, u32 byte length and
 * the type, u32 byte length and the value; then u32 0. Integers are big-endian, strings UTF-16LE.
 * Unlike Safari's, it holds only types Firefox doesn't know (so not text or HTML), and no origin.
 */
export function encodeFirefoxCustomData(data: [string, string][]): Uint8Array {
  const size = data.reduce((n, [type, value]) => n + 12 + 2 * (type.length + value.length), 4);
  const view = new DataView(new ArrayBuffer(size));
  let at = 0;
  const u32 = (n: number) => {
    view.setUint32(at, n);
    at += 4;
  };
  const str = (s: string) => {
    u32(s.length * 2);
    for (let i = 0; i < s.length; i++, at += 2) view.setUint16(at, s.charCodeAt(i), true);
  };
  for (const [type, value] of data) {
    u32(1);
    str(type);
    str(value);
  }
  u32(0);
  return new Uint8Array(view.buffer);
}

// A process can only add to a pasteboard it owns, and Chromium (Obsidian) wrote this one. So
// take ownership: save every type's data, clear, declare them plus the new types, and set
// them all again, byte for byte. The input comes on stdin as JSON: {entries: [type, base64][], text}.
const ADD_TYPES_SCRIPT = `
ObjC.import("AppKit");
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const { entries, text } = JSON.parse($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding).js);
  const added = entries.map(([t, data]) => [t, $.NSData.alloc.initWithBase64EncodedStringOptions(data, 0)]);
  const names = added.map(([t]) => t);
  const board = $.NSPasteboard.generalPasteboard;
  // Every type's data, or null unless the clipboard holds all of our copy and didn't change meanwhile.
  const readCopy = () => {
    const count = board.changeCount;
    // No types at all for a moment while the clipboard is being rewritten.
    const types = ObjC.deepUnwrap(board.types) || [];
    const current = board.stringForType("public.utf8-plain-text");
    if (!types.includes("org.chromium.web-custom-data") || current.isNil() || current.js !== text) return null;
    const data = types.filter((t) => !names.includes(t)).map((t) => [t, board.dataForType(t)]);
    return board.changeCount === count ? data : null;
  };
  // Obsidian hands its copy to macOS on its own time, and in steps: Chromium writes its custom data
  // after the text and HTML (WritePortableAndPlatformRepresentations in clipboard_mac.mm), so once
  // that is there, so are they. Only org.chromium.source-url comes later; losing it is harmless, as
  // only Chromium's tracking of where a paste came from reads it. Wait for the custom data. If it
  // doesn't come, something else was copied since: leave that alone.
  const deadline = Date.now() + 3000;
  let saved = readCopy();
  while (!saved) {
    if (Date.now() > deadline) return "changed";
    delay(0.05);
    saved = readCopy();
  }
  board.clearContents;
  board.declareTypesOwner(saved.map(([t]) => t).concat(names), $());
  for (const [t, d] of saved) if (!d.isNil()) board.setDataForType(d, t);
  return added.map(([t, d]) => board.setDataForType(d, t)).every(Boolean) ? "ok" : "failed";
}`;

/** The latest run of the script. Two at once could each read what the other is still rewriting. */
let lastRun: Promise<void> = Promise.resolve();

/**
 * Adds types to the macOS clipboard, keeping what is there, through the system's JavaScript
 * for Automation, if the clipboard still holds our copy (its plain text is `text`). Rejects
 * with the reason if it couldn't. `execFile` is Node's, which main.ts loads only on desktop.
 */
export function addMacPasteboardTypes(
  execFile: typeof import("child_process").execFile,
  entries: [type: string, bytes: Uint8Array][],
  text: string,
): Promise<void> {
  const add = () => new Promise<void>((resolve, reject) => {
    const child = execFile("osascript", ["-l", "JavaScript", "-e", ADD_TYPES_SCRIPT], { timeout: 20000 }, (err, stdout) => {
      const result = String(stdout).trim();
      if (err) reject(new Error(err.message));
      else if (result === "ok") resolve();
      else reject(new Error(`the clipboard step answered "${result}"`));
    });
    child.stdin?.on("error", () => {});
    const encoded = entries.map(([type, bytes]) => [type, Buffer.from(bytes).toString("base64")]);
    child.stdin?.end(JSON.stringify({ entries: encoded, text }));
  });
  const run = lastRun.then(add);
  lastRun = run.catch(() => {});
  return run;
}
