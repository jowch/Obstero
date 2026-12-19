import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type RenderedLink,
  footnoteGroups,
  groupsInLines,
  indexCitations,
  lineStarts,
  matchRenderedLinks,
  parseItemUri,
} from "../src/citations.ts";

const uri = (key: string) => `zotero://select/library/items/${key}`;
/** A link whose text is the item key's first letter, so tests can read keys from text. */
const link = (key: string) => `[${key[0]}](${uri(key)})`;
const [A, B, C] = ["AAAAAAAA", "BBBBBBBB", "CCCCCCCC"];
const D = "DDDDDDDD";

/**
 * Matches text's groups against rendered citation links, each written "K" (item K, text "K") or
 * "K:text", with a leading "|" when other text separates it from the previous link. Results read
 * as group letters, then the matched positions.
 */
function match(text: string, rendered: string[]): string[] {
  const links: RenderedLink[] = rendered.map((r, i) => {
    const [k, t] = r.replace(/^\|/, "").split(":");
    return { item: parseItemUri(uri(k.repeat(8)))!, text: t ?? k, joined: i > 0 && !r.startsWith("|") };
  });
  return matchRenderedLinks(indexCitations(text).groups, links).map(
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
  assert.deepEqual(match(text, ["A", "B", "|C", "|A"]), ["AB:0,1", "C:2", "A:3"]);
});

test("a rendered link the parser did not read stays a link", () => {
  // Such as a reference-style link.
  const text = `${link(A)} see [x][1] then ${link(B)} ${link(A)}.\n\n[1]: ${uri(C)}`;
  assert.deepEqual(match(text, ["A", "|C:x", "|B", "A"]), ["A:0", "BA:2,3"]);
});

test("an unread link to the same item does not take a group's first link", () => {
  const text = `see [x][1] and ${link(A)} ${link(B)}\n\n[1]: ${uri(A)}`;
  assert.deepEqual(match(text, ["A:x", "|A", "B"]), ["AB:1,2"]);
});

test("link text decides between an unread link and a parsed one to the same item", () => {
  const text = `${link(A)} and [x][1]\n\n[1]: ${uri(A)}`;
  assert.deepEqual(match(text, ["A", "|A:x"]), ["A:0"]);
  const after = `[x][1] and ${link(A)}\n\n[1]: ${uri(A)}`;
  assert.deepEqual(match(after, ["A:x", "|A"]), ["A:1"]);
});

test("a group with a link that did not render stays as links", () => {
  const text = `${link(A)} ${link(B)} and ${link(C)}`;
  assert.deepEqual(match(text, ["A", "|C"]), ["C:1"]);
});

test("a parsed link that did not render does not take a later group's link", () => {
  // A link in inline math is parsed, but renders as math.
  const text = `$${link(A)}$ then ${link(A)} ${link(B)}`;
  assert.deepEqual(match(text, ["A", "B"]), ["AB:0,1"]);
});

test("nothing matches when no citation links rendered", () => {
  assert.deepEqual(match(link(A), []), []);
  assert.deepEqual(match("no citations", []), []);
});

test("links in code are not expected", () => {
  const text = "`" + link(A) + "` " + link(B);
  assert.deepEqual(match(text, ["B"]), ["B:0"]);
});

test("items in group libraries are told apart from the personal library", () => {
  const G = "[S](zotero://select/groups/42/items/AAAAAAAA)";
  const { groups } = indexCitations(`${G} ${link(A)}`);
  const personal = { item: parseItemUri(uri(A))!, text: "A", joined: true };
  const group = { item: parseItemUri("zotero://select/groups/42/items/AAAAAAAA")!, text: "S", joined: true };
  const got = matchRenderedLinks(groups, [personal, group, personal]);
  assert.deepEqual(got.map((g) => g.positions), [[1, 2]]);
});

test("one group beats two groups with the same links", () => {
  const text = `Body ${link(A)} and ${link(B)}. Then ${link(A)} ${link(B)}.`;
  const { groups } = indexCitations(text);
  const ab = { item: parseItemUri(uri(A))!, text: "A", joined: false };
  const bb = { item: parseItemUri(uri(B))!, text: "B", joined: true };
  const got = matchRenderedLinks(groups, [ab, bb]);
  assert.deepEqual(got.map((g) => g.group.links.length), [2]);
});

test("footnoteGroups keeps groups in footnote definitions", () => {
  const text = [
    `Body ${link(A)}[^1] and more[^n].`,
    "",
    `[^1]: See ${link(B)} ${link(C)}`,
    `    continued ${link(D)}`,
    "",
    `  still the footnote ${link(A)}`,
    "",
    `After ${link(C)}`,
    `[^n]: ${link(D)}`,
  ].join("\n");
  const { groups } = indexCitations(text);
  const keys = footnoteGroups(groups, text).map((g) => g.links.map((l) => l.item.key[0]).join(""));
  assert.deepEqual(keys, ["BC", "D", "A", "D"]);
});

test("a group only matches links that render side by side", () => {
  // A group AB elsewhere must not take two separate citations of A and B.
  const text = `${link(A)} ${link(B)}. Later ${link(A)}, and ${link(B)}.`;
  assert.deepEqual(match(text, ["A", "|B"]), ["A:0", "B:1"]);
  assert.deepEqual(match(text, ["A", "B"]), ["AB:0,1"]);
});

test("footnoteGroups keeps groups in inline footnotes", () => {
  const text = `Claim ${link(A)}.^[See ${link(B)} ${link(C)}.] More ${link(D)}.`;
  const { groups } = indexCitations(text);
  const keys = footnoteGroups(groups, text).map((g) => g.links.map((l) => l.item.key[0]).join(""));
  assert.deepEqual(keys, ["BC"]);
});

test("matching more links wins over matching text", () => {
  const groups = indexCitations(`[x](${uri(B)}) and [x](${uri(B)}) and [y](${uri(A)})`).groups;
  const r = (k: string, joined: boolean) => ({ item: parseItemUri(uri(k))!, text: "y", joined });
  const got = matchRenderedLinks(groups, [r(A, false), r(B, true), r(B, false), r(B, false)]);
  assert.equal(got.flatMap((g) => g.positions).length, 2);
});

test("footnoteGroups finds definitions in blockquotes", () => {
  const text = `Claim[^1] ${link(A)}\n\n> [^1]: See ${link(B)}\n> more ${link(C)}`;
  const { groups } = indexCitations(text);
  const keys = footnoteGroups(groups, text).map((g) => g.links.map((l) => l.item.key[0]).join(""));
  assert.deepEqual(keys, ["B", "C"]);
});
