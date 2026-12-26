import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteOldShares, newShareFolder } from "../src/shares.ts";

const PARENT = ".obsidian/plugins/zite/export";
const HOUR_MS = 60 * 60 * 1000;

/** A vault whose adapter lists whatever folders it holds, wherever they are. */
function fakeVault(folders: string[]) {
  const adapter = {
    exists: async (path: string) => folders.some((f) => f === path || f.startsWith(`${path}/`)),
    mkdir: async (path: string) => void folders.push(path),
    list: async () => ({ files: [`${PARENT}/1000000000000`], folders: [...folders] }),
    rmdir: async (path: string) => void folders.splice(folders.indexOf(path), 1),
  };
  return { folders, configDir: ".obsidian", adapter: adapter as never };
}

test("deletes only shares over a day old", async () => {
  const recent = `${PARENT}/${Date.now() - 23 * HOUR_MS}`;
  const vault = fakeVault([`${PARENT}/${Date.now() - 25 * HOUR_MS}`, recent]);
  const added = await newShareFolder(vault);
  await deleteOldShares(vault);
  assert.deepEqual(vault.folders, [recent, added]);
});

test("never deletes a folder it didn't make", async () => {
  const old = String(Date.now() - 25 * HOUR_MS);
  const kept = [
    ...["2023", "0x1F", "1e3", "-5", "", "notes", `${old} copy`, `1${old}`].map((name) => `${PARENT}/${name}`),
    `${PARENT}/${old}/inside`,
    `export/${old}`,
    `/export/${old}`,
    old,
  ];
  const vault = fakeVault([...kept]);
  await deleteOldShares(vault);
  assert.deepEqual(vault.folders, kept);
});

test("uses the vault's own configuration folder", async () => {
  assert.match(await newShareFolder({ ...fakeVault([]), configDir: ".config" }), /^\.config\/plugins\/zite\/export\/\d{13}$/);
});

test("carries on past a share it can't delete", async (t) => {
  t.mock.method(console, "warn", () => {});
  const day = 24 * HOUR_MS;
  const [stuck, old] = [2, 3].map((n) => `${PARENT}/${Date.now() - n * day}`);
  const vault = fakeVault([stuck, old]);
  const adapter = vault.adapter as { rmdir: (path: string) => Promise<void> };
  const { rmdir } = adapter;
  adapter.rmdir = (path) => (path === stuck ? Promise.reject(new Error("locked")) : rmdir(path));
  await deleteOldShares(vault);
  assert.deepEqual(vault.folders, [stuck]);
});

test("has nothing to delete before the first share", async () => {
  const adapter = { exists: async () => false, list: () => assert.fail("listed a missing folder") };
  await deleteOldShares({ configDir: ".obsidian", adapter: adapter as never });
});
