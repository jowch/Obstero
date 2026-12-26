import { test } from "node:test";
import assert from "node:assert/strict";
import { type DomNode, noteBlocks } from "../src/docsblocks.ts";

/** A tiny DOM: el("p", {href}, ...children) and plain strings for text. */
function el(name: string, attrs: Record<string, string> | null, ...kids: (DomNode | string)[]): DomNode {
  const childNodes = kids.map((k) =>
    typeof k === "string" ? { nodeType: 3, nodeName: "#text", textContent: k, childNodes: [] } : k,
  );
  const textContent = childNodes.map((c) => c.textContent).join("");
  return { nodeType: 1, nodeName: name.toUpperCase(), textContent, childNodes, getAttribute: (n) => attrs?.[n] ?? null };
}

/** A block's list without the shared per-level kinds, for comparing. */
const listOf = (b: { list?: { kinds?: unknown } }) => {
  if (!b.list) return undefined;
  const { kinds: _, ...rest } = b.list;
  return rest;
};

const cite = { label: "(Lee, 2019)", code: "ITEM CSL_CITATION {}" };

test("blocks keep headings, inline formatting, links and citations", () => {
  const root = el(
    "div", null,
    el("h2", null, "  Results "),
    el("p", null, "Peptides ", el("strong", null, "form"), " ", el("em", null, "fibrils"), " ZITECITE0X.\n  Then ",
      el("code", null, "x()"), " and ", el("a", { href: "https://example.org" }, "a site"), " and ",
      el("a", { href: "Note.md" }, "a note"), el("br", null), " next line "),
  );
  assert.deepEqual(noteBlocks(root, [cite]), [
    { runs: [{ text: "Results" }], heading: 2 },
    {
      runs: [
        { text: "Peptides " }, { text: "form", bold: true }, { text: " " }, { text: "fibrils", italic: true },
        { text: " " }, cite, { text: ". Then " }, { text: "x()", mono: true }, { text: " and " },
        { text: "a site", link: "https://example.org" }, { text: " and a note\u000bnext line" },
      ],
    },
  ]);
});

test("nested lists continue their top list one level down; each top list is its own group", () => {
  const root = el(
    "div", null,
    el("ul", null, "\n", el("li", null, "one", el("ul", null, el("li", null, "inner"))), el("li", null, el("p", null, "two"))),
    el("ol", null, el("li", null, "first")),
    el("blockquote", null, el("p", null, "quoted")),
    el("pre", null, el("code", null, "a  b\n\nc\n")),
  );
  const blocks = noteBlocks(root, []);
  assert.deepEqual(blocks.map((b) => [b.runs.map((r) => (r as { text: string }).text).join(""), listOf(b), b.quote]), [
    ["one", { group: 0, ordered: false, nest: 0 }, undefined],
    ["inner", { group: 0, ordered: false, nest: 1 }, undefined],
    ["two", { group: 0, ordered: false, nest: 0 }, undefined],
    ["first", { group: 1, ordered: true, nest: 0 }, undefined],
    ["quoted", undefined, true],
    ["a  b", undefined, undefined],
    ["", undefined, undefined],
    ["c", undefined, undefined],
  ]);
  assert.equal((blocks[5].runs[0] as { mono: boolean }).mono, true);
});

test("buttons, inputs and empty blocks leave nothing behind", () => {
  const root = el("div", null, el("p", null, " "), el("li", null, el("input", null), "task"), el("button", null, "Copy"));
  const blocks = noteBlocks(root, []);
  assert.deepEqual(blocks.map((b) => [b.runs, listOf(b)]), [[[{ text: "task" }], { group: 0, ordered: false, nest: 0 }]]);
});

test("a list item's later paragraphs are indented under it, not new items", () => {
  const root = el(
    "ol", null,
    el("li", null, el("p", null, "First item"), el("p", null, "More about it"), el("pre", null, "x = 1\n")),
    el("li", null, el("p", null, "Second")),
  );
  const blocks = noteBlocks(root, []);
  assert.deepEqual(
    blocks.map((b) => [b.list?.nest, b.indent, b.codeLine]),
    [[0, undefined, undefined], [undefined, 1, undefined], [undefined, 1, true], [0, undefined, undefined]],
  );
});

test("an ordered list's start attribute carries over", () => {
  const blocks = noteBlocks(el("ol", { start: "3" }, el("li", null, "c")), []);
  assert.deepEqual(listOf(blocks[0]), { group: 0, ordered: true, nest: 0, start: 3 });
});

test("a nested list of the other kind starts its own Docs list; deeper lists follow their parent", () => {
  // - a > 1. x ; - b > - y > 1. q1, 2. ... ; - c > 1. z
  const root = el(
    "ul", null,
    el("li", null, "a", el("ol", null, el("li", null, "x"))),
    el("li", null, "b", el("ul", null, el("li", null, "y", el("ol", null, el("li", null, "q"))))),
    el("li", null, "c", el("ol", null, el("li", null, "z"))),
  );
  const blocks = noteBlocks(root, []);
  const groups = Object.fromEntries(blocks.map((b) => [(b.runs[0] as { text: string }).text, b.list!.group]));
  assert.deepEqual(groups, { a: 0, x: 0, b: 0, y: 1, q: 1, c: 0, z: 0 });
  const y = blocks.find((b) => (b.runs[0] as { text: string }).text === "y")!;
  assert.deepEqual(y.list!.kinds, [false, false, true]);
  assert.equal(y.list!.top, 0);
});

test("table blocks know their row and column", () => {
  const cell = (name: string, ...kids: (DomNode | string)[]) => el(name, null, ...kids);
  const root = el("div", null,
    el("table", null,
      el("thead", null, el("tr", null, cell("th", "Name"), cell("th", "Paper"))),
      el("tbody", null, el("tr", null, cell("td"), cell("td", "ZITECITE0X"), cell("td", el("table", null, el("tr", null, cell("td", "inner"))))))),
    el("p", null, "After"));
  const blocks = noteBlocks(root, [cite]);
  const table = { rows: 2, cols: 3 };
  assert.deepEqual(blocks, [
    { runs: [{ text: "Name" }], cell: { table, row: 0, col: 0, header: true } },
    { runs: [{ text: "Paper" }], cell: { table, row: 0, col: 1, header: true } },
    { runs: [cite], cell: { table, row: 1, col: 1, header: false } },
    { runs: [{ text: "inner" }], cell: { table, row: 1, col: 2, header: false } },
    { runs: [{ text: "After" }] },
  ]);
  assert.ok(blocks.slice(0, 4).every((b) => b.cell!.table === blocks[0].cell!.table));
});

test("every list item counts, even with code first or no text", () => {
  const blocks = noteBlocks(
    el("ol", null, el("li", null, "one"), el("li", null, el("pre", null, "a\nb")), el("li", null, el("img", null)), el("li", null, el("ul", null, el("li", null, "deep")))),
    [],
  );
  assert.deepEqual(blocks.map((b) => [b.list?.nest, b.indent, b.runs.map((r) => (r as { text: string }).text).join("")]), [
    [0, undefined, "one"], [0, undefined, "a"], [undefined, 1, "b"], [0, undefined, ""], [0, undefined, ""], [1, undefined, "deep"],
  ]);
});

test("a nested list that doesn't count from 1 is a list of its own", () => {
  const blocks = noteBlocks(el("ul", null, el("li", null, "a", el("ol", { start: "3" }, el("li", null, "c")))), []);
  assert.deepEqual(blocks.map(listOf), [
    { group: 0, ordered: false, nest: 0 },
    { group: 1, ordered: true, nest: 1, top: 0, start: 3 },
  ]);
});

test("superscripts, subscripts and highlights are marked", () => {
  const blocks = noteBlocks(el("p", null, "10", el("sup", null, "6"), " H", el("sub", null, "2"), "O ", el("mark", { "data-highlight": "" }, "hi"), el("mark", { "data-highlight": "red" }, "no")), []);
  assert.deepEqual(blocks[0].runs, [
    { text: "10" }, { text: "6", vertical: "superscript" }, { text: " H" }, { text: "2", vertical: "subscript" }, { text: "O " }, { text: "hi", highlight: "" }, { text: "no", highlight: "red" },
  ]);
});

test("a second numbered list in one item starts over", () => {
  const blocks = noteBlocks(
    el("ul", null, el("li", null, "a", el("ol", null, el("li", null, "x")), el("p", null, "mid"), el("ol", null, el("li", null, "z"))), el("li", null, "b", el("ol", null, el("li", null, "w")))),
    [],
  );
  assert.deepEqual(blocks.map((b) => b.list?.group), [0, 0, undefined, 1, 0, 0]);
});

test("an empty item stays in its table cell and quote", () => {
  const blocks = noteBlocks(
    el("blockquote", null, el("table", null, el("tr", null, el("td", null, el("ul", null, el("li", null, "one"), el("li", null)))))),
    [],
  );
  assert.equal(blocks.length, 2);
  assert.ok(blocks[1].quote && blocks[1].cell === blocks[0].cell);
});

test("a citation in indented code comes back", () => {
  const blocks = noteBlocks(el("pre", null, "  see ZITECITE0X"), [cite]);
  assert.deepEqual(blocks, [{ runs: [{ text: "  see ", mono: true }, cite], codeLine: true }]);
});

test("a table with only empty cells is still a table", () => {
  const blocks = noteBlocks(el("table", null, el("tr", null, el("td", null), el("td", null)), el("tr", null, el("td", null))), []);
  assert.deepEqual(blocks, [{ runs: [], cell: { table: { rows: 2, cols: 2 }, row: 0, col: 0, header: false } }]);
});

test("superscripts and subscripts stay raised and lowered, apart from the text beside them", () => {
  const root = el("p", null, "10", el("sup", null, "6"), " CFU in H", el("sub", null, "2"), "O", el("sup", null, el("em", null, "a"), "ZITECITE0X"));
  assert.deepEqual(noteBlocks(root, [cite])[0].runs, [
    { text: "10" }, { text: "6", vertical: "superscript" }, { text: " CFU in H" }, { text: "2", vertical: "subscript" }, { text: "O" },
    { text: "a", italic: true, vertical: "superscript" }, cite,
  ]);
});

test("email links are kept, and other addresses are not", () => {
  const blocks = noteBlocks(el("p", null, el("a", { href: "mailto:lab@example.org" }, "mail"), el("a", { href: "obsidian://open" }, "note")), []);
  assert.deepEqual(blocks[0].runs, [{ text: "mail", link: "mailto:lab@example.org" }, { text: "note" }]);
});

test("an item that opens with a list or a table comes before it", () => {
  const blocks = noteBlocks(
    el("ol", { start: "3" },
      el("li", null, el("ol", null, el("li", null, "x")), el("p", null, "text")),
      el("li", null, el("table", null, el("tr", null, el("td", null, "cell")))),
    ),
    [],
  );
  assert.deepEqual(blocks.map((b) => [b.list?.nest, b.list?.start, b.indent, b.runs.map((r) => (r as { text: string }).text).join("")]), [
    [0, 3, undefined, ""], [1, undefined, undefined, "x"], [undefined, undefined, 1, "text"], [0, 3, undefined, ""], [undefined, undefined, undefined, "cell"],
  ]);
});
