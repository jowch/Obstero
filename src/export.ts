import { App, Component, MarkdownRenderer, TFile } from "obsidian";
import { type AnnotationInfo, annotationRef, linkPage } from "./annotations.ts";
import { type ItemRef, indexCitations } from "./citations.ts";
import { ItemCache } from "./cache.ts";
import { buildSlice } from "./docsclip.ts";
import { noteBlocks } from "./docsblocks.ts";
import { buildDocx } from "./docx.ts";
import {
  BIBLIOGRAPHY_CODE,
  TOKEN_RE,
  type Tokenized,
  documentPreferences,
  escapeHtml,
  wordField,
  replaceTokens,
  stripFrontmatter,
  tokenizeCitations,
  transferDocument,
} from "./transfer.ts";

/** Class on the export render container; Zite's reading-view post-processor leaves it alone. */
export const EXPORT_CLASS = "zite-export";

/** How many images and other embeds stay behind, by what a message calls one */
export type LeftOut = Partial<Record<keyof typeof EMBEDS | "image", number>>;

const EMBEDS = {
  PDF: ".pdf-embed",
  "audio file": "audio",
  video: "video",
  // Obsidian 1.16 on desktop turns iframes into its own .webview-frame.
  "web page": "iframe, .webview-frame",
};

/**
 * Takes out what no other app can show: embeds, whose toolbars would go out as text, and images
 * that only this Obsidian can open. Images from the web stay.
 */
function removeMedia(root: HTMLElement): LeftOut {
  const leftOut: LeftOut = {};
  const remove = (kind: keyof LeftOut, els: Element[]) => {
    els.forEach((el) => el.remove());
    if (els.length) leftOut[kind] = els.length;
  };
  for (const [kind, selector] of Object.entries(EMBEDS)) {
    // Only the outermost, so an embed drawn with one element inside another counts once.
    const els = Array.from(root.querySelectorAll(selector)).filter((el) => !el.parentElement?.closest(selector));
    remove(kind as keyof LeftOut, els);
  }
  // On Android the vault's own files have http addresses too, at localhost.
  const fromWeb = (src: string) => /^(https?:(?!\/\/localhost[:/])|data:)/i.test(src);
  remove("image", Array.from(root.querySelectorAll("img")).filter((img) => !fromWeb(img.src)));
  return leftOut;
}

/** The lines, with a line break between them. */
const withBreaks = (lines: string[], doc: Document) => lines.flatMap((line, i) => (i ? [doc.createElement("br"), line] : [line]));

/**
 * In a list, Word takes each newline in code for a new item, even the last, so they become line breaks.
 * Neither Word nor a browser shows a single one at the end, and two show as a blank line, as the newlines did.
 */
function keepCodeInItems(root: HTMLElement): void {
  root.querySelectorAll("li pre > code").forEach((code) => {
    code.replaceChildren(...withBreaks(code.textContent.split("\n"), root.ownerDocument));
  });
}

/** Leaves plain HTML that Google Docs and Word import cleanly. */
function simplify(root: HTMLElement): void {
  root
    .querySelectorAll("button, .copy-code-button, .frontmatter, .metadata-container, .collapse-indicator, .list-collapse-indicator, .footnote-backref")
    .forEach((el) => el.remove());
  root.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((box) => box.replaceWith(root.ownerDocument.createTextNode(box.checked ? "☑ " : "☐ ")));
  // Obsidian draws equations as positioned glyphs, which lose fractions and powers as text. Keep their TeX.
  root.querySelectorAll(".math").forEach((el) => {
    const tex = el.querySelector("mjx-math")?.getAttribute("data-latex");
    const mark = el.classList.contains("math-block") ? "$$" : "$";
    if (!tex) return;
    // Its lines stay apart: joined, a TeX comment would swallow what comes after it.
    const lines = `${mark}${tex}`.split("\n");
    // An inline equation can't end in a comment, which would hide its closing $.
    if (mark === "$$" && lines[lines.length - 1].includes("%")) lines.push(mark);
    else lines[lines.length - 1] += mark;
    el.replaceChildren(...withBreaks(lines, root.ownerDocument));
  });
  root.querySelectorAll("a.internal-link").forEach((a) => a.replaceWith(...Array.from(a.childNodes)));
  root.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const keep =
        (el.tagName === "A" && attr.name === "href") ||
        (el.tagName === "IMG" && attr.name === "src") ||
        (el.tagName === "OL" && attr.name === "start") ||
        (el.tagName === "MARK" && attr.name === "data-highlight");
      if (!keep) {
        el.removeAttribute(attr.name);
      }
    }
  });
}

export interface ExportOptions {
  /** Set when page numbers from annotations are on */
  annotations: ItemCache<AnnotationInfo> | null;
  styleId: string;
  includeBibliography: boolean;
  bibliographyHeading: string;
  zoteroVersion: () => string;
}

export interface TransferResult {
  /** The Zotero transfer document */
  html: string;
  /** The note without frontmatter, for a plain-text clipboard fallback */
  text: string;
  citations: number;
  missing: string[];
  /** With page numbers on: citations of highlights that went out without their page */
  withoutPage: number;
  leftOut: LeftOut;
}

export interface ExportResult {
  path: string;
  citations: number;
  missing: string[];
  /** With page numbers on: citations of highlights that went out without their page */
  withoutPage: number;
  leftOut: LeftOut;
}

interface RenderedNote {
  text: string;
  container: HTMLElement;
  tokens: Tokenized;
  citations: number;
  /** Whether any citation goes out, so there is something for a bibliography to list */
  hasItems: boolean;
  withoutPage: number;
  leftOut: LeftOut;
}

/**
 * Renders the note with each citation swapped for a token, as plain HTML. With annotations given,
 * citations of annotations carry their page.
 */
async function renderNote(
  app: App,
  file: TFile,
  cache: ItemCache,
  annotations: ItemCache<AnnotationInfo> | null,
): Promise<RenderedNote> {
  const text = stripFrontmatter(await app.vault.read(file));
  const index = indexCitations(text);
  await cache.load(index.items);
  if (annotations) {
    // Annotations Zotero already said are gone are not asked for again on every copy.
    const refs = index.groups
      .flatMap((g) => g.links.map(annotationRef))
      .filter((r): r is ItemRef => r !== null && annotations.state(r) !== "missing");
    // Pages are extra: without the annotations, the citations still go out, just without pages.
    await annotations.load(refs).catch(() => {});
  }
  // Highlights whose page is unknown (not found in Zotero, moved, or no page label) are counted,
  // so the copy can say so rather than drop the page unnoticed.
  let withoutPage = 0;
  const tokens = tokenizeCitations(
    text,
    index,
    (ref) => cache.get(ref),
    annotations
      ? (link) => {
          const page = linkPage(link, (ref) => annotations.get(ref));
          if (link.annotation && !page && cache.get(link.item)) withoutPage++;
          return page;
        }
      : undefined,
  );

  const container = createDiv({ cls: EXPORT_CLASS });
  const component = new Component();
  component.load();
  try {
    await MarkdownRenderer.render(app, tokens.markdown, container, file.path, component);
  } finally {
    component.unload();
  }
  const leftOut = removeMedia(container);
  simplify(container);
  return {
    text,
    container,
    tokens,
    citations: index.groups.length,
    hasItems: tokens.codes.some(Boolean),
    withoutPage,
    leftOut,
  };
}

/** Renders the note into Zotero's transfer format, for the clipboard copy into a new Doc. */
export async function buildTransferDocument(
  app: App,
  file: TFile,
  cache: ItemCache,
  options: ExportOptions,
): Promise<TransferResult> {
  const note = await renderNote(app, file, cache, options.annotations);
  const html = transferDocument({
    bodyHtml: replaceTokens(note.container.innerHTML, note.tokens.fields),
    hasCitations: note.hasItems,
    includeBibliography: options.includeBibliography,
    bibliographyHeading: options.bibliographyHeading,
    styleId: options.styleId,
    zoteroVersion: options.zoteroVersion(),
  });
  return { html, text: note.text, citations: note.citations, missing: note.tokens.missing, withoutPage: note.withoutPage, leftOut: note.leftOut };
}

export interface DocsClipResult {
  /** Google Docs' slice JSON, for SLICE_MIME */
  slice: string;
  /** Plain text of what Docs inserts */
  text: string;
  /** The note as HTML, each citation a Word field showing its label; Word reads this, Docs reads the slice */
  html: string;
  citations: number;
  missing: string[];
  /** With page numbers on: citations of highlights that went out without their page */
  withoutPage: number;
  leftOut: LeftOut;
  /** Images from the web, which are in the HTML but not in the slice */
  webImages: number;
}

/** Builds Docs' own clipboard format, so the note pastes anywhere with citations the Zotero Connector relinks. */
export async function buildDocsClip(
  app: App,
  file: TFile,
  cache: ItemCache,
  annotations: ItemCache<AnnotationInfo> | null,
): Promise<DocsClipResult> {
  const note = await renderNote(app, file, cache, annotations);
  const { codes, labels } = note.tokens;
  const cites = codes.map((code, i) => (code ? { code, label: labels[i] } : undefined));
  const slice = buildSlice(noteBlocks(note.container, cites));
  keepCodeInItems(note.container);
  const html = note.container.innerHTML.replace(TOKEN_RE, (_, n) => {
    const i = Number(n);
    return codes[i] ? wordField(codes[i], labels[i] ?? "") : escapeHtml(labels[i] ?? "");
  });
  return {
    slice: slice.json,
    text: slice.text,
    html,
    citations: note.citations,
    missing: note.tokens.missing,
    withoutPage: note.withoutPage,
    leftOut: note.leftOut,
    webImages: note.container.querySelectorAll("img").length,
  };
}

/**
 * Saves the note as a Word document beside it, never over an earlier one, which may have been edited
 * since. With a shareFolder, saves it there instead, for the share sheet to copy: each export in a
 * folder of its own, named by the time, because another app may still be reading an earlier one.
 * Those over a day old are deleted.
 */
export async function exportToWord(
  app: App,
  file: TFile,
  cache: ItemCache,
  options: ExportOptions,
  shareFolder?: string,
): Promise<ExportResult> {
  const note = await renderNote(app, file, cache, options.annotations);
  const { codes, labels, missing } = note.tokens;
  const blocks = noteBlocks(note.container, codes.map((code, i) => (code ? { code, label: labels[i] } : undefined)));
  if (note.hasItems && options.includeBibliography) {
    if (options.bibliographyHeading) blocks.push({ heading: 2, runs: [options.bibliographyHeading] });
    blocks.push({ runs: [{ code: BIBLIOGRAPHY_CODE, label: "Choose Zotero → Refresh to add the bibliography." }] });
  }
  // No image goes into the document, not even one from the web.
  const image = (note.leftOut.image ?? 0) + note.container.querySelectorAll("img").length;
  const leftOut = image ? { ...note.leftOut, image } : note.leftOut;
  const data = buildDocx(blocks, documentPreferences(options.styleId, options.zoteroVersion(), "Field"));

  const { adapter } = app.vault;
  let path: string;
  if (shareFolder) {
    const now = Date.now();
    if (await adapter.exists(shareFolder)) {
      for (const old of (await adapter.list(shareFolder)).folders) {
        if (Number(old.split("/").pop()) < now - 24 * 60 * 60 * 1000) await adapter.rmdir(old, true);
      }
    }
    await adapter.mkdir(`${shareFolder}/${now}`);
    path = `${shareFolder}/${now}/${file.basename}.docx`;
    await adapter.writeBinary(path, data);
  } else {
    const base = file.path.slice(0, -(file.extension.length + 1));
    path = `${base}.docx`;
    for (let n = 1; await adapter.exists(path); n++) path = `${base} ${n}.docx`;
    await app.vault.createBinary(path, data);
  }
  return { path, citations: note.citations, missing, withoutPage: note.withoutPage, leftOut };
}
