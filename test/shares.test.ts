import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteOldShares, newShareFolder } from "../src/shares.ts";

function fakeAdapter(folders: string[]) {
  return {
    folders,
    exists: async (path: string) => folders.some((f) => f === path || f.startsWith(`${path}/`)),
    mkdir: async (path: string) => void folders.push(path),
    list: async () => ({ files: [], folders: [...folders] }),
    rmdir: async (path: string) => void folders.splice(folders.indexOf(path), 1),
  };
}

test("deletes shares over a day old, and nothing else", async () => {
  const hour = 60 * 60 * 1000;
  const recent = `export/${Date.now() - 23 * hour}`;
  const adapter = fakeAdapter([`export/${Date.now() - 25 * hour}`, recent, "export/not-ours"]);
  const added = await newShareFolder(adapter as never, "export");
  await deleteOldShares(adapter as never, "export");
  assert.deepEqual(adapter.folders, [recent, "export/not-ours", added]);
});

test("has nothing to delete before the first share", async () => {
  await deleteOldShares({ ...fakeAdapter([]), list: () => assert.fail("listed a missing folder") } as never, "export");
});
