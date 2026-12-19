import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type ItemRef,
  groupsInLines,
  indexCitations,
  lineStarts,
  matchRenderedLinks,
  parseItemUri,
} from "../src/citations.ts";

const uri = (key: string) => `zotero://select/library/items/${key}`;
const link = (key: string) => `[${key}](${uri(key)})`;
const ref = (key: string): ItemRef => parseItemUri(uri(key))!;
const [A, B, C, D] = ["AAAAAAAA", "BBBBBBBB", "CCCCCCCC", "DDDDDDDD"];

/** Positions of each matched group, written as group keys -> rendered positions. */
function match(text: string, rendered: (string | null)[]): string[] {
  const { groups } = indexCitations(text);
  return matchRenderedLinks(groups, rendered.map((k) => (k ? ref(k) : null))).map(
    ({ group, positions }) => `${group.links.map((l) => l.item.key[0]).join("")}:${positions.join(",")}`,
  );
}

test("lineStarts gives the offset of each line", () => {
  assert.deepEqual(lineStarts("ab\n\ncd\n"), [0, 3, 4, 7]);
  assert.deepEqual(lineStarts(""), [0]);
});

test("groupsInLines picks the groups that start in a section", () => {
  const text = `One ${link(A)}\n\nTwo ${link(B)} ${link(C)}\nmore ${link(D)}\n\nEnd`;
  const { groups } = indexCitations(text);
  const lines = lineStarts(text);
  const keys = (gs: typeof groups) => gs.map((g) => g.links.map((l) => l.item.key[0]).join(""));
  assert.deepEqual(keys(groupsInLines(groups, lines, 0, 0)), ["A"]);
  assert.deepEqual(keys(groupsInLines(groups, lines, 2, 3)), ["BC", "D"]);
  assert.deepEqual(keys(groupsInLines(groups, lines, 5, 5)), []);
  // The last section runs to the end of the text.
  assert.deepEqual(keys(groupsInLines(groups, lines, 2, 5)), ["BC", "D"]);
});

test("matches rendered links to groups in order", () => {
  const text = `${link(A)} ${link(B)} and ${link(C)}, then ${link(A)}`;
  assert.deepEqual(match(text, [A, B, C, A]), ["AB:0,1", "C:2", "A:3"]);
});

test("other links in the section are skipped", () => {
  const text = `${link(A)} ${link(B)} see [docs](https://example.com) ${link(C)}`;
  assert.deepEqual(match(text, [A, B, null, C]), ["AB:0,1", "C:3"]);
});

test("a rendered citation link the parser did not read stays a link", () => {
  // Such as a reference-style link, which the parser does not read.
  const text = `${link(A)} see [x][1] then ${link(B)} ${link(A)}.\n\n[1]: ${uri(C)}`;
  assert.deepEqual(match(text, [A, C, B, A]), ["A:0", "BA:2,3"]);
});

test("a group with a link that did not render stays as links", () => {
  const text = `${link(A)} ${link(B)} and ${link(C)}`;
  assert.deepEqual(match(text, [A, C]), ["C:1"]);
});

test("nothing matches when no citation links rendered", () => {
  assert.deepEqual(match(`${link(A)}`, [null]), []);
  assert.deepEqual(match("no citations", [null, null]), []);
});

test("links in code are not expected", () => {
  const text = "`" + link(A) + "` " + link(B);
  assert.deepEqual(match(text, [B]), ["B:0"]);
});

test("group links in groups' libraries", () => {
  const G = "[S](zotero://select/groups/42/items/AAAAAAAA)";
  const { groups } = indexCitations(`${G} ${link(A)}`);
  const got = matchRenderedLinks(groups, [ref(A), parseItemUri("zotero://select/groups/42/items/AAAAAAAA"), ref(A)]);
  // The personal-library A first in the DOM cannot be the group-library link.
  assert.deepEqual(got.map((g) => g.positions), [[1, 2]]);
});
