import { requestUrl } from "obsidian";
import { ItemRef, itemId } from "./citations.ts";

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
  [field: string]: unknown;
}

export interface ZoteroItem {
  ref: ItemRef;
  /** Owner of the library: users/<id> or groups/<id>, as zotero.org URIs need it */
  libraryPath: string;
  csl: CslItem;
  /** Bibliography entry as HTML, without the style's own number */
  bibHtml: string;
  itemType: string;
}

interface ApiItem {
  key: string;
  library: { type: "user" | "group"; id: number };
  data: { itemType: string; parentItem?: string };
  csljson?: string | CslItem | CslItem[];
  bib?: string;
}

export class ZoteroError extends Error {}

const BASE = "http://localhost:23119/api";
const SKIP_TYPES = new Set(["attachment", "note", "annotation"]);

export class ZoteroClient {
  zoteroVersion = "";

  constructor(private getStyle: () => string) {}

  private async get(path: string, params: Record<string, string>): Promise<ApiItem[]> {
    const url = `${BASE}${path}?${new URLSearchParams(params)}`;
    let res;
    try {
      res = await requestUrl({
        url,
        headers: { "Zotero-Allowed-Request": "1" },
        throw: false,
      });
    } catch (e) {
      throw new ZoteroError(
        "Could not reach Zotero. Make sure Zotero is running and its local API is on (Settings → Advanced → Allow other applications on this computer to communicate with Zotero).",
      );
    }
    if (res.status === 403 || res.status === 501) {
      throw new ZoteroError(
        "Zotero's local API is off. Turn it on in Zotero: Settings → Advanced → Allow other applications on this computer to communicate with Zotero.",
      );
    }
    if (res.status !== 200) throw new ZoteroError(`Zotero returned ${res.status}: ${res.text.slice(0, 200)}`);
    this.zoteroVersion = res.headers["x-zotero-version"] ?? res.headers["X-Zotero-Version"] ?? this.zoteroVersion;
    return res.json as ApiItem[];
  }

  private convert(api: ApiItem, groupId: string | null): ZoteroItem | null {
    if (SKIP_TYPES.has(api.data.itemType)) return null;
    let csl = api.csljson;
    if (typeof csl === "string") csl = JSON.parse(csl) as CslItem | CslItem[];
    if (Array.isArray(csl)) csl = csl[0];
    if (!csl) return null;
    return {
      ref: { groupId, key: api.key },
      libraryPath: `${api.library.type === "group" ? "groups" : "users"}/${api.library.id}`,
      csl,
      bibHtml: api.bib ? cleanBib(api.bib) : "",
      itemType: api.data.itemType,
    };
  }

  private libraryPath(groupId: string | null): string {
    return groupId ? `/groups/${groupId}` : "/users/0";
  }

  async search(query: string, groupId: string | null = null, limit = 25): Promise<ZoteroItem[]> {
    const items = await this.get(`${this.libraryPath(groupId)}/items/top`, {
      q: query,
      qmode: "titleCreatorYear",
      limit: String(limit),
      include: "data,csljson",
    });
    return items.map((i) => this.convert(i, groupId)).filter((i): i is ZoteroItem => i !== null);
  }

  async groups(): Promise<{ id: string; name: string }[]> {
    const res = (await this.get("/users/0/groups", {})) as unknown as {
      id: number;
      data: { name: string };
    }[];
    return res.map((g) => ({ id: String(g.id), name: g.data.name }));
  }

  /** Fetches items with CSL-JSON and a formatted entry, batched by library. */
  async fetch(refs: ItemRef[]): Promise<Map<string, ZoteroItem>> {
    const out = new Map<string, ZoteroItem>();
    const byLibrary = new Map<string | null, string[]>();
    for (const ref of refs) {
      const keys = byLibrary.get(ref.groupId) ?? [];
      keys.push(ref.key);
      byLibrary.set(ref.groupId, keys);
    }
    for (const [groupId, keys] of byLibrary) {
      for (let i = 0; i < keys.length; i += 50) {
        const chunk = keys.slice(i, i + 50);
        const items = await this.get(`${this.libraryPath(groupId)}/items`, {
          itemKey: chunk.join(","),
          include: "data,csljson,bib",
          style: this.getStyle(),
        });
        const wanted = new Set(chunk);
        for (const api of items) {
          if (!wanted.has(api.key)) continue;
          const item = this.convert(api, groupId);
          if (item) out.set(itemId(item.ref), item);
        }
      }
    }
    return out;
  }
}

/** Keeps the entry text and drops the style's own number, which assumes a one-item bibliography. */
function cleanBib(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(".csl-left-margin, .Z3988").forEach((el) => el.remove());
  const entry = doc.querySelector(".csl-right-inline") ?? doc.querySelector(".csl-entry");
  return (entry?.innerHTML ?? "").trim();
}

function firstAuthor(csl: CslItem): string {
  const name = csl.author?.[0] ?? csl.editor?.[0];
  if (!name) return "";
  return name.family ?? name.literal ?? name.given ?? "";
}

export function year(csl: CslItem): string {
  const parts = csl.issued?.["date-parts"]?.[0];
  if (parts?.[0]) return String(parts[0]);
  const m = /\d{4}/.exec(csl.issued?.literal ?? "");
  return m ? m[0] : "";
}

function journal(csl: CslItem): string {
  return (
    csl.journalAbbreviation ??
    csl["container-title-short"] ??
    csl["container-title"] ??
    ""
  ).trim();
}

/** "Lee, Nat Immunol, 2019": first author, journal abbreviation, year; empty parts are left out. */
export function linkText(csl: CslItem): string {
  const parts = [firstAuthor(csl), journal(csl), year(csl)].filter(Boolean);
  if (parts.length === 0) return csl.title ?? "Untitled";
  return parts.join(", ");
}

export function plainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
}
