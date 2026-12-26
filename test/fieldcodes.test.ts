import { test } from "node:test";
import assert from "node:assert/strict";
import { indexCitations, itemId, type ItemRef } from "../src/citations.ts";
import type { ZoteroItem } from "../src/csl.ts";
import {
  citationCode,
  documentPreferences,
  stripFrontmatter,
  tokenizeCitations,
  wordField,
} from "../src/fieldcodes.ts";

function item(key: string, groupId: string | null = null): ZoteroItem {
  return {
    ref: { groupId, key },
    libraryPath: groupId ? `groups/${groupId}` : "users/42",
    csl: { id: key, title: `Title <${key}> & "q"` },
    bibHtml: "",
    itemType: "journalArticle",
  };
}

const A = "[Lee, Nat Commun, 2019](zotero://select/library/items/AAAAAAAA)";
const B = "[Smith, Cell, 2020](zotero://select/groups/7/items/BBBBBBBB)";
const X = "[Nobody, X, 2000](zotero://select/library/items/ZZZZZZZZ)";
const known = new Map([item("AAAAAAAA"), item("BBBBBBBB", "7")].map((i) => [itemId(i.ref), i]));
const lookup = (ref: ItemRef) => known.get(itemId(ref));

function decode(code: string) {
  const m = /^ITEM CSL_CITATION (.*)$/.exec(code);
  assert.ok(m, code);
  return JSON.parse(m[1]);
}

test("citation code carries zotero.org URIs and CSL data", () => {
  const json = decode(citationCode([item("AAAAAAAA"), item("BBBBBBBB", "7")], "abcdefgh"));
  assert.equal(json.citationID, "abcdefgh");
  assert.deepEqual(json.properties, { formattedCitation: "", plainCitation: "", noteIndex: 0 });
  assert.deepEqual(
    json.citationItems.map((c: { id: string; uris: string[] }) => [c.id, c.uris[0]]),
    [
      ["AAAAAAAA", "http://zotero.org/users/42/items/AAAAAAAA"],
      ["BBBBBBBB", "http://zotero.org/groups/7/items/BBBBBBBB"],
    ],
  );
  assert.equal(json.citationItems[0].itemData.title, 'Title <AAAAAAAA> & "q"');
});

test("groups become one code each; unknown items drop with the space before them", () => {
  const text = `One ${A} ${B}. Two ${X}. Three ${A}, ${X} ${B}.`;
  const { markdown, codes, missing } = tokenizeCitations(text, indexCitations(text), lookup);
  assert.equal(markdown, "One ZITECITE0X. Two. Three ZITECITE2X, ZITECITE3X.");
  assert.equal(codes[1], "");
  assert.deepEqual(decode(codes[0]).citationItems.map((c: { id: string }) => c.id), ["AAAAAAAA", "BBBBBBBB"]);
  assert.deepEqual(decode(codes[3]).citationItems.map((c: { id: string }) => c.id), ["BBBBBBBB"]);
  assert.deepEqual(missing, ["Nobody, X, 2000"]);
});

test("strips frontmatter only at the start", () => {
  assert.equal(stripFrontmatter("---\na: 1\n---\nBody\n---\nmore"), "Body\n---\nmore");
  assert.equal(stripFrontmatter("Body\n---\na\n---\n"), "Body\n---\na\n---\n");
});

test("document preferences name the style, by short ID or URL, and Zotero's version", () => {
  const prefs = documentPreferences("apa", "10.0.11");
  assert.match(prefs, /^<data data-version="3" zotero-version="10\.0\.11">/);
  assert.match(prefs, /<style id="http:\/\/www\.zotero\.org\/styles\/apa" hasBibliography="1"/);
  assert.match(prefs, /<pref name="fieldType" value="Field"\/>/);
  const byUrl = documentPreferences("http://www.zotero.org/styles/nature", "");
  assert.match(byUrl, /zotero-version="7\.0"/);
  assert.match(byUrl, /<style id="http:\/\/www\.zotero\.org\/styles\/nature"/);
});

function unescapeHtml(s: string): string {
  return s
    .replace(/&#45;/g, "-")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

test("wordField writes a Word ADDIN field whose code Word decodes back to Zotero's", () => {
  const code = 'ITEM CSL_CITATION {"title":"a -- b <c> & \\"d\\" ---"}';
  const html = wordField(code, "Lee & Smith, 2019");
  const m =
    /^<!--\[if supportFields\]><span style='mso-element:field-begin'><\/span> (.*) <span style='mso-element:field-separator'><\/span><!\[endif\]-->(.*)<!--\[if supportFields\]><span style='mso-element:field-end'><\/span><!\[endif\]-->$/.exec(
      html,
    );
  assert.ok(m, html);
  assert.equal(unescapeHtml(m[1]), `ADDIN ZOTERO_${code}`);
  assert.equal(m[2], "Lee &amp; Smith, 2019");
});

test("wordField leaves no -- inside the conditional comments", () => {
  const html = wordField("ITEM CSL_CITATION {\"t\":\"x--y---z\"}", "L");
  const comments = html.match(/<!--([\s\S]*?)-->/g) ?? [];
  assert.equal(comments.length, 2);
  for (const c of comments) assert.ok(!c.slice(4, -3).includes("--"), c);
});

test("highlights cite their item, with the page as a locator when given", () => {
  const H1 = "[Lee, Nat Commun, 2019](zotero://select/library/items/AAAAAAAA?annotation=HHHHHHH1)";
  const H2 = "[Lee, Nat Commun, 2019](zotero://select/library/items/AAAAAAAA?annotation=HHHHHHH2)";
  const text = `One ${H1} ${H2}. Two ${A} ${H1}. Three ${H1} ${B}.`;
  const pages: Record<string, string> = { HHHHHHH1: "3", HHHHHHH2: "7" };
  const entries = (code: string) =>
    decode(code).citationItems.map((c: { id: string; locator?: string; label?: string; uris: string[] }) => [
      c.id,
      c.locator,
      c.label,
      c.uris[0],
    ]);
  const uri = "http://zotero.org/users/42/items/AAAAAAAA";
  // Without pages, an item cites once per citation, and always as the item, never the annotation.
  const plain = tokenizeCitations(text, indexCitations(text), lookup);
  assert.deepEqual(entries(plain.codes[0]), [["AAAAAAAA", undefined, undefined, uri]]);
  assert.equal(plain.labels[0], "(Lee, Nat Commun, 2019)");
  const withPages = tokenizeCitations(text, indexCitations(text), lookup, (l) => (l.annotation ? pages[l.annotation] : undefined));
  assert.deepEqual(entries(withPages.codes[0]), [["AAAAAAAA", "3, 7", "page", uri]]);
  // A plain citation beside a highlight of the same item: just the page.
  assert.deepEqual(entries(withPages.codes[1]), [["AAAAAAAA", "3", "page", uri]]);
  assert.deepEqual(entries(withPages.codes[2]).map((e: string[]) => [e[0], e[1]]), [
    ["AAAAAAAA", "3"],
    ["BBBBBBBB", undefined],
  ]);
});
