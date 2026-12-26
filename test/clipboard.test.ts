import { test } from "node:test";
import assert from "node:assert/strict";
import { CopyRefusedError, copyTypes } from "../src/clipboard.ts";

test("copyTypes sets every type in the copy event", () => {
  const set: Record<string, string> = {};
  let listener: ((e: unknown) => void) | undefined;
  const doc = {
    addEventListener: (_: string, l: (e: unknown) => void) => (listener = l),
    removeEventListener: () => (listener = undefined),
    execCommand: () => {
      listener?.({ clipboardData: { setData: (t: string, v: string) => (set[t] = v) }, preventDefault() {}, stopPropagation() {} });
      return true;
    },
  };
  copyTypes({ "text/plain": "a", "application/x-custom": "b" }, doc as never);
  assert.deepEqual(set, { "text/plain": "a", "application/x-custom": "b" });
  assert.equal(listener, undefined, "listener removed");
});

test("copyTypes throws when no copy event fired", () => {
  const doc = { addEventListener() {}, removeEventListener() {}, execCommand: () => false };
  assert.throws(() => copyTypes({ "text/plain": "a" }, doc as never), CopyRefusedError);
});
