/**
 * Reads image-annotation crops from Zotero's cache folder. Desktop only: it uses Node's file APIs,
 * which don't exist on mobile, so main.ts loads them behind a Platform.isDesktop check and passes
 * them in.
 */
import { type AnnotationInfo, cacheImagePath } from "./annotations.ts";

/**
 * Zotero's data directory: the setting, with ~ expanded to `home`, or Zotero's default ~/Zotero.
 * `join` is Node's path.join.
 */
export function zoteroDataDir(setting: string, home: string, join: (...parts: string[]) => string): string {
  const dir = setting.trim();
  if (!dir) return join(home, "Zotero");
  return dir === "~" || dir.startsWith("~/") ? join(home, dir.slice(1)) : dir;
}

/**
 * The annotation's rendered crop as a data URL, or null when Zotero has not rendered it on this
 * computer yet (it does when the file's annotations are shown in Zotero).
 */
export async function readCrop(
  dataDir: string,
  a: AnnotationInfo,
  readFile: (path: string) => Promise<Uint8Array>,
  join: (...parts: string[]) => string,
): Promise<string | null> {
  try {
    const bytes = await readFile(join(dataDir, ...cacheImagePath(a.ref.groupId, a.ref.key)));
    return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
  } catch {
    return null;
  }
}
