import type { Vault } from "obsidian";

/**
 * Files for the share sheet, which needs a real one in the vault to copy. Each goes in a folder of
 * its own, named by the time, because another app may still be reading an earlier one.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

type ShareVault = Pick<Vault, "configDir" | "adapter">;

/**
 * Where shares go. Built here, not passed in, because deleteOldShares deletes folders: it must
 * never look anywhere but in Zite's own.
 */
const shareParent = (vault: ShareVault) => `${vault.configDir}/plugins/zite/export`;

/** Makes a folder for one file to share. */
export async function newShareFolder(vault: ShareVault): Promise<string> {
  const folder = `${shareParent(vault)}/${Date.now()}`;
  await vault.adapter.mkdir(folder);
  return folder;
}

/** Deletes what was shared over a day ago. One that can't be deleted is left for the next start. */
export async function deleteOldShares(vault: ShareVault): Promise<void> {
  const { adapter } = vault;
  const parent = shareParent(vault);
  if (!(await adapter.exists(parent))) return;
  for (const folder of (await adapter.list(parent)).folders) {
    // Only names that newShareFolder gives: Date.now() has 13 digits until the year 2286.
    const time = /^\d{13}$/.exec(folder.slice(parent.length + 1))?.[0];
    if (!folder.startsWith(`${parent}/`) || !time || Number(time) >= Date.now() - DAY_MS) continue;
    await adapter.rmdir(folder, true).catch((e) => console.warn(`Zite: couldn't delete ${folder}`, e));
  }
}
