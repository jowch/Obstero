/**
 * What the pickers search, kept on this device: each library's papers (only the fields the picker
 * shows and matches), its highlights, and which paper each file belongs to. Pure apart from the
 * store it is given, so it runs in tests.
 *
 * One copy, kept current by whichever Zotero answers: the app, or zotero.org. They number versions
 * differently, so each keeps its own checkpoint and its numbers are never compared with the other's.
 * The app lists every item's version in one cheap request; anything whose version differs from the
 * one it showed last is fetched by key, and anything it showed and no longer lists is dropped.
 * zotero.org is asked what changed and what was deleted since its library version. Content from the
 * app always applies; content from zotero.org doesn't replace the app's newer edits (not uploaded
 * yet, say). Each source drops only what it showed: an item only the other has stays.
 */
import type { AnnotationData, AnnotationInfo } from "./annotations.ts";
import type { CslItem, CslName } from "./csl.ts";
import type { ItemRef } from "./citations.ts";
import { ZoteroError, isUnavailable } from "./csl.ts";
import { type PickerEntry, fold, search, toEntry, tokens } from "./search.ts";

/** Bumped when what a saved library holds changes shape, so an old copy is refilled rather than read. */
export const CACHE_FORMAT = 4;

/** The three lists a library keeps: top-level items, annotations and attachments. */
export type Kind = "papers" | "highlights" | "files";

/** Which Zotero a version or a record came from. */
export type Side = "app" | "web";

/** An item as Zotero sends it, with its CSL-JSON parsed (top-level items only). */
export interface RawItem {
  key: string;
  version: number;
  data: AnnotationData & { dateModified?: string; tags?: { tag: string }[]; deleted?: boolean | number };
  csljson?: CslItem;
}

export interface CachedPaper {
  csl: CslItem;
  dateModified: string;
  /** Came from zotero.org, newer than the app's or not in it (else the app's own) */
  web?: true;
}

export interface CachedHighlight {
  type: string;
  text: string;
  comment: string;
  /** Tag names, space-separated, for matching */
  tags: string;
  pageLabel: string;
  /** The file (attachment) it is on */
  file: string;
  dateModified: string;
  /** Came from zotero.org, newer than the app's or not in it (else the app's own) */
  web?: true;
}

interface KindStore<R> {
  /** Every key the app listed, with its version there; skipped items (notes, say) too */
  app: Map<string, number>;
  /** Every key zotero.org listed, with its version there */
  web: Map<string, number>;
  records: Map<string, R>;
}

/** One library as saved: the unit of an IndexedDB record. */
export interface LibraryRecord {
  format: number;
  /** Group ID, or "" for the personal library */
  id: string;
  name: string | null;
  /** The app (its server ID) whose versions this holds, or null */
  app: string | null;
  /** The app's library version once everything up to it is in, else null */
  appVersion: number | null;
  /** Whether a sync from the app has finished at least once */
  appFilled?: boolean;
  /** The zotero.org user (web:<user ID>) whose versions this holds, or null */
  web: string | null;
  /** zotero.org's library version once everything up to it is in (its checkpoint), else null */
  webVersion: number | null;
  /** Whether a sync from zotero.org has finished at least once */
  webFilled?: boolean;
  /**
   * The personal library only: the zotero.org user the app answered as (web:<user ID>), null for
   * another account than the key's, unset if not known
   */
  appAccount?: string | null;
  papers: KindStore<CachedPaper>;
  highlights: KindStore<CachedHighlight>;
  /** The paper of each file that holds highlights, or null for a standalone file */
  files: KindStore<string | null>;
}

/** Where saved libraries live: IndexedDB in Obsidian (see idbstore.ts), memory in tests. */
export interface CacheStore {
  load(): Promise<LibraryRecord[]>;
  /** Saves the record's own fields, and of its lists only those named. */
  save(record: LibraryRecord, kinds: readonly Kind[]): Promise<void>;
  remove(id: string): Promise<void>;
}

/** One Zotero to read from, fixed for a whole sync: every request goes there and nowhere else. */
export interface CacheServer {
  /** zotero.org rather than the app */
  web: boolean;
  /** Keys per request when fetching by key */
  batch: number;
  /** Items per page when filling */
  pageSize: number;
  /** Which Zotero this is, known once it has answered: the app's server ID, or web:<user ID> */
  id(): string | null;
  /** Whether requests still go here: false once auto mode moves between the app and the web */
  inUse(): boolean;
  /** Whether versions move on every edit: the web, and the app from Zotero 10 */
  localVersions(): boolean;
  groups(): Promise<{ id: string; name: string }[]>;
  /** Every key of a kind with its version, and the library's version; null if unchanged since `since`. */
  versions(
    groupId: string | null,
    kind: Kind,
    since: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null>;
  /** Items by key; keys Zotero doesn't return (deleted meanwhile) are left out. */
  items(groupId: string | null, kind: Kind, keys: string[]): Promise<RawItem[]>;
  /** One page of a kind, most recently modified first. Pages may shift as items change. */
  page(groupId: string | null, kind: Kind, start: number, limit: number): Promise<RawItem[]>;
  /** The most recently modified items of a kind, newest first */
  recent(groupId: string | null, kind: Kind, limit: number): Promise<RawItem[]>;
  /** The web: keys of a kind changed since a version, trashed ones too; null if the library hasn't changed. */
  changedSince?(
    groupId: string | null,
    kind: Kind,
    since: number,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null>;
  /** The web: keys deleted since a version */
  deletedSince?(groupId: string | null, since: number): Promise<string[]>;
  /**
   * The app, with an API key: the key's user (web:<user ID>) if the app is signed in as them, null
   * if as someone else, undefined if that can't be told now
   */
  account?(): Promise<string | null | undefined>;
}

/** Papers and highlights already in the copy whose content a sync replaced with another edit. */
export interface Edited {
  papers: ItemRef[];
  highlights: ItemRef[];
}

/** A highlight found by a search, with the paper it cites. */
export interface HighlightHit {
  annotation: AnnotationInfo;
  entry: PickerEntry;
}

interface Library {
  record: LibraryRecord;
  /** Picker entries of the papers, built as they arrive */
  entries: Map<string, PickerEntry>;
  /** Each highlight's text and comment, folded for matching */
  folded: Map<string, string>;
  /** Lists a save failed to write: written with the next save, so no saved version claims them */
  unsaved: Set<Kind>;
}

/** Order filled: files last, as only those that hold highlights are needed. */
export const KINDS: readonly Kind[] = ["papers", "highlights", "files"];
/** Requests out at once while fetching by key */
const PARALLEL = 4;
/** Requests in flight at once across all libraries, so many groups don't swamp Zotero or zotero.org */
const MAX_REQUESTS = 8;
/** Before Zotero 10, versions miss local edits: also recheck this many recently modified items. */
const RECENT = 50;
/** Items built between pauses while reading the saved copy */
const SLICE = 500;

const VERSION = { app: "appVersion", web: "webVersion" } as const;
const FILLED = { app: "appFilled", web: "webFilled" } as const;
const OTHER = { app: "web", web: "app" } as const;

export class ZoteroCache {
  /** True once there is something to search: a saved copy, or a library synced */
  ready = false;
  /** Whether the saved copy has been read, whether or not it held anything */
  opened = false;
  lastError: string | null = null;
  /** By group ID; "" is the personal library */
  private libraries = new Map<string, Library>();
  private loaded: Promise<void> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  /** Set by reload(): the next sync that reaches a Zotero empties the copy first */
  private refetch = false;
  /** Bumped by forgetWeb() and destroy(), so a sync started before stops applying what it reads */
  private generation = 0;
  private listeners = new Set<() => void>();
  private syncListeners = new Set<(edited: Edited) => void>();
  /** Edits applied since syncListeners last heard */
  private edited: Edited = { papers: [], highlights: [] };
  /** When a sync last reached Zotero and finished */
  private syncedAt = -Infinity;
  private flat: PickerEntry[] | null = null;
  /** A first fill under way: items fetched and to fetch */
  private filling: { done: number; total: number } | null = null;
  private destroyed = false;
  /** Set by a sync that Zotero moved away from midway */
  private moved = false;

  /** The Zotero to sync from now, or null when none may be used */
  private server: () => CacheServer | null;
  private store: CacheStore;
  constructor(server: () => CacheServer | null, store: CacheStore) {
    this.server = server;
    this.store = store;
  }

  /** Hears when what a search would find changes: as a fill goes along, and after each sync. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Hears after each sync that reached Zotero, changes or not, with what was edited there. */
  onSync(listener: (edited: Edited) => void): () => void {
    this.syncListeners.add(listener);
    return () => this.syncListeners.delete(listener);
  }

  /** Papers matching every word of the query, best first. */
  search(query: string, limit?: number): PickerEntry[] {
    this.flat ??= [...this.libraries.values()].flatMap((lib) => [...lib.entries.values()]);
    return search(this.flat, query, limit);
  }

  /**
   * Highlights that match every word of the query in their text, comment, tags, or paper (title,
   * authors, journal, year), and whose paper is known. Those matching more words in their own text come
   * first, then the most recently changed.
   */
  searchHighlights(query: string, limit: number): HighlightHit[] {
    const words = tokens(query);
    if (!words.length) return [];
    const hits: { lib: Library; key: string; h: CachedHighlight; entry: PickerEntry; score: number }[] = [];
    for (const lib of this.libraries.values()) {
      const { highlights, files } = lib.record;
      outer: for (const [key, h] of highlights.records) {
        const paper = files.records.get(h.file);
        const entry = paper ? lib.entries.get(paper) : undefined;
        if (!entry) continue;
        const own = lib.folded.get(key) ?? "";
        let score = 0;
        for (const w of words) {
          if (own.includes(w)) score++;
          else if (!entry.haystack.includes(w)) continue outer;
        }
        hits.push({ lib, key, h, entry, score });
      }
    }
    hits.sort((a, b) => b.score - a.score || (a.h.dateModified < b.h.dateModified ? 1 : a.h.dateModified > b.h.dateModified ? -1 : 0));
    return hits.slice(0, limit).map(({ lib, key, h, entry }) => ({
      entry,
      annotation: {
        ref: { groupId: lib.record.id || null, key },
        type: h.type,
        text: h.text,
        comment: h.comment,
        pageLabel: h.pageLabel,
        attachmentKey: h.file,
        parentKey: entry.ref.key,
      },
    }));
  }

  /** The picker entry for a paper, if the cache holds it. */
  entry(ref: { groupId: string | null; key: string }): PickerEntry | undefined {
    return this.libraries.get(ref.groupId ?? "")?.entries.get(ref.key);
  }

  /** A paper's saved CSL fields (the compact set), if the cache holds it. */
  paper(ref: { groupId: string | null; key: string }): CslItem | undefined {
    return this.libraries.get(ref.groupId ?? "")?.record.papers.records.get(ref.key)?.csl;
  }

  /** Whether the copy holds this paper or highlight. */
  holds(kind: keyof Edited, ref: ItemRef): boolean {
    return this.libraries.get(ref.groupId ?? "")?.record[kind].records.has(ref.key) ?? false;
  }

  get size(): number {
    let n = 0;
    for (const lib of this.libraries.values()) n += lib.entries.size;
    return n;
  }

  /** How far a first fill has got, or null if none is under way. */
  loading(): { loaded: number; total: number } | null {
    return this.filling && this.filling.total ? { loaded: this.filling.done, total: this.filling.total } : null;
  }

  /**
   * Reads the saved copy the first time, then brings it up to date. Calls made meanwhile share the
   * sync. Rejects with the first error if no library could be read.
   */
  refresh(): Promise<void> {
    this.running ??= this.run().finally(() => (this.running = null));
    return this.running;
  }

  /** Syncs unless one finished less than `ms` ago; a failed one doesn't count. */
  async refreshIfOlder(ms: number): Promise<void> {
    if (Date.now() - this.syncedAt >= ms) await this.refresh();
  }

  /** The source moved (the app came back, say): sync again after any sync under way. */
  sourceChanged(): Promise<void> {
    if (this.running) this.again = true;
    return this.refresh();
  }

  /**
   * Empties the copy and fills it again from the Zotero in use, once that Zotero answers: until
   * then, the copy stays as it is.
   */
  reload(): Promise<void> {
    this.refetch = true;
    return this.sourceChanged();
  }

  /**
   * Forgets, here and saved, what zotero.org showed for any user but `keep` (web:<user ID>): after
   * a key change, it may be another user's. What the app also showed stays.
   */
  async forgetWeb(keep: string | null | Promise<string | null> = null): Promise<void> {
    await this.forgetAll("web", await keep);
  }

  /** Forgets what the app showed, after the source is set to zotero.org alone: nothing will keep it current. */
  forgetApp(): Promise<void> {
    return this.forgetAll("app", null);
  }

  private async forgetAll(side: Side, keep: string | null): Promise<void> {
    await (this.loaded ??= this.load());
    // A sync under way may be reading for what's forgotten: stop it saving what it read.
    this.generation++;
    for (const lib of [...this.libraries.values()]) {
      if (lib.record[side] !== null && lib.record[side] !== keep) await this.forget(lib, side);
    }
    this.ready = this.libraries.size > 0;
    this.changed();
  }

  destroy(): void {
    this.destroyed = true;
    this.generation++;
    this.listeners.clear();
    this.syncListeners.clear();
    this.libraries.clear();
    this.flat = null;
  }

  private active = 0;
  private waiting: (() => void)[] = [];

  /** Runs one request once fewer than MAX_REQUESTS are in flight. */
  private async limit<T>(request: () => Promise<T>): Promise<T> {
    while (this.active >= MAX_REQUESTS) await new Promise<void>((go) => this.waiting.push(go));
    this.active++;
    try {
      return await request();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /** The server, with every request a sync makes going through limit(). */
  private throttled(server: CacheServer): CacheServer {
    type Since = Parameters<NonNullable<CacheServer["changedSince"]>>;
    type Deleted = Parameters<NonNullable<CacheServer["deletedSince"]>>;
    return Object.assign(Object.create(server) as CacheServer, {
      versions: (...a: Parameters<CacheServer["versions"]>) => this.limit(() => server.versions(...a)),
      items: (...a: Parameters<CacheServer["items"]>) => this.limit(() => server.items(...a)),
      page: (...a: Parameters<CacheServer["page"]>) => this.limit(() => server.page(...a)),
      recent: (...a: Parameters<CacheServer["recent"]>) => this.limit(() => server.recent(...a)),
      changedSince: server.changedSince && ((...a: Since) => this.limit(() => server.changedSince!(...a))),
      deletedSince: server.deletedSince && ((...a: Deleted) => this.limit(() => server.deletedSince!(...a))),
      account: server.account && (() => this.limit(() => server.account!())),
      groups: () => this.limit(() => server.groups()),
    });
  }

  private changed(): void {
    this.flat = null;
    this.listeners.forEach((l) => l());
  }

  private async run(): Promise<void> {
    // Zotero moving midway has the sync run again from where it went, a few times at most.
    for (let moves = 0; ; ) {
      this.again = false;
      this.moved = false;
      try {
        await this.sync();
      } catch (e) {
        // A sync asked for by sourceChanged() still runs, even when this one failed.
        if (!(this.again || (this.moved && moves++ < 2)) || this.destroyed) throw e;
        continue;
      }
      if (!(this.again || (this.moved && moves++ < 2)) || this.destroyed) return;
    }
  }

  private async load(): Promise<void> {
    try {
      await this.read();
    } finally {
      // Even with nothing saved: views waiting on the saved copy stop waiting.
      this.opened = true;
      this.changed();
    }
  }

  private async read(): Promise<void> {
    const generation = this.generation;
    let records: LibraryRecord[] = [];
    try {
      records = await this.store.load();
    } catch {
      // Unreadable (storage off, say): fill from Zotero as if new.
    }
    for (const record of records) {
      if (record.format !== CACHE_FORMAT) {
        // Refilled in the current format if still wanted; dropped either way.
        await this.store.remove(record.id).catch(() => {});
        continue;
      }
      const lib = await this.open(record);
      if (generation !== this.generation) return;
      this.libraries.set(record.id, lib);
    }
    if (this.libraries.size) this.ready = true;
  }

  /** Builds what searches need from a saved library, a slice at a time so Obsidian stays responsive. */
  private async open(record: LibraryRecord): Promise<Library> {
    const lib: Library = { record, entries: new Map(), folded: new Map(), unsaved: new Set() };
    let n = 0;
    for (const [key, paper] of record.papers.records) {
      lib.entries.set(key, paperEntry(record, key, paper));
      if (++n % SLICE === 0) await pause();
    }
    for (const [key, h] of record.highlights.records) {
      lib.folded.set(key, foldHighlight(h));
      if (++n % SLICE === 0) await pause();
    }
    return lib;
  }

  private async sync(): Promise<void> {
    await (this.loaded ??= this.load());
    const generation = this.generation;
    const raw = this.server();
    if (!raw || this.destroyed) return;
    const server = this.throttled(raw);
    let groups: { id: string; name: string }[] | null = null;
    let groupsError: unknown = null;
    try {
      groups = await server.groups();
    } catch (e) {
      groupsError = e;
    }
    if (generation !== this.generation) return;
    const source = server.id();
    // Not known yet, or the app out of reach (the router may have just moved back to it, or it's
    // still starting): the copy is searched as it is, and the next sync catches up.
    if (source === null || (!server.web && isUnavailable(groupsError))) {
      if (groupsError) throw this.fail(groupsError);
      return;
    }
    const side: Side = server.web ? "web" : "app";
    if (this.refetch && groups) {
      // Reload, now that this Zotero answers: everything is fetched again from it, from empty.
      this.refetch = false;
      const gone = [...this.libraries.keys()];
      this.libraries.clear();
      this.ready = false;
      this.changed();
      for (const id of gone) await this.store.remove(id).catch(() => {});
      if (generation !== this.generation) return;
    }
    if (groups) {
      // A group this Zotero no longer lists (left, or the key can't read it): what only it showed goes.
      const listed = new Set(groups.map((g) => g.id));
      for (const lib of [...this.libraries.values()]) {
        if (lib.record.id === "" || listed.has(lib.record.id) || lib.record[side] === null) continue;
        await this.forget(lib, side);
        if (generation !== this.generation) return;
      }
    }
    const wanted = new Map<string, string | null>([["", null]]);
    if (groups) {
      for (const g of groups) wanted.set(g.id, g.name);
    } else {
      // No group list: those this Zotero synced before.
      for (const [id, lib] of this.libraries) if (id !== "" && lib.record[side] !== null) wanted.set(id, lib.record.name);
    }
    // Asked alongside: only the personal library waits for it, so a slow zotero.org holds up nothing else.
    const account: Promise<string | null | undefined> = server.account ? server.account().catch(() => undefined) : Promise.resolve(undefined);
    const results = await Promise.allSettled(
      [...wanted].map(([id, name]) => this.syncLibrary(server, side, source, id, name, account, generation)),
    );
    this.filling = null;
    if (generation !== this.generation) return;
    // Zotero moved (to the web, or another profile) midway: not an error, and run() syncs again
    // from where it went. Other libraries' errors still count.
    const isMoved = (r: PromiseSettledResult<void>) => r.status === "rejected" && r.reason instanceof SourceMoved;
    this.moved = results.some(isMoved);
    const failure =
      results.find((r): r is PromiseRejectedResult => r.status === "rejected" && !isMoved(r)) ??
      (groupsError ? { status: "rejected" as const, reason: groupsError } : undefined);
    if (failure) {
      this.fail(failure.reason);
      // A group that can't be read shouldn't hide the others, so fail only when nothing synced.
      if (!this.moved && results.every((r) => r.status === "rejected")) {
        this.changed();
        throw failure.reason;
      }
    } else {
      this.lastError = null;
    }
    this.ready = this.libraries.size > 0 || this.ready;
    this.changed();
    this.syncedAt = Date.now();
    const edited = this.edited;
    this.edited = { papers: [], highlights: [] };
    this.syncListeners.forEach((l) => l(edited));
  }

  private async syncLibrary(
    server: CacheServer,
    side: Side,
    source: string,
    id: string,
    name: string | null,
    accountAsked: Promise<string | null | undefined>,
    generation: number,
  ): Promise<void> {
    // Overtaken (say by forgetWeb) before it started: change nothing.
    if (generation !== this.generation) return;
    let lib = this.libraries.get(id);
    if (lib && lib.record[side] !== null && lib.record[side] !== source) {
      // Another app profile or zotero.org user: what only the old one showed goes.
      await this.forget(lib, side);
      if (generation !== this.generation) return;
      lib = this.libraries.get(id);
    }
    if (!lib) {
      lib = { record: emptyRecord(id, name), entries: new Map(), folded: new Map(), unsaved: new Set() };
      this.libraries.set(id, lib);
    }
    const { record } = lib;
    if (id === "") {
      // The personal library is the key's user's on zotero.org, and the app's account's in the app:
      // once the app is known to be signed in to another account, zotero.org's items stay out.
      const account = side === "app" ? await accountAsked : undefined;
      if (generation !== this.generation) return;
      if (account !== undefined && record.appAccount !== account) {
        // The app's from now on, so forgetting zotero.org's items keeps the library.
        record.app = source;
        record.appAccount = account;
        if (record.web !== null && record.web !== account) await this.forget(lib, "web");
        await this.save(lib, []);
        if (generation !== this.generation) return;
      }
      if (side === "web" && record.app !== null && record.appAccount !== undefined && record.appAccount !== source) {
        if (record.web !== null) await this.forget(lib, "web");
        return;
      }
    }
    record[side] = source;
    if (record.name !== name) {
      record.name = name;
      for (const [key, paper] of record.papers.records) lib.entries.set(key, paperEntry(record, key, paper));
      this.changed();
    }
    if (side === "web" && record.webVersion !== null && server.changedSince && server.deletedSince) {
      await this.syncSince(server, source, lib, generation);
    } else {
      await this.syncLists(server, side, source, lib, generation);
    }
  }

  /**
   * Compares every item's version with Zotero's lists and fetches what differs: a fill, and every
   * sync from the app, whose lists cost little.
   */
  private async syncLists(server: CacheServer, side: Side, source: string, lib: Library, generation: number): Promise<void> {
    const { record } = lib;
    const groupId = record.id || null;
    const localVersions = server.localVersions();
    // Library version first: anything edited while the items load gets a newer one and is caught next time.
    const papers = await server.versions(groupId, "papers", localVersions ? record[VERSION[side]] : null);
    if (generation !== this.generation || !papers) return;
    const [highlights, files] = await Promise.all([
      server.versions(groupId, "highlights", null),
      server.versions(groupId, "files", null),
    ]);
    if (generation !== this.generation) return;
    // Before anything is dropped: another profile's lists say nothing about this one's items.
    checkSource(server, source);
    const lists: Record<Kind, Map<string, number>> = {
      papers: new Map(Object.entries(papers.versions)),
      highlights: new Map(Object.entries(highlights?.versions ?? {})),
      files: new Map(Object.entries(files?.versions ?? {})),
    };
    // zotero.org filling a library the app filled: only what the copy lacks is fetched. Edits made
    // elsewhere that the app hasn't synced yet wait for it.
    const gaps = side === "web" && !!record.appFilled;
    const filled = !!record[FILLED[side]];
    let complete = true;
    /** Whether any kind changed, so the record needs saving */
    let touched = false;
    for (const kind of KINDS) {
      let listed = lists[kind];
      if (kind === "files") {
        // Only files that hold highlights: Zotero is slow to send attachments (a few ms each), and
        // a big library has thousands without any.
        const needed = new Set([...record.highlights.records.values()].map((h) => h.file));
        listed = new Map([...listed].filter(([key]) => needed.has(key)));
      }
      const store = record[kind];
      const versions = store[side];
      let changed = false;
      // Shown by this Zotero before and no longer listed: deleted there. What only the other showed stays.
      for (const key of [...versions.keys()]) {
        if (listed.has(key)) continue;
        versions.delete(key);
        if (this.remove(lib, kind, key)) changed = true;
        if (side === "web") this.dropAppVersion(record, kind, key);
      }
      if (gaps) {
        // What the copy has is taken as is; only what it lacks is fetched.
        for (const [key, v] of listed) {
          // Only keys zotero.org hasn't listed before: one it has, at another version, changed since.
          if (versions.has(key) || !(store.records.has(key) || store.app.has(key))) continue;
          versions.set(key, v);
          changed = true;
        }
      }
      const isStale = ([key, v]: [string, number]) => versions.get(key) !== v;
      let stale = [...listed].filter(isStale);
      // A first fill, or one resumed after it stopped partway: show how far it has got.
      const fill = stale.length > 0 && (versions.size === 0 || stale.length > server.pageSize);
      if (fill) this.filling = { done: this.filling?.done ?? 0, total: (this.filling?.total ?? 0) + stale.length };
      const landed = (n: number) => {
        if (fill && this.filling) this.filling.done = Math.min(this.filling.done + n, this.filling.total);
        changed = true;
        this.ready = true;
        this.changed();
      };
      // Many to fetch (a fill): pages are far cheaper than keys. Pages can shift as items change
      // meanwhile, so what they miss is fetched by key below.
      if (kind !== "files" && stale.length > server.pageSize) {
        // Pages run newest first, and a first fill that stopped partway has the newest already:
        // start about where it stopped (a page early, as items may have moved up meanwhile). Many
        // edits in a filled library are the newest, so those start at the top.
        const known = filled ? 0 : listed.size - stale.length;
        for (let start = Math.max(0, known - server.pageSize); ; start += server.pageSize * PARALLEL) {
          const starts = Array.from({ length: PARALLEL }, (_, i) => start + i * server.pageSize);
          const pages = await Promise.all(starts.map((s) => server.page(groupId, kind, s, server.pageSize)));
          if (generation !== this.generation) return;
          // Before applying, so another Zotero's items never join this copy.
          checkSource(server, source);
          let n = 0;
          for (const item of pages.flat()) {
            // Added after the list was read: the next sync has it.
            if (!listed.has(item.key) || versions.get(item.key) === item.version) continue;
            versions.set(item.key, item.version);
            this.apply(lib, kind, item, side);
            n++;
          }
          landed(n);
          if (pages.some((p) => p.length < server.pageSize) || n === 0) break;
        }
        stale = [...listed].filter(isStale);
      }
      // Newest first, so a long fill brings the recent ones first.
      stale.sort((a, b) => b[1] - a[1]);
      const batches: string[][] = [];
      for (let i = 0; i < stale.length; i += server.batch) batches.push(stale.slice(i, i + server.batch).map(([key]) => key));
      for (let i = 0; i < batches.length; i += PARALLEL) {
        const round = batches.slice(i, i + PARALLEL);
        const answers = await Promise.all(round.map((keys) => server.items(groupId, kind, keys)));
        if (generation !== this.generation) return;
        checkSource(server, source);
        round.forEach((keys, j) => {
          const wanted = new Set(keys);
          for (const item of answers[j]) {
            if (!wanted.delete(item.key)) continue;
            versions.set(item.key, item.version);
            this.apply(lib, kind, item, side);
          }
          // Listed but not sent: deleted meanwhile, or no longer this kind. The next sync looks again.
          for (const key of wanted) {
            complete = false;
            this.remove(lib, kind, key);
            if (side === "web") this.dropAppVersion(record, kind, key);
          }
        });
        landed(round.reduce((n, keys) => n + keys.length, 0));
      }
      if (!localVersions) {
        // Zotero 7–9 bump versions only at sync: look at what was edited lately, a moved file too.
        const recent = await server.recent(groupId, kind, RECENT);
        if (generation !== this.generation) return;
        checkSource(server, source);
        for (const item of recent) {
          if (!listed.has(item.key)) continue;
          const known = store.records.get(item.key);
          if (kind === "files") {
            if (known === (item.data.parentItem ?? null)) continue;
          } else if (
            // Unchanged, or a top-level note or file that holds no record.
            known === undefined
              ? versions.get(item.key) === item.version
              : dateOf(known) === (item.data.dateModified ?? "")
          ) {
            continue;
          }
          versions.set(item.key, item.version);
          this.apply(lib, kind, item, side);
          changed = true;
        }
      }
      touched ||= changed;
      if (changed && generation === this.generation) {
        // Saved as each kind finishes, so a fill cut short picks up where it stopped. Only that
        // kind: a big library's whole record is megabytes.
        await this.save(lib, [kind]);
        if (generation !== this.generation) return;
        this.changed();
      }
    }
    if (generation !== this.generation) return;
    const version = complete ? papers.version : null;
    if (version === record[VERSION[side]] && filled && !touched) return;
    record[VERSION[side]] = version;
    record[FILLED[side]] = true;
    await this.save(lib, []);
  }

  /**
   * Fetches what changed on zotero.org since its checkpoint, and drops what was deleted: how the web
   * keeps a copy current, which costs a few small requests rather than every key's version.
   */
  private async syncSince(server: CacheServer, source: string, lib: Library, generation: number): Promise<void> {
    const { record } = lib;
    const groupId = record.id || null;
    const since = record.webVersion!;
    const papers = await server.changedSince!(groupId, "papers", since);
    if (generation !== this.generation || !papers) return;
    const [highlights, files, deleted] = await Promise.all([
      server.changedSince!(groupId, "highlights", since),
      server.changedSince!(groupId, "files", since),
      server.deletedSince!(groupId, since),
    ]);
    if (generation !== this.generation) return;
    const touched = new Set<Kind>();
    for (const key of deleted) {
      for (const kind of KINDS) {
        // The app's version goes too: if the app still has it (it hasn't synced the deletion, or
        // kept a newer edit), it fetches it back, as that's what the app shows.
        record[kind].web.delete(key);
        this.dropAppVersion(record, kind, key);
        this.remove(lib, kind, key);
        // Saved even if already gone here: a sync cut short may have dropped it unsaved.
        touched.add(kind);
      }
    }
    const lists: Record<Kind, string[]> = {
      papers: Object.keys(papers.versions),
      highlights: Object.keys(highlights?.versions ?? {}),
      files: Object.keys(files?.versions ?? {}),
    };
    for (const kind of KINDS) {
      let keys = lists[kind];
      if (kind === "files") {
        // Files that hold highlights: those that changed, and unknown ones the highlights just
        // fetched are on (not every unknown one each time: a file in the trash is never sent).
        const needed = new Set([...record.highlights.records.values()].map((h) => h.file));
        const fresh = lists.highlights.map((k) => record.highlights.records.get(k)?.file).filter((f) => f !== undefined);
        keys = [...new Set([...keys.filter((k) => needed.has(k)), ...fresh.filter((k) => !record.files.records.has(k))])];
      }
      const batches: string[][] = [];
      for (let i = 0; i < keys.length; i += server.batch) batches.push(keys.slice(i, i + server.batch));
      for (let i = 0; i < batches.length; i += PARALLEL) {
        const round = batches.slice(i, i + PARALLEL);
        const answers = await Promise.all(round.map((b) => server.items(groupId, kind, b)));
        if (generation !== this.generation) return;
        checkSource(server, source);
        round.forEach((b, j) => {
          const wanted = new Set(b);
          for (const item of answers[j]) {
            if (!wanted.delete(item.key)) continue;
            record[kind].web.set(item.key, item.version);
            this.apply(lib, kind, item, "web");
          }
          // Changed but not sent: moved to the trash, or no longer this kind.
          for (const key of wanted) {
            record[kind].web.delete(key);
            this.remove(lib, kind, key);
            this.dropAppVersion(record, kind, key);
          }
        });
        touched.add(kind);
        this.changed();
      }
    }
    if (generation !== this.generation) return;
    // Lists and version in one write, so a saved version never runs ahead of its lists.
    // No version in the answer: keep the old one, so this comes again rather than a full refill.
    if (papers.version !== null) record.webVersion = papers.version;
    await this.save(lib, [...touched]);
    if (touched.size) this.changed();
  }

  /**
   * After zotero.org drops an item: the app fetches it back if it still has it (it hasn't synced the
   * deletion, or holds a newer edit), as that's what the app shows. Its list is read in full next
   * time, rather than skipped as unchanged.
   */
  private dropAppVersion(record: LibraryRecord, kind: Kind, key: string): void {
    if (record[kind].app.delete(key)) record.appVersion = null;
  }

  /**
   * Forgets what one Zotero showed in a library: its versions, and the items only it showed. A
   * library neither Zotero holds any more is dropped, here and saved.
   */
  private async forget(lib: Library, side: Side): Promise<void> {
    const { record } = lib;
    const other = OTHER[side];
    for (const kind of KINDS) {
      const store = record[kind];
      store[side] = new Map();
      for (const [key, held] of [...store.records]) {
        if (!store[other].has(key)) this.remove(lib, kind, key);
        // Kept for zotero.org alone: the app's edits no longer hold zotero.org's back.
        else if (side === "app" && held && typeof held === "object") (held as { web?: true }).web = true;
      }
    }
    record[side] = null;
    record[VERSION[side]] = null;
    record[FILLED[side]] = false;
    if (side === "app") record.appAccount = undefined;
    this.changed();
    if (record[other] === null) {
      if (this.libraries.get(record.id) === lib) this.libraries.delete(record.id);
      await this.store.remove(record.id).catch(() => {});
    } else {
      await this.save(lib, KINDS);
    }
  }

  private apply(lib: Library, kind: Kind, item: RawItem, side: Side): void {
    const { record } = lib;
    const { data } = item;
    const dateModified = data.dateModified ?? "";
    // zotero.org doesn't replace newer content from the app (edits not uploaded yet). A tie applies,
    // as a tag rename doesn't move dateModified, and still counts as the app's: it's the same edit.
    const fromApp = (held: { dateModified: string; web?: true } | undefined) => side === "web" && !!held && !held.web;
    const older = (held: { dateModified: string; web?: true } | undefined) => fromApp(held) && held!.dateModified > dateModified;
    const noteEdit = (list: ItemRef[], held: { dateModified: string } | undefined) => {
      if (held && held.dateModified !== dateModified) list.push({ groupId: record.id || null, key: item.key });
    };
    const flag = (held: { dateModified: string; web?: true } | undefined) =>
      side === "web" && !(fromApp(held) && held!.dateModified === dateModified) ? { web: true as const } : {};
    // In the trash: no longer searched (zotero.org's by-key answers leave these out, but don't rely on it).
    if (data.deleted) {
      if (kind === "files") record.files.records.delete(item.key);
      else this.remove(lib, kind, item.key);
      if (side === "web") this.dropAppVersion(record, kind, item.key);
      return;
    }
    if (kind === "files") {
      if (data.itemType === "attachment") record.files.records.set(item.key, data.parentItem ?? null);
      else record.files.records.delete(item.key);
    } else if (kind === "papers") {
      // Standalone notes and files are top-level too: their versions are kept, so they aren't
      // fetched again, but they're no papers.
      if (data.itemType === "note" || data.itemType === "attachment" || !item.csljson) {
        this.remove(lib, kind, item.key);
        return;
      }
      const held = record.papers.records.get(item.key);
      if (older(held)) return;
      noteEdit(this.edited.papers, held);
      const paper: CachedPaper = { csl: compactCsl(item.csljson), dateModified, ...flag(held) };
      record.papers.records.set(item.key, paper);
      lib.entries.set(item.key, paperEntry(record, item.key, paper));
    } else {
      if (data.itemType !== "annotation" || !data.parentItem) {
        this.remove(lib, kind, item.key);
        return;
      }
      const held = record.highlights.records.get(item.key);
      if (older(held)) return;
      noteEdit(this.edited.highlights, held);
      const h: CachedHighlight = {
        type: data.annotationType ?? "",
        text: (data.annotationText ?? "").trim(),
        comment: (data.annotationComment ?? "").trim(),
        tags: (data.tags ?? []).map((t) => t.tag).join(" "),
        pageLabel: (data.annotationPageLabel ?? "").trim(),
        file: data.parentItem,
        dateModified,
        ...flag(held),
      };
      record.highlights.records.set(item.key, h);
      lib.folded.set(item.key, foldHighlight(h));
    }
  }

  /**
   * Saves the library's own fields and these lists, with any list an earlier save failed to write,
   * all in one write: a saved version never runs ahead of the lists it covers.
   */
  private async save(lib: Library, kinds: readonly Kind[]): Promise<void> {
    const all = [...new Set([...kinds, ...lib.unsaved])];
    try {
      await this.store.save(lib.record, all);
      for (const kind of all) lib.unsaved.delete(kind);
    } catch {
      for (const kind of all) lib.unsaved.add(kind);
    }
  }

  /** Returns true if there was a record to remove. */
  private remove(lib: Library, kind: Kind, key: string): boolean {
    const had = lib.record[kind].records.delete(key);
    if (kind === "papers") lib.entries.delete(key);
    if (kind === "highlights") lib.folded.delete(key);
    return had;
  }

  private fail(e: unknown): unknown {
    this.lastError = e instanceof ZoteroError ? e.message : String(e);
    return e;
  }
}

/** Stops a sync whose Zotero moved midway; not an error to report. */
class SourceMoved extends Error {}

/** Zotero moved to the web, or the app restarted on another profile: what came since isn't this source's. */
function checkSource(server: CacheServer, source: string): void {
  if (server.id() !== source || !server.inUse()) throw new SourceMoved();
}

function pause(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function emptyRecord(id: string, name: string | null): LibraryRecord {
  const kind = () => ({ app: new Map(), web: new Map(), records: new Map() });
  return {
    format: CACHE_FORMAT,
    id,
    name,
    app: null,
    appVersion: null,
    web: null,
    webVersion: null,
    papers: kind(),
    highlights: kind(),
    files: kind(),
  };
}

function paperEntry(record: LibraryRecord, key: string, paper: CachedPaper): PickerEntry {
  return toEntry({ ref: { groupId: record.id || null, key }, csl: paper.csl }, record.name, paper.dateModified);
}

function foldHighlight(h: CachedHighlight): string {
  return ` ${fold(`${h.text} ${h.comment} ${h.tags}`)} `;
}

function dateOf(record: unknown): string | undefined {
  return (record as { dateModified?: string } | undefined)?.dateModified;
}

/** The CSL fields the picker shows, matches and puts in link text; a fraction of the whole. */
export function compactCsl(csl: CslItem): CslItem {
  const names = (list?: CslName[]) =>
    list?.map((n) => {
      const out: CslName = {};
      if (n.family) out.family = n.family;
      if (n.given) out.given = n.given;
      if (n.literal) out.literal = n.literal;
      return out;
    });
  const out: CslItem = { id: csl.id };
  if (csl.title) out.title = csl.title;
  const author = names(csl.author);
  if (author?.length) out.author = author;
  const editor = names(csl.editor);
  if (editor?.length) out.editor = editor;
  for (const field of ["container-title", "container-title-short", "journalAbbreviation"] as const) {
    if (csl[field]) out[field] = csl[field];
  }
  const parts = csl.issued?.["date-parts"]?.[0];
  if (parts?.[0]) out.issued = { "date-parts": [[parts[0]]] };
  else if (csl.issued?.literal) out.issued = { literal: csl.issued.literal };
  return out;
}
