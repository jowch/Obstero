import { App, Component, MarkdownRenderer, TFile, normalizePath } from "obsidian";
import { indexCitations } from "./citations.ts";
import { ItemCache } from "./cache.ts";
import { ZoteroItem } from "./zotero.ts";

const DOCS_URL = "https://www.zotero.org/google-docs/?";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function randomId(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function citationField(items: ZoteroItem[]): string {
  const json = {
    citationID: randomId(),
    properties: { formattedCitation: "", plainCitation: "", noteIndex: 0 },
    citationItems: items.map((item) => ({
      id: item.ref.key,
      uris: [`http://zotero.org/${item.libraryPath}/items/${item.ref.key}`],
      itemData: item.csl,
    })),
    schema: "https://github.com/citation-style-language/schema/raw/master/csl-citation.json",
  };
  return `<a href="${DOCS_URL}">ITEM CSL_CITATION ${escapeHtml(JSON.stringify(json))}</a>`;
}

function stripFrontmatter(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

/** Leaves plain HTML that Google Docs imports cleanly. */
function simplify(root: HTMLElement): void {
  root.querySelectorAll("button, .copy-code-button, .frontmatter, .metadata-container, .collapse-indicator, .list-collapse-indicator").forEach((el) => el.remove());
  root.querySelectorAll("a.internal-link").forEach((a) => a.replaceWith(document.createTextNode(a.textContent ?? "")));
  root.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      if (!(el.tagName === "A" && attr.name === "href") && !(el.tagName === "IMG" && attr.name === "src")) {
        el.removeAttribute(attr.name);
      }
    }
  });
}

export interface ExportResult {
  path: string;
  citations: number;
  missing: string[];
}

/**
 * Writes the note as a Zotero transfer document: Google Docs turns each citation link into a live
 * Zotero citation when the user runs Zotero → Refresh in the converted document.
 */
export async function exportToGoogleDocs(
  app: App,
  file: TFile,
  cache: ItemCache,
  styleId: string,
  zoteroVersion: () => string,
): Promise<ExportResult> {
  const text = stripFrontmatter(await app.vault.read(file));
  const index = indexCitations(text);
  await cache.load(index.items);

  const missing: string[] = [];
  const fields: string[] = [];
  let md = text;
  for (let i = index.groups.length - 1; i >= 0; i--) {
    const group = index.groups[i];
    const items: ZoteroItem[] = [];
    for (const link of group.links) {
      const item = cache.get(link.item);
      if (item) items.push(item);
      else missing.push(link.text);
    }
    const token = items.length ? `OBSTEROCITE${i}X` : "";
    fields[i] = items.length ? citationField(items) : "";
    // A citation with nothing left to cite also drops the space before it.
    const from = items.length ? group.from : group.from - /[ \t]*$/.exec(md.slice(0, group.from))![0].length;
    md = md.slice(0, from) + token + md.slice(group.to);
  }

  const container = document.createElement("div");
  const component = new Component();
  component.load();
  try {
    await MarkdownRenderer.render(app, md, container, file.path, component);
  } finally {
    component.unload();
  }
  simplify(container);
  const body = container.innerHTML.replace(/OBSTEROCITE(\d+)X/g, (_, n) => fields[Number(n)] ?? "");

  const style = styleId.startsWith("http") ? styleId : `http://www.zotero.org/styles/${styleId}`;
  const prefs =
    `<data data-version="3" zotero-version="${escapeHtml(zoteroVersion() || "7.0")}">` +
    `<session id="${randomId()}"/>` +
    `<style id="${escapeHtml(style)}" hasBibliography="1" bibliographyStyleHasBeenSet="0"/>` +
    `<prefs><pref name="fieldType" value="Http"/></prefs></data>`;

  const html =
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(file.basename)}</title></head><body>` +
    `<p>ZOTERO_TRANSFER_DOCUMENT</p><p> </p>` +
    `<p>Exported from Obsidian by Obstero. In Google Docs, choose Zotero → Refresh to turn the citations into live Zotero citations.</p><p> </p>` +
    body +
    (index.items.length
      ? `<h2>References</h2><p><a href="${DOCS_URL}">BIBL ${escapeHtml('{"uncited":[],"omitted":[],"custom":[]}')} CSL_BIBLIOGRAPHY</a></p>`
      : "") +
    `<p><a href="${DOCS_URL}">DOCUMENT_PREFERENCES ${escapeHtml(prefs)}</a></p>` +
    `</body></html>`;

  const dir = file.parent && file.parent.path !== "/" ? `${file.parent.path}/` : "";
  const path = normalizePath(`${dir}${file.basename} (Google Docs).html`);
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) await app.vault.modify(existing, html);
  else await app.vault.create(path, html);

  return { path, citations: index.groups.length, missing: [...new Set(missing)] };
}
