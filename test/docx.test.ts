import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { buildDocx } from "../src/docx.ts";
import type { ClipBlock } from "../src/docsclip.ts";
import { zipText } from "../src/zip.ts";
import { unzipText } from "./unzip.ts";

const cite = { label: "(Lee & Kim, 2019)", code: 'ITEM CSL_CITATION {"title":"A <b>\\"bold\\"</b> & -- claim"}' };
const documentXml = (blocks: ClipBlock[]) => unzipText(buildDocx(blocks, "<data/>"))["word/document.xml"];
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

test("a zip lists each file with its size, checksum and content", () => {
  const files = { "a.txt": "hello", "dir/é.xml": "日本語", "empty": "" };
  const zip = zipText(files);
  assert.deepEqual(unzipText(zip), files);
  const view = new DataView(zip);
  assert.equal(view.getUint32(14, true), crc32("hello"));
  // The end record: three entries, and a directory that ends where the record starts.
  const end = zip.byteLength - 22;
  assert.equal(view.getUint16(end + 10, true), 3);
  assert.equal(view.getUint32(end + 12, true) + view.getUint32(end + 16, true), end);
});

test("a citation is the field Zotero's Word add-in inserts, showing its label", () => {
  const xml = documentXml([{ runs: [{ text: "Seen " }, cite, { text: "." }] }]);
  const code = /<w:instrText xml:space="preserve">(.*?)<\/w:instrText>/.exec(xml)![1];
  assert.equal(unescape(code), ` ADDIN ZOTERO_${cite.code} `);
  assert.match(xml, /fldCharType="begin".*instrText.*fldCharType="separate".*>\(Lee &amp; Kim, 2019\)<.*fldCharType="end"/);
});

test("Zotero's preferences go in numbered properties of at most 255 characters", () => {
  const preferences = `<data style="${"x".repeat(600)}"/>`;
  const xml = unzipText(buildDocx([], preferences))["docProps/custom.xml"];
  const parts = [...xml.matchAll(/name="(ZOTERO_PREF_\d)"><vt:lpwstr>(.*?)<\/vt:lpwstr>/g)];
  assert.deepEqual(parts.map((p) => p[1]), ["ZOTERO_PREF_1", "ZOTERO_PREF_2", "ZOTERO_PREF_3"]);
  assert.ok(parts.every((p) => unescape(p[2]).length <= 255));
  assert.equal(parts.map((p) => unescape(p[2])).join(""), preferences);
});

test("text keeps its formatting, and characters XML can't hold are dropped", () => {
  const xml = documentXml([
    { heading: 2, runs: ["Title"] },
    { runs: [{ text: "a\u0001 <b>", bold: true, italic: true }, { text: "x\vy\tz", mono: true, strike: true }] },
  ]);
  assert.match(xml, /<w:pStyle w:val="Heading2"\/>/);
  assert.match(xml, /<w:rPr><w:b\/><w:i\/><\/w:rPr><w:t xml:space="preserve">a &lt;b&gt;<\/w:t>/);
  assert.match(xml, /Courier New"\/><w:strike\/><\/w:rPr><w:t xml:space="preserve">x<\/w:t><w:br\/><w:t xml:space="preserve">y<\/w:t><w:tab\/>/);
});

test("superscripts, subscripts and highlights are kept", () => {
  const xml = documentXml([{ runs: [{ text: "6", vertical: "superscript" }, { text: "2", vertical: "subscript", highlight: true }] }]);
  assert.match(xml, /<w:rPr><w:vertAlign w:val="superscript"\/><\/w:rPr><w:t xml:space="preserve">6</);
  assert.match(xml, /<w:rPr><w:highlight w:val="yellow"\/><w:vertAlign w:val="subscript"\/><\/w:rPr><w:t xml:space="preserve">2</);
});

test("a nested list starts at its own number", () => {
  const list = { group: 0, ordered: true, nest: 1, start: 0, kinds: [false, true] };
  const xml = unzipText(buildDocx([{ list, runs: ["zero"] }], ""))["word/numbering.xml"];
  assert.match(xml, /<w:lvl w:ilvl="0"><w:start w:val="1"\/><w:numFmt w:val="bullet".*<w:lvl w:ilvl="1"><w:start w:val="0"\/><w:numFmt w:val="decimal"/);
});

test("a list's start counts even when a nested item comes first", () => {
  const kinds = [true, false];
  const xml = unzipText(
    buildDocx(
      [
        { list: { group: 0, ordered: false, nest: 1, kinds }, runs: ["x"] },
        { list: { group: 0, ordered: true, nest: 0, start: 3, kinds }, runs: ["text"] },
      ],
      "",
    ),
  )["word/numbering.xml"];
  assert.match(xml, /<w:lvl w:ilvl="0"><w:start w:val="3"/);
});

test("a number too big for a Word list is written as text", () => {
  const list = { group: 0, ordered: true, nest: 0, start: 20241225, kinds: [true] };
  const nested = { group: 0, ordered: true, nest: 1, kinds: [true, true] };
  const xml = documentXml([{ list, runs: ["Met"] }, { list: nested, runs: ["x"] }, { list, runs: ["Left"] }, { list: nested, runs: ["y"] }]);
  assert.deepEqual([...xml.matchAll(/<w:numId w:val="(\d+)"/g)].map((m) => m[1]), ["1", "2"]);
  assert.match(xml, />20241225\. <.*>Met<.*>20241226\. <.*>Left</);
});

test("a link is a field, and one that isn't a valid URL is plain text", () => {
  const xml = documentXml([{ runs: [{ text: "site", link: 'https://example.org/a b?q="1"&c=\\d' }, { text: "bad", link: "https://[" }] }]);
  const codes = [...xml.matchAll(/<w:instrText xml:space="preserve">(.*?)<\/w:instrText>/g)].map((m) => unescape(m[1]));
  assert.deepEqual(codes, [' HYPERLINK "https://example.org/a%20b?q=%221%22&c=%5Cd" ']);
  assert.match(xml, /<w:r><w:t xml:space="preserve">bad<\/w:t><\/w:r>/);
});

test("each list gets its own numbering, with its start and the kind of each level", () => {
  const kinds = [true, false];
  const files = unzipText(
    buildDocx(
      [
        { list: { group: 0, ordered: true, nest: 0, start: 3, kinds }, runs: ["three"] },
        { list: { group: 0, ordered: false, nest: 1, kinds }, runs: ["nested"] },
        { indent: 1, runs: ["more"] },
        { list: { group: 1, ordered: false, nest: 0, kinds: [false] }, quote: true, runs: ["quoted"] },
      ],
      "",
    ),
  );
  const levels = files["word/numbering.xml"].split("<w:abstractNum ").slice(1).map((d) => [...d.matchAll(/<w:start w:val="(\d+)"\/><w:numFmt w:val="(\w+)"/g)].map((m) => `${m[1]} ${m[2]}`));
  assert.deepEqual(levels.map((l) => l.slice(0, 2)), [["3 decimal", "1 bullet"], ["1 bullet", "1 bullet"]]);
  const paragraphs = files["word/document.xml"].match(/<w:pPr>.*?<\/w:pPr>/g);
  assert.deepEqual(paragraphs, [
    '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="0"/></w:pPr>',
    '<w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr>',
    '<w:pPr><w:ind w:left="720"/></w:pPr>',
    '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr><w:ind w:left="1440" w:hanging="360"/></w:pPr>',
  ]);
});

test("a table too wide for Word becomes paragraphs", () => {
  const xml = documentXml([{ cell: { table: { rows: 1, cols: 64 }, row: 0, col: 0, header: false }, runs: ["wide"] }]);
  assert.doesNotMatch(xml, /<w:tbl>/);
  assert.match(xml, /wide/);
});

test("a table keeps its rows and columns, with empty cells filled and headers bold", () => {
  const table = { rows: 2, cols: 2 };
  const xml = documentXml([
    { cell: { table, row: 0, col: 0, header: true }, runs: ["Name"] },
    { cell: { table, row: 1, col: 1, header: false }, quote: true, runs: [cite] },
    { runs: ["After"] },
  ]);
  const rows = xml.split("<w:tr>").slice(1).map((r) => r.split("<w:tc>").slice(1));
  assert.deepEqual(rows.map((r) => r.length), [2, 2]);
  assert.match(rows[0][0], /<w:b\/>.*Name/);
  assert.match(rows[0][1], /<\/w:tcPr><w:p\/><\/w:tc>/);
  assert.match(rows[1][1], /ADDIN ZOTERO_ITEM/);
  assert.match(xml, /<\/w:tbl><w:p\/><w:p>.*After/);
  assert.doesNotMatch(xml, /<w:ind /);
});
