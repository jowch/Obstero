/**
 * Safari keeps a page's custom clipboard types (such as Google Docs' slice) in one macOS
 * pasteboard entry, com.apple.WebKit.custom-pasteboard-data, and hands them only to pages of
 * the origin that wrote them. Obsidian runs on Chromium, which writes its own entry that Safari
 * ignores, so for Safari we add WebKit's entry ourselves, as written by Docs in Safari
 * (captured December 2026):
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
    const latin1 = !/[^\u0000-\u00ff]/.test(s);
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

const ADD_TYPE_SCRIPT = `
ObjC.import("AppKit");
function run(argv) {
  const data = $.NSData.dataWithContentsOfFile(argv[0]);
  const board = $.NSPasteboard.generalPasteboard;
  board.addTypesOwner([argv[1]], $());
  return board.setDataForType(data, argv[1]) ? "ok" : "failed";
}`;

/**
 * Adds a type to the macOS clipboard without clearing what is there, through the system's
 * JavaScript for Automation. Resolves false if it couldn't.
 */
export async function addMacPasteboardType(type: string, bytes: Uint8Array): Promise<boolean> {
  const { execFile } = await import("child_process");
  const { mkdtemp, rm, writeFile } = await import("fs/promises");
  const { tmpdir } = await import("os");
  const { join } = await import("path");
  const dir = await mkdtemp(join(tmpdir(), "zotsidian-"));
  const file = join(dir, "clip.bin");
  try {
    await writeFile(file, bytes);
    const out = await new Promise<string>((resolve) =>
      execFile("osascript", ["-l", "JavaScript", "-e", ADD_TYPE_SCRIPT, file, type], { timeout: 5000 }, (err, stdout) =>
        resolve(err ? "" : String(stdout).trim()),
      ),
    );
    return out === "ok";
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
