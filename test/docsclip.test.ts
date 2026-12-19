import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSlice, encodeRangeNames, toRuns } from "../src/docsclip.ts";

const FIELD_URL = "https://www.zotero.org/google-docs/?";

/**
 * The Zotero Connector's paste handler (zotero-google-docs-integration src/connector/ui.jsx,
 * interceptPaste), ported as is: what it would relink from a slice.
 */
function connectorLinks(wrapped: string): Record<string, { text: string; codes: string[] }> {
  const docSlices = [JSON.parse(JSON.parse(wrapped).data).resolved];
  const keysToCodes: Record<string, string> = {};
  const ignoreKeys = new Set<string>();
  for (const data of docSlices) {
    for (const k in data.dsl_entitymap) {
      const rangeName = data.dsl_entitymap[k].nre_n;
      if (!rangeName) continue;
      if (rangeName.indexOf("Z_D") === 0 || rangeName.indexOf("Z_B") === 0) ignoreKeys.add(k);
      else keysToCodes[k] = rangeName;
    }
  }
  let links: any[] = [];
  let ranges: any[] = [];
  let text = "";
  for (const data of docSlices) {
    for (const obj of data.dsl_styleslices) {
      if (obj.stsl_type == "named_range") ranges = ranges.concat(obj.stsl_styles);
      else if (obj.stsl_type == "link") links = links.concat(obj.stsl_styles);
    }
    text = text + data.dsl_spacers;
  }
  const linksToRanges: Record<string, { text: string; codes: string[] }> = {};
  for (let i = 0; i < links.length; i++) {
    if (links[i] && links[i].lnks_link && links[i].lnks_link.ulnk_url.startsWith(FIELD_URL)) {
      const linkStart = i;
      let linkEnd = i + 1;
      for (; i < links.length; i++) {
        if (links[i] && links[i].lnks_link === null) {
          linkEnd = i;
          break;
        }
      }
      const linkText = text.substring(linkStart, linkEnd);
      const link = links[linkStart].lnks_link.ulnk_url;
      const linkRanges = ranges[linkStart].nrs_ei.cv.opValue
        .filter((key: string) => !ignoreKeys.has(key) && key in keysToCodes)
        .map((key: string) => keysToCodes[key]);
      if (linkRanges.some((code: string) => code.includes("CSL_BIBLIOGRAPHY"))) continue;
      linksToRanges[link] = { text: linkText, codes: linkRanges };
    }
  }
  return linksToRanges;
}

/** Zotero's decodeRanges: sort the names, check the chunk numbers, join. */
function decode(names: string[], prefix: string): string {
  return [...names]
    .sort()
    .map((n, i) => {
      assert.equal(Number(n.slice(prefix.length, prefix.length + 3)), i);
      return n.slice(prefix.length + 3);
    })
    .join("");
}

const longCode = `ITEM CSL_CITATION ${JSON.stringify({ citationID: "abc", note: "x".repeat(700), q: '"<&>' })}`;

test("range names split a code into 255-character names that decode back", () => {
  const names = encodeRangeNames("Z_FAbC123", longCode);
  assert.ok(names.length > 2);
  for (const n of names) assert.ok(n.length <= 255, String(n.length));
  assert.equal(decode(names, "Z_FAbC123"), longCode);
});

test("the Connector finds each citation with its text and full code", () => {
  const { text, json } = buildSlice([
    ["Peptides form fibrils ", { label: "(Lee, 2019)", code: longCode }, "."],
    ["Second paragraph ", { label: "(A; B)", code: "ITEM CSL_CITATION {}" }, { label: "(C)", code: "ITEM CSL_CITATION {\"c\":1}" }],
  ]);
  assert.equal(text, "Peptides form fibrils (Lee, 2019).\nSecond paragraph (A; B) (C)");
  const found = Object.entries(connectorLinks(json));
  assert.equal(found.length, 3);
  const byText = Object.fromEntries(found.map(([url, v]) => [v.text, { url, ...v }]));
  for (const [label, code] of [["(Lee, 2019)", longCode], ["(A; B)", "ITEM CSL_CITATION {}"], ["(C)", 'ITEM CSL_CITATION {"c":1}']]) {
    const f = byText[label];
    assert.ok(f, label);
    const key = f.url.slice(FIELD_URL.length);
    assert.match(key, /^[A-Za-z0-9]{6}$/);
    assert.equal(decode(f.codes, `Z_F${key}`), code);
  }
});

test("slice layout matches Docs: styles at offsets, paragraph style on each newline", () => {
  const { json } = buildSlice([["Hi ", { label: "(X)", code: "ITEM CSL_CITATION {}" }, " there"], ["Next"]], {
    random: () => 0.5,
  });
  const wrapped = JSON.parse(json);
  assert.equal(wrapped.dct, "kix");
  const resolved = JSON.parse(wrapped.data).resolved;
  const slice = (t: string) => resolved.dsl_styleslices.find((s: { stsl_type: string }) => s.stsl_type === t);
  const links = slice("link").stsl_styles;
  assert.deepEqual(links[0], { lnks_link: null });
  assert.equal(links[3].lnks_link.ulnk_url.startsWith(FIELD_URL), true);
  assert.deepEqual(links.slice(4, 6), [null, null]);
  assert.deepEqual(links[6], { lnks_link: null });
  const para = slice("paragraph").stsl_styles;
  assert.equal(para.length, 13);
  assert.ok(para[12]);
  assert.ok(slice("paragraph").stsl_trailing);
  const ids = slice("named_range").stsl_styles[3].nrs_ei.cv.opValue;
  for (const id of ids) assert.equal(resolved.dsl_entitytypemap[id], "named-range");
});

test("a citation at the very end keeps its whole text", () => {
  const { json } = buildSlice([["See ", { label: "(X)", code: "ITEM CSL_CITATION {}" }]]);
  assert.deepEqual(Object.values(connectorLinks(json)).map((v) => v.text), ["(X)"]);
});

test("runs split text at citation tokens and drop unknown ones", () => {
  const c0 = { label: "(A)", code: "c0" };
  assert.deepEqual(toRuns("x ZOTSIDIANCITE0X y ZOTSIDIANCITE5Xz", [c0]), ["x ", c0, " y ", "z"]);
  assert.deepEqual(toRuns("plain", []), ["plain"]);
});
