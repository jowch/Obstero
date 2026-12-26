/**
 * Zotero's field codes, which its Google Docs and Word integrations turn into live citations on
 * Zotero → Refresh. Pure functions, so they can be tested without Obsidian.
 */
import { type CitationIndex, type CitationLink, type ItemRef, itemId } from "./citations.ts";
import { type ZoteroItem } from "./csl.ts";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function randomId(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

/**
 * Zotero's field code for a citation: "ITEM CSL_CITATION " plus CSL citation JSON. Each entry names
 * the cited item, never an annotation: Zotero treats annotations in a citation as a note to insert.
 * locators[i], when given, is a page for items[i], which Zotero formats in the document's style.
 */
export function citationCode(items: ZoteroItem[], citationId = randomId(), locators: (string | undefined)[] = []): string {
  const json = {
    citationID: citationId,
    properties: { formattedCitation: "", plainCitation: "", noteIndex: 0 },
    citationItems: items.map((item, i) => ({
      id: item.ref.key,
      uris: [`http://zotero.org/${item.libraryPath}/items/${item.ref.key}`],
      itemData: item.csl,
      ...(locators[i] ? { locator: locators[i], label: "page" } : {}),
    })),
    schema: "https://github.com/citation-style-language/schema/raw/master/csl-citation.json",
  };
  return `ITEM CSL_CITATION ${JSON.stringify(json)}`;
}

/**
 * A citation as a Word field, in the HTML Word itself writes to the clipboard. Word turns it into
 * an ADDIN field on paste, and Zotero → Refresh in Word treats any field whose code starts with
 * "ADDIN ZOTERO_" as a citation (zotero-word-for-mac-integration, field.m). Browsers ignore the
 * conditional comments and show the label. "--" can't appear inside a comment, so the second
 * hyphen of each pair becomes an entity, which Word decodes.
 */
export function wordField(code: string, label: string): string {
  const fieldCode = escapeHtml(`ADDIN ZOTERO_${code}`).replace(/-(?=-)/g, "&#45;");
  return (
    `<!--[if supportFields]><span style='mso-element:field-begin'></span> ${fieldCode} ` +
    `<span style='mso-element:field-separator'></span><![endif]-->${escapeHtml(label)}` +
    `<!--[if supportFields]><span style='mso-element:field-end'></span><![endif]-->`
  );
}

export function stripFrontmatter(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

export interface Tokenized {
  /** The note with each citation replaced by a plain-text token */
  markdown: string;
  /** Zotero field code for each token */
  codes: string[];
  /** Display text for each token: the citation's link texts, in parentheses */
  labels: string[];
  /** Link text of citations Zotero did not return */
  missing: string[];
}

export const TOKEN_RE = /ZITECITE(\d+)X/g;

/**
 * Swaps citations for tokens that survive Markdown rendering; citations with no items are dropped.
 * getPage gives a link's page, from its annotation, when page numbers are on. Within a citation each
 * item is cited once, with its pages joined ("3, 7"), as the note shows it.
 */
export function tokenizeCitations(
  text: string,
  index: CitationIndex,
  getItem: (ref: ItemRef) => ZoteroItem | undefined,
  getPage: (link: CitationLink) => string | undefined = () => undefined,
): Tokenized {
  const missing: string[] = [];
  const codes: string[] = [];
  const labels: string[] = [];
  let md = text;
  for (let i = index.groups.length - 1; i >= 0; i--) {
    const group = index.groups[i];
    // Item id → the item and its pages, in order of first appearance.
    const cited = new Map<string, { item: ZoteroItem; pages: (string | undefined)[] }>();
    for (const link of group.links) {
      const item = getItem(link.item);
      if (!item) {
        missing.unshift(link.text);
        continue;
      }
      const entry = cited.get(itemId(link.item)) ?? { item, pages: [] };
      const page = getPage(link);
      if (!entry.pages.includes(page)) entry.pages.push(page);
      cited.set(itemId(link.item), entry);
    }
    const items = [...cited.values()].map((c) => c.item);
    // Zotero's styles print "pp." for a locator with a comma.
    const locators = [...cited.values()].map((c) => c.pages.filter(Boolean).join(", ") || undefined);
    codes[i] = items.length ? citationCode(items, undefined, locators) : "";
    labels[i] = `(${[...new Set(group.links.filter((l) => getItem(l.item)).map((l) => l.text))].join("; ")})`;
    const token = items.length ? `ZITECITE${i}X` : "";
    // A citation with nothing left to cite also drops the space before it.
    const from = items.length ? group.from : group.from - /[ \t]*$/.exec(md.slice(0, group.from))![0].length;
    md = md.slice(0, from) + token + md.slice(group.to);
  }
  return { markdown: md, codes, labels, missing: [...new Set(missing)] };
}

export const BIBLIOGRAPHY_CODE = 'BIBL {"uncited":[],"omitted":[],"custom":[]} CSL_BIBLIOGRAPHY';

/** Zotero's data for a Word document, which names the citation style and says citations are Word fields. */
export function documentPreferences(styleId: string, zoteroVersion: string): string {
  const style = styleId.startsWith("http") ? styleId : `http://www.zotero.org/styles/${styleId}`;
  return (
    `<data data-version="3" zotero-version="${escapeHtml(zoteroVersion || "7.0")}">` +
    `<session id="${randomId()}"/>` +
    `<style id="${escapeHtml(style)}" hasBibliography="1" bibliographyStyleHasBeenSet="0"/>` +
    `<prefs><pref name="fieldType" value="Field"/></prefs></data>`
  );
}
