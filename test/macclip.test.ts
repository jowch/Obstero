import { test } from "node:test";
import assert from "node:assert/strict";
import { DOCS_ORIGIN, addMacPasteboardTypes, encodeFirefoxCustomData, encodeWebKitCustomData } from "../src/macclip.ts";

const SLICE = "application/x-vnd.google-docs-document-slice-clip+wrapped";

/** Bytes of the hex lines from Safari's capture of a Docs copy. */
const hex = (s: string) => Uint8Array.from(s.replace(/\s/g, "").match(/../g)!.map((b) => parseInt(b, 16)));

test("matches the header Safari wrote for a Docs copy: version, origin, count, a null text/plain, the slice", () => {
  const bytes = encodeWebKitCustomData(DOCS_ORIGIN, [["text/plain", null], [SLICE, '{"dih":1}'], ["text/html", "<b>"]]);
  const expected = hex(`
    01000000 17000000 01 68747470733a2f2f646f63732e676f6f676c652e636f6d
    0300000000000000
    0a000000 01 746578742f706c61696e ffffffff
    39000000 01`);
  assert.deepEqual(bytes.slice(0, expected.length), expected);
});

test("Latin-1 strings are one byte a character; others are UTF-16LE; the type order follows", () => {
  const bytes = encodeWebKitCustomData("o", [["a", "é"], ["b", "●"]]);
  assert.deepEqual(
    bytes,
    hex(`
      01000000 01000000 01 6f
      0200000000000000
      01000000 01 61  01000000 01 e9
      01000000 01 62  01000000 00 cf25
      0200000000000000
      01000000 01 61  01000000 01 62`),
  );
});

test("Firefox: each type is a 1, then two strings with big-endian byte lengths in UTF-16LE; a 0 ends it", () => {
  assert.deepEqual(
    encodeFirefoxCustomData([["a", "é●"], ["bc", ""]]),
    hex(`
      00000001 00000002 6100 00000004 e900 cf25
      00000001 00000004 62006300 00000000
      00000000`),
  );
});

test("two copies in a row change the clipboard one after the other, even if the first fails", async () => {
  const finish: ((err: Error | null, stdout: string) => void)[] = [];
  const execFile = ((_file: string, _args: string[], _options: object, done: (typeof finish)[0]) => {
    finish.push(done);
    return {};
  }) as unknown as typeof import("child_process").execFile;
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  const first = addMacPasteboardTypes(execFile, [], "a");
  const second = addMacPasteboardTypes(execFile, [], "b");
  await settled();
  assert.equal(finish.length, 1);
  finish[0](null, "changed\n");
  await assert.rejects(first, /changed/);
  await settled();
  assert.equal(finish.length, 2);
  finish[1](null, "ok\n");
  await second;
});
