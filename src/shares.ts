import type { DataAdapter } from "obsidian";

/**
 * Files for the share sheet, which needs a real one in the vault to copy. Each goes in a folder of
 * its own, named by the time, because another app may still be reading an earlier one.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Makes a folder under parent for one file to share. */
export async function newShareFolder(adapter: DataAdapter, parent: string): Promise<string> {
  const folder = `${parent}/${Date.now()}`;
  await adapter.mkdir(folder);
  return folder;
}

/** Deletes what was shared over a day ago. */
export async function deleteOldShares(adapter: DataAdapter, parent: string): Promise<void> {
  if (!(await adapter.exists(parent))) return;
  for (const folder of (await adapter.list(parent)).folders) {
    if (Number(folder.split("/").pop()) < Date.now() - DAY_MS) await adapter.rmdir(folder, true);
  }
}
