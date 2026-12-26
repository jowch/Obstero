/** Zotero item types and the pure helpers that need no Obsidian or DOM APIs. */
import type { ItemRef } from "./citations.ts";
import type { StyleCitation } from "./display.ts";
import { plainRichText } from "./richtext.ts";

export interface CslName {
  family?: string;
  given?: string;
  literal?: string;
}

export interface CslItem {
  id: string;
  type?: string;
  title?: string;
  author?: CslName[];
  editor?: CslName[];
  "container-title"?: string;
  "container-title-short"?: string;
  journalAbbreviation?: string;
  issued?: { "date-parts"?: (string | number)[][]; literal?: string };
  DOI?: string;
  URL?: string;
  [field: string]: unknown;
}

export interface ZoteroItem {
  ref: ItemRef;
  /** Owner of the library: users/<id> or groups/<id>, as zotero.org URIs need it */
  libraryPath: string;
  csl: CslItem;
  /** Bibliography entry as HTML, without the style's own number */
  bibHtml: string;
  /** The style's in-text citation for this item alone, when Zotero formatted one */
  citation?: StyleCitation;
  itemType: string;
}

/**
 * What went wrong: Zotero not running ("unreachable"), its local API turned off ("api-off"), a
 * Zotero too old for the API ("unsupported"), or a request Zotero refused, such as an unknown style
 * ("http"). Only the first three say anything about Zotero as a whole.
 */
export type ZoteroErrorKind = "unreachable" | "api-off" | "unsupported" | "http";

export class ZoteroError extends Error {
  kind: ZoteroErrorKind;
  /** The HTTP status Zotero answered with, for "http" errors where known */
  status?: number;
  /** What zotero.org said, when this error stands for the app and the web both failing */
  web?: ZoteroError;
  constructor(message: string, kind: ZoteroErrorKind = "http", status?: number) {
    super(message);
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

/** True when the error means Zotero cannot be used right now, rather than one bad request. */
export function isUnavailable(e: unknown): e is ZoteroError {
  return e instanceof ZoteroError && e.kind !== "http";
}

/**
 * True when Zotero simply didn't answer (closed, offline, timed out): nothing for the person to fix,
 * only to wait out. A refusal (a key, a style, a group the key can't read) is false, also when it
 * came from zotero.org standing in for a closed app.
 */
export function onlyUnreachable(e: unknown): boolean {
  if (!(e instanceof ZoteroError) || e.kind !== "unreachable") return false;
  return e.web === undefined || onlyUnreachable(e.web);
}

/**
 * True when Zotero answered that it can't read this one library: a group it doesn't have, or one the
 * API key has no access to. Other libraries still work, and asking again won't help.
 */
export function libraryRefused(e: unknown): boolean {
  if (!(e instanceof ZoteroError)) return false;
  if (e.web) return libraryRefused(e.web);
  return e.kind === "http" && (e.status === 403 || e.status === 404);
}

function firstAuthor(csl: CslItem): string {
  const name = csl.author?.[0] ?? csl.editor?.[0];
  if (!name) return "";
  return name.family ?? name.literal ?? name.given ?? "";
}

export function year(csl: CslItem): string {
  const parts = csl.issued?.["date-parts"]?.[0];
  // Zotero 11 sends years BCE as negative numbers.
  if (parts?.[0]) return Number(parts[0]) < 0 ? `${-Number(parts[0])} BCE` : String(parts[0]);
  const m = /\d{4}/.exec(csl.issued?.literal ?? "");
  return m ? m[0] : "";
}

function journal(csl: CslItem): string {
  return plainRichText(csl.journalAbbreviation ?? csl["container-title-short"] ?? csl["container-title"] ?? "");
}

/**
 * "Lee, Nat Immunol, 2019": first author, journal abbreviation, year; empty parts are left out.
 * Never holds markup: Zotero's rich-text tags are stripped from the journal and the title.
 */
export function linkText(csl: CslItem): string {
  const parts = [plainRichText(firstAuthor(csl)), journal(csl), year(csl)].filter(Boolean);
  if (parts.length === 0) return plainRichText(csl.title ?? "") || "Untitled";
  return parts.join(", ");
}

/**
 * A short reference from the few fields the search cache keeps, for when Zotero can't format one:
 * "Lee, Fulan, Wong et al. Mapping membrane activity. PNAS (2016)." Empty parts are left out.
 */
export function shortReference(csl: CslItem): string {
  const people = csl.author?.length ? csl.author : (csl.editor ?? []);
  const names = people
    .slice(0, 3)
    .map((n) => plainRichText(n.family ?? n.literal ?? n.given ?? ""))
    .filter(Boolean);
  const authors = names.join(", ") + (people.length > 3 ? " et al." : "");
  const title = plainRichText(csl.title ?? "").trim();
  const when = year(csl);
  const venue = journal(csl);
  // "Nature (1953)", or the bare year when there's no journal.
  const source = venue && when ? `${venue} (${when})` : venue || when;
  const sentence = (text: string) => (/[.?!]$/.test(text) ? text : `${text}.`);
  return [authors, title, source].filter(Boolean).map(sentence).join(" ") || "Untitled.";
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Where the bibliography's "Article" link goes: the DOI resolver when the item has a DOI, else its
 * URL if that is http(s), else nowhere. The title is the full DOI or URL, shown on hover.
 */
export function articleLink(csl: CslItem): { href: string; title: string } | null {
  const raw = csl.DOI?.trim() ?? "";
  const bare = raw.replace(/^(?:doi:\s*|https?:\/\/(?:www\.|dx\.)?doi\.org\/)/i, "");
  // A DOI saved as a web address may be percent-encoded, and a "?" or "#" that isn't ends it.
  const doi = /^https?:/i.test(raw) ? decoded(bare.replace(/[?#].*$/, "")) : bare;
  // Old DOIs can hold "#" and "?", which encodeURI leaves alone.
  if (doi) return { href: `https://doi.org/${encodeURI(doi).replace(/[?#]/g, encodeURIComponent)}`, title: `doi:${doi}` };
  const url = csl.URL?.trim();
  if (url && /^https?:\/\//i.test(url)) return { href: url, title: url };
  return null;
}
