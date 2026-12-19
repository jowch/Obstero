/**
 * Every annotation of a library, held in memory so highlights can be searched through Zotero's web
 * API. The web API's search covers item fields, creators and year, but not annotation text or
 * comments, which the local API searches for us.
 */
import type { AnnotationData } from "./annotations.ts";

export interface RawAnnotation {
  key: string;
  /** The item's version, which the web API sends with every item */
  version?: number;
  data: AnnotationData & { dateModified?: string };
}

export interface AnnotationIndexSource {
  /** Every annotation's version in a library, or null when nothing changed since sinceVersion */
  annotationVersions(
    groupId: string | null,
    sinceVersion: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null>;
  /** One page of a library's annotations */
  annotationPage(groupId: string | null, start: number, limit: number): Promise<RawAnnotation[]>;
  /** Annotations by key */
  annotationItems(groupId: string | null, keys: string[]): Promise<RawAnnotation[]>;
}

interface Library {
  /** Library version from the last refresh; null until loaded, or when some keys still need fetching */
  version: number | null;
  loaded: boolean;
  versions: Map<string, number>;
  items: Map<string, RawAnnotation>;
}

/** The web API's largest page */
const PAGE_SIZE = 100;

export class AnnotationIndex {
  /** By group ID; "" is the personal library */
  private libraries = new Map<string, Library>();
  private running = new Map<string, Promise<void>>();
  /** A first load that failed part-way: the pages read so far, picked up from there next time */
  private partial = new Map<string, Map<string, RawAnnotation>>();
  /** Bumped by clear(), so a refresh started before it does not store its answer */
  private generation = 0;

  private source: AnnotationIndexSource;

  constructor(source: AnnotationIndexSource) {
    this.source = source;
  }

  /** Annotations whose text or comment contains every word of the query, most recently changed first. */
  async search(groupId: string | null, query: string, limit: number): Promise<RawAnnotation[]> {
    await this.refresh(groupId);
    const lib = this.libraries.get(groupId ?? "");
    return lib ? matchAnnotations([...lib.items.values()], query, limit) : [];
  }

  /** Loads a library's annotations the first time, then fetches only what changed. Calls share a refresh. */
  refresh(groupId: string | null): Promise<void> {
    const id = groupId ?? "";
    let run = this.running.get(id);
    if (!run) {
      const started = this.run(groupId).finally(() => {
        // clear() may have let a newer refresh take this one's place: leave that one be.
        if (this.running.get(id) === started) this.running.delete(id);
      });
      run = started;
      this.running.set(id, run);
    }
    return run;
  }

  clear(): void {
    this.generation++;
    this.libraries.clear();
    this.running.clear();
    this.partial.clear();
  }

  private async run(groupId: string | null): Promise<void> {
    const generation = this.generation;
    const id = groupId ?? "";
    const lib = this.libraries.get(id) ?? { version: null, loaded: false, versions: new Map(), items: new Map() };
    // Versions first: anything edited while the items load gets a newer version and is caught next time.
    const answer = await this.source.annotationVersions(groupId, lib.loaded ? lib.version : null);
    if (generation !== this.generation) return;
    if (!answer) return;
    const versions = new Map(Object.entries(answer.versions));
    let items: Map<string, RawAnnotation>;
    if (!lib.loaded) {
      // Pick up where a failed load stopped. Pages may have shifted since, so anything missed or
      // changed is found by version below and fetched by key.
      items = this.partial.get(id) ?? new Map<string, RawAnnotation>();
      this.partial.set(id, items);
      for (let start = items.size; ; ) {
        const page = await this.source.annotationPage(groupId, start, PAGE_SIZE);
        if (generation !== this.generation) return;
        const before = items.size;
        for (const a of page) items.set(a.key, a);
        // An empty page ends the load; so does one with nothing new, should the API ignore start.
        if (items.size === before) break;
        start += page.length;
      }
      const stale = [...versions].filter(([key, v]) => items.get(key)?.version !== v).map(([key]) => key);
      if (stale.length) for (const a of await this.source.annotationItems(groupId, stale)) items.set(a.key, a);
      this.partial.delete(id);
    } else {
      const stale = [...versions].filter(([key, v]) => lib.versions.get(key) !== v).map(([key]) => key);
      const fresh = stale.length ? await this.source.annotationItems(groupId, stale) : [];
      items = new Map(lib.items);
      for (const key of stale) items.delete(key);
      for (const a of fresh) items.set(a.key, a);
    }
    if (generation !== this.generation) return;
    for (const key of items.keys()) if (!versions.has(key)) items.delete(key);
    // Anything with a version but no item (deleted or changed mid-load) is fetched by key next time.
    let complete = true;
    for (const key of versions.keys()) {
      if (!items.has(key)) {
        versions.delete(key);
        complete = false;
      }
    }
    this.libraries.set(id, { version: complete ? answer.version : null, loaded: true, versions, items });
  }
}

/** Annotations whose text or comment contains every word of the query, most recently changed first. */
export function matchAnnotations(items: RawAnnotation[], query: string, limit: number): RawAnnotation[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const found = items.filter(({ data }) => {
    const text = `${data.annotationText ?? ""} ${data.annotationComment ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  found.sort((a, b) => (b.data.dateModified ?? "").localeCompare(a.data.dateModified ?? ""));
  return found.slice(0, limit);
}
