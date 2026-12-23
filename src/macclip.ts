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
  const started = Date.now();
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const { entries, text } = JSON.parse($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding).js);
  const added = entries.map(([t, data]) => [t, $.NSData.alloc.initWithBase64EncodedStringOptions(data, 0)]);
  const names = added.map(([t]) => t);
  const board = $.NSPasteboard.generalPasteboard;
  const isOurCopy = () => {
    const current = board.stringForType("public.utf8-plain-text");
    return ObjC.deepUnwrap(board.types).includes("org.chromium.web-custom-data") && !current.isNil() && current.js === text;
  };
  // Obsidian's copy goes through its main process, so it can land after this script starts: wait up
  // to 2 s for it. If it never shows, something else was copied since: leave that alone.
  let waits = 0;
  const seen = [];
  const look = () => {
    const t = board.stringForType("public.utf8-plain-text");
    seen.push([Date.now() - started, board.changeCount, ObjC.deepUnwrap(board.types), t.isNil() ? null : t.js.slice(0, 40), t.isNil() ? -1 : t.js.length, text.length]);
  };
  while (!isOurCopy()) {
    look();
    if (++waits > 20) return "changed " + JSON.stringify(seen.slice(0, 3)) + " start " + started + " " + ObjC.deepUnwrap(board.types).join() + " / " + (board.stringForType("public.utf8-plain-text").js || "").slice(0, 60);
    delay(0.1);
  }
  const types = ObjC.deepUnwrap(board.types).filter((t) => !names.includes(t));
  const saved = types.map((t) => [t, board.dataForType(t)]);
  board.clearContents;
  board.declareTypesOwner(types.concat(names), $());
  for (const [t, d] of saved) if (!d.isNil()) board.setDataForType(d, t);
  return added.map(([t, d]) => board.setDataForType(d, t)).every(Boolean) ? "ok " + waits + " start " + started + " " + JSON.stringify(seen.slice(0, 3)) : "failed";
}`;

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
  const spawned = Date.now();
  return new Promise((resolve, reject) => {
    const child = execFile("osascript", ["-l", "JavaScript", "-e", ADD_TYPES_SCRIPT], { timeout: 20000 }, (err, stdout) => {
      const result = String(stdout).trim();
      console.warn("CLIPTIME spawned " + spawned + " done " + Date.now() + " " + result);
      if (err) reject(new Error(err.message));
      else if (result.startsWith("ok")) { console.warn("CLIPWAIT " + result); resolve(); }
      else reject(new Error(`the clipboard step answered "${result}"`));
    });
    child.stdin?.on("error", () => {});
    const encoded = entries.map(([type, bytes]) => [type, Buffer.from(bytes).toString("base64")]);
    child.stdin?.end(JSON.stringify({ entries: encoded, text }));
  });
}
