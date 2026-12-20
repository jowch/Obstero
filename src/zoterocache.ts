/**
 * What the pickers search, kept on this device: each library's papers (only the fields the picker
 * shows and matches), its highlights, and which paper each file belongs to. One Zotero at a time
 * keeps it current (the authority): the app when it answers, else the web. Pure apart from the
 * store it is given, so it runs in tests.
 *
 * Filling and updating are the same step. Zotero lists every item's version in one cheap request;
 * anything whose version differs from the copy here is fetched by key, and anything no longer
 * listed is dropped. A library whose version hasn't moved answers 304 and costs nothing more.
 */
import type { AnnotationData, AnnotationInfo } from "./annotations.ts";
import type { CslItem, CslName } from "./csl.ts";
import { ZoteroError, isUnavailable } from "./csl.ts";
import { type PickerEntry, fold, search, toEntry, tokens } from "./search.ts";

/** Bumped when what a saved library holds changes shape, so an old copy is refilled rather than read. */
export const CACHE_FORMAT = 3;

/** The three lists a library keeps: top-level items, annotations and attachments. */
export type Kind = "papers" | "highlights" | "files";

/** An item as Zotero sends it, with its CSL-JSON parsed (top-level items only). */
export interface RawItem {
  key: string;
  version: number;
  data: AnnotationData & { dateModified?: string; tags?: { tag: string }[] };
  csljson?: CslItem;
}

export interface CachedPaper {
  csl: CslItem;
  dateModified: string;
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
}

interface KindStore<R> {
  /** Every key Zotero listed, with the version this copy holds; skipped items (notes, say) too */
  versions: Map<string, number>;
  records: Map<string, R>;
}

/** One library as saved: the unit of an IndexedDB record. */
export interface LibraryRecord {
  format: number;
  /** Group ID, or "" for the personal library */
  id: string;
  name: string | null;
  /** The Zotero the versions came from (CacheServer.id): versions from another mean nothing */
  authority: string;
  /** The library's version once everything up to it is in, else null (a fill not finished) */
  version: number | null;
  /** Whether a sync from this authority has finished at least once */
  filled?: boolean;
  /**
   * The Zotero whose numbering the per-item versions use, if not the authority: after the web
   * takes over from the app, the app's versions are kept for its return, and items fetched from the
   * web are stored as -1, so the app fetches them again.
   */
  versionsFrom?: string;
  /** While the app is in charge: the newest zotero.org version of this library the app was seen to have */
  webNoted?: { user: string; version: number };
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
  /** The source setting puts the app first (auto): the web doesn't replace what the app filled */
  appFirst: boolean;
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
   * The app, in auto mode with an API key: a zotero.org version of the library that the app, still
   * at appVersion, has everything up to, and whose library it is; null if there's none now
   */
  webVersion?(groupId: string | null, appVersion: number): Promise<{ user: string; version: number } | null>;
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
/** How often to note zotero.org's version while the app is in charge, per library */
const NOTE_EVERY_MS = 60_000;

export class ZoteroCache {
  /** True once there is something to search: a saved copy, or a library synced */
  ready = false;
  lastError: string | null = null;
  /** By group ID; "" is the personal library */
  private libraries = new Map<string, Library>();
  private loaded: Promise<void> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  /** Set by reload(): the next sync forgets every version, so everything is fetched again */
  private refetch = false;
  /** Bumped by forgetWeb() and destroy(), so a sync started before stops applying what it reads */
  private generation = 0;
  private listeners = new Set<() => void>();
  private flat: PickerEntry[] | null = null;
  /** A first fill under way: items fetched and to fetch */
  private filling: { done: number; total: number } | null = null;
  private destroyed = false;

  /** The Zotero to sync from now, or null when none may be used */
  private server: () => CacheServer | null;
  private store: CacheStore;

  private now: () => number;
  /** When zotero.org's version was last asked for, by library */
  private webAsked = new Map<string, number>();

  constructor(server: () => CacheServer | null, store: CacheStore, now: () => number = Date.now) {
    this.server = server;
    this.store = store;
    this.now = now;
  }

  /** Hears when what a search would find changes: as a fill goes along, and after each sync. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Papers matching every word of the query, best first. */
  search(query: string, limit?: number): PickerEntry[] {
    this.flat ??= this.searchable().flatMap((lib) => [...lib.entries.values()]);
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
    for (const lib of this.searchable()) {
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
    const lib = this.libraries.get(ref.groupId ?? "");
    return lib && this.searchable().includes(lib) ? lib.entries.get(ref.key) : undefined;
  }

  /** While forgetWeb() waits to learn the new key's user, copies from zotero.org are hidden. */
  private hidingWeb = 0;

  private searchable(): Library[] {
    const all = [...this.libraries.values()];
    return this.hidingWeb ? all.filter((lib) => !lib.record.authority.startsWith("web:")) : all;
  }

  get size(): number {
    let n = 0;
    for (const lib of this.searchable()) n += lib.entries.size;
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

  /** The source moved (the app came back, say): sync again after any sync under way. */
  sourceChanged(): Promise<void> {
    if (this.running) this.again = true;
    return this.refresh();
  }

  /**
   * Fetches everything again from the Zotero in use. What is cached stays searchable until
   * replaced, and stays saved if Zotero can't be reached.
   */
  reload(): Promise<void> {
    this.refetch = true;
    return this.sourceChanged();
  }

  /**
   * Drops, here and saved, every library read from zotero.org except as `keep` (web:<user ID>):
   * after a key change, the rest may be another user's.
   */
  async forgetWeb(keep: string | null | Promise<string | null> = null): Promise<void> {
    // Hidden at once, while zotero.org says whose the new key is.
    this.hidingWeb++;
    this.changed();
    try {
      const user = await keep;
      await (this.loaded ??= this.load());
      // A sync under way may hold one of them: stop it saving it back.
      this.generation++;
      const gone: string[] = [];
      for (const [id, lib] of this.libraries) {
        const { record } = lib;
        if (!record.authority.startsWith("web:") || record.authority === user) continue;
        if (record.versionsFrom && !record.versionsFrom.startsWith("web:")) {
          // The app's copy, handed over to zotero.org: it's the app's again (what came from the web
          // is refetched from it), not the old key's.
          record.authority = record.versionsFrom;
          record.version = null;
          record.webNoted = undefined;
          // What came from the web with the old key goes; the app fetches it again.
          for (const kind of KINDS) {
            for (const [key, v] of [...record[kind].versions]) {
              if (v !== -1) continue;
              record[kind].versions.delete(key);
              this.remove(lib, kind, key);
            }
          }
          await this.save(lib, KINDS);
        } else {
          gone.push(id);
        }
      }
      for (const id of gone) this.libraries.delete(id);
      this.ready = this.libraries.size > 0;
      for (const id of gone) await this.store.remove(id).catch(() => {});
    } finally {
      this.hidingWeb--;
      this.changed();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.generation++;
    this.listeners.clear();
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

  /** Reloads so far: a version check from before one doesn't count (see noteWeb) */
  private reloads = 0;
  /** The zotero.org version checks queued (see noteWeb) */
  private noting: Promise<void> = Promise.resolve();

  /** Set by a sync that Zotero moved away from midway */
  private moved = false;

  private async load(): Promise<void> {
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
    if (this.libraries.size) {
      this.ready = true;
      this.changed();
    }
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
    if (this.refetch) {
      this.refetch = false;
      for (const { record } of this.libraries.values()) {
        record.version = null;
        // Not a hand-over either: everything comes again.
        record.webNoted = undefined;
        // Filled again by whichever Zotero is in use, zotero.org too if it stands in.
        record.filled = false;
        // And a new one can be noted at once.
        this.webAsked.delete(record.id);
        for (const kind of KINDS) record[kind].versions = new Map();
      }
      this.reloads++;
    }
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
    const authority = server.id();
    // No authority yet, or the app out of reach (the router may have just moved back to it): change
    // nothing, as a library marked the app's now would have to be handed over again. That includes
    // an app too slow to answer just after it starts: the copy is searched as it is, and the next
    // sync (the next picker opened) takes it back once the app answers.
    if (authority === null || (!server.web && isUnavailable(groupsError))) {
      if (groupsError) throw this.fail(groupsError);
      return;
    }
    // While the app is away, the web stands in for a library the app filled only from a version
    // noted while the app was in charge (see handoffVersion): then just what changed since is
    // fetched. Without one, the app's copy is searched as it is until the app is back. Nor does the
    // web's group list (a key may read fewer groups) prune what the app read.
    const standIn = server.web && server.appFirst;
    // The app's copy: read from it, or handed over to the web from it.
    const fromApp = (lib: Library) =>
      !lib.record.authority.startsWith("web:") || (!!lib.record.versionsFrom && !lib.record.versionsFrom.startsWith("web:"));
    let wanted: Map<string, string | null>;
    if (groups && !(standIn && [...this.libraries.values()].some(fromApp))) {
      wanted = new Map([["", null], ...groups.map((g): [string, string] => [g.id, g.name])]);
      for (const id of [...this.libraries.keys()]) {
        if (wanted.has(id)) continue;
        this.libraries.delete(id);
        await this.store.remove(id).catch(() => {});
        this.changed();
      }
    } else {
      // The personal library, the groups already known, and any the web lists. A copy from
      // zotero.org of a group this key can't read is dropped: nothing can update it.
      const readable = new Set(groups?.map((g) => g.id) ?? []);
      for (const [id, lib] of [...this.libraries]) {
        if (!groups || id === "" || readable.has(id) || fromApp(lib)) continue;
        this.libraries.delete(id);
        await this.store.remove(id).catch(() => {});
        this.changed();
      }
      wanted = new Map([
        ["", null],
        ...[...this.libraries].map(([id, lib]): [string, string | null] => [id, lib.record.name]),
        ...(groups ?? []).map((g): [string, string] => [g.id, g.name]),
      ]);
    }
    const results = await Promise.allSettled(
      [...wanted]
        .filter(([id]) => {
          const lib = this.libraries.get(id);
          // Handed over only if the key still reads it: else the app's copy stays as it is.
          const listed = id === "" || !groups || groups.some((g) => g.id === id);
          return !(standIn && lib && fromApp(lib) && (!listed || (lib.record.filled && this.handoffVersion(lib.record, authority) === null)));
        })
        .map(([id, name]) => this.syncLibrary(server, authority, id, name, generation)),
    );
    this.filling = null;
    if (generation !== this.generation) return;
    // Standing in with nothing to fill: a web error here is no news, the app's copy is in use.
    if (standIn && !results.length) {
      this.lastError = null;
      return;
    }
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
    this.ready = true;
    this.changed();
  }

  private async syncLibrary(
    server: CacheServer,
    authority: string,
    id: string,
    name: string | null,
    generation: number,
  ): Promise<void> {
    // Overtaken (say by forgetWeb) before it started: change nothing.
    if (generation !== this.generation) return;
    let lib = this.libraries.get(id);
    if (!lib) {
      lib = { record: emptyRecord(id, name, authority), entries: new Map(), folded: new Map(), unsaved: new Set() };
      this.libraries.set(id, lib);
    }
    const { record } = lib;
    if (record.authority !== authority) {
      const from = record.authority;
      const sameKind = from.startsWith("web:") === authority.startsWith("web:");
      const handoff = server.web && server.appFirst && !sameKind && record.filled ? this.handoffVersion(record, authority) : null;
      // Another web user or app profile is another library: start empty. Between the app and the
      // web, which hold the same synced library, what is here stays searchable until replaced.
      // Back from the web to another app profile than the one the copy came from: another library too.
      const otherApp =
        !sameKind &&
        !authority.startsWith("web:") &&
        !!record.versionsFrom &&
        !record.versionsFrom.startsWith("web:") &&
        record.versionsFrom !== authority;
      if (sameKind || otherApp) {
        for (const kind of KINDS) for (const key of [...record[kind].records.keys()]) this.remove(lib, kind, key);
        // A version noted for another app profile or web user says nothing about this one.
        record.webNoted = undefined;
        this.changed();
      }
      record.versionsFrom ??= from;
      record.authority = authority;
      if (handoff !== null) {
        // The web takes over from the app: only what changed on zotero.org since is fetched.
        record.version = handoff;
      } else if (!sameKind && record.versionsFrom === authority) {
        // Back to the Zotero the versions are from: compare its lists, refetching what differs.
        record.version = null;
      } else {
        // Another Zotero counts versions its own way: fetch everything from it again.
        record.version = null;
        record.filled = false;
        record.versionsFrom = authority;
        record.webNoted = undefined;
        for (const kind of KINDS) record[kind].versions = new Map();
      }
      // Saved now, so another user's items don't stay on this device if the new one can't be read.
      await this.save(lib, KINDS);
      if (generation !== this.generation) return;
    }
    if (record.name !== name) {
      record.name = name;
      for (const [key, paper] of record.papers.records) lib.entries.set(key, paperEntry(record, key, paper));
      this.changed();
    }
    if (server.web && record.version !== null && server.changedSince && server.deletedSince) {
      await this.syncSince(server, authority, lib, generation);
    } else {
      await this.syncLists(server, authority, lib, generation);
    }
    // Not awaited: a slow or unreachable zotero.org mustn't hold up the app's sync.
    // One at a time, and outside the request cap, so a slow zotero.org never holds up the app's syncs.
    if (!server.web && generation === this.generation) {
      // What it's for, as of now: a check that runs later only notes if nothing has moved since.
      const asOf = { authority, version: lib.record.version, reloads: this.reloads };
      this.noting = this.noting.then(() => this.noteWeb(server, lib, generation, asOf));
    }
  }

  /**
   * Compares every item's version with Zotero's lists and fetches what differs: a fill, and every
   * sync from the app, whose lists cost little.
   */
  private async syncLists(server: CacheServer, authority: string, lib: Library, generation: number): Promise<void> {
    const { record } = lib;
    const groupId = record.id || null;
    const localVersions = server.localVersions();
    if ((record.versionsFrom ?? authority) !== authority) {
      // The versions held are another Zotero's numbers, which say nothing against this one's lists:
      // compare against nothing, so everything is fetched again (what's here stays searchable).
      record.versionsFrom = authority;
      for (const kind of KINDS) record[kind].versions = new Map();
      // All lists at once, so a stop midway leaves no other Zotero's numbers under this one's name.
      await this.save(lib, KINDS);
      if (generation !== this.generation) return;
    }
    // Library version first: anything edited while the items load gets a newer one and is caught next time.
    const papers = await server.versions(groupId, "papers", localVersions ? record.version : null);
    if (generation !== this.generation || !papers) return;
    const [highlights, files] = await Promise.all([
      server.versions(groupId, "highlights", null),
      server.versions(groupId, "files", null),
    ]);
    if (generation !== this.generation) return;
    const lists: Record<Kind, Map<string, number>> = {
      papers: new Map(Object.entries(papers.versions)),
      highlights: new Map(Object.entries(highlights?.versions ?? {})),
      files: new Map(Object.entries(files?.versions ?? {})),
    };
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
      let changed = false;
      for (const key of [...store.versions.keys(), ...store.records.keys()]) {
        if (listed.has(key)) continue;
        store.versions.delete(key);
        if (this.remove(lib, kind, key)) changed = true;
      }
      const isStale = ([key, v]: [string, number]) => store.versions.get(key) !== v;
      let stale = [...listed].filter(isStale);
      // A first fill, or one resumed after it stopped partway: show how far it has got.
      const fill = stale.length > 0 && (store.versions.size === 0 || stale.length > server.pageSize);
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
        const known = record.filled ? 0 : listed.size - stale.length;
        for (let start = Math.max(0, known - server.pageSize); ; start += server.pageSize * PARALLEL) {
          const starts = Array.from({ length: PARALLEL }, (_, i) => start + i * server.pageSize);
          const pages = await Promise.all(starts.map((s) => server.page(groupId, kind, s, server.pageSize)));
          if (generation !== this.generation) return;
          // Before applying, so another Zotero's items never join this copy.
          checkSource(server, authority);
          let n = 0;
          for (const item of pages.flat()) {
            // Added after the list was read: the next sync has it.
            if (!listed.has(item.key) || store.versions.get(item.key) === item.version) continue;
            store.versions.set(item.key, item.version);
            this.apply(lib, kind, item);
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
        checkSource(server, authority);
        round.forEach((keys, j) => {
          const wanted = new Set(keys);
          for (const item of answers[j]) {
            if (!wanted.delete(item.key)) continue;
            store.versions.set(item.key, item.version);
            this.apply(lib, kind, item);
          }
          // Listed but not sent: deleted meanwhile, or no longer this kind. The next sync looks again.
          for (const key of wanted) {
            complete = false;
            this.remove(lib, kind, key);
          }
        });
        landed(round.reduce((n, keys) => n + keys.length, 0));
      }
      if (!localVersions) {
        // Zotero 7–9 bump versions only at sync: look at what was edited lately, a moved file too.
        const recent = await server.recent(groupId, kind, RECENT);
        if (generation !== this.generation) return;
        checkSource(server, authority);
        for (const item of recent) {
          if (!listed.has(item.key)) continue;
          const known = store.records.get(item.key);
          if (kind === "files") {
            if (known === (item.data.parentItem ?? null)) continue;
          } else if (
            // Unchanged, or a top-level note or file that holds no record.
            known === undefined
              ? store.versions.get(item.key) === item.version
              : dateOf(known) === (item.data.dateModified ?? "")
          ) {
            continue;
          }
          store.versions.set(item.key, item.version);
          this.apply(lib, kind, item);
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
    const version = complete ? papers.version : null;
    if (generation !== this.generation || (version === record.version && record.filled && !touched)) return;
    record.version = version;
    record.filled = true;
    await this.save(lib, []);
  }

  /**
   * Fetches what changed on zotero.org since the library's version, and drops what was deleted: how
   * the web keeps a copy current, which costs a few small requests rather than every key's version.
   */
  private async syncSince(server: CacheServer, authority: string, lib: Library, generation: number): Promise<void> {
    const { record } = lib;
    const groupId = record.id || null;
    const since = record.version!;
    const papers = await server.changedSince!(groupId, "papers", since);
    if (generation !== this.generation || !papers) return;
    const [highlights, files, deleted] = await Promise.all([
      server.changedSince!(groupId, "highlights", since),
      server.changedSince!(groupId, "files", since),
      server.deletedSince!(groupId, since),
    ]);
    if (generation !== this.generation) return;
    // Versions from the web mean nothing to the app the copy came from: -1 has it fetch them again.
    const own = (record.versionsFrom ?? authority) === authority;
    const touched = new Set<Kind>();
    for (const key of deleted) {
      for (const kind of KINDS) {
        record[kind].versions.delete(key);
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
        checkSource(server, authority);
        round.forEach((b, j) => {
          const wanted = new Set(b);
          for (const item of answers[j]) {
            if (!wanted.delete(item.key)) continue;
            record[kind].versions.set(item.key, own ? item.version : -1);
            this.apply(lib, kind, item);
          }
          // Changed but not sent: moved to the trash, or no longer this kind.
          for (const key of wanted) {
            record[kind].versions.delete(key);
            this.remove(lib, kind, key);
          }
        });
        touched.add(kind);
        this.changed();
      }
    }
    if (generation !== this.generation) return;
    // Lists and version in one write, so a saved version never runs ahead of its lists.
    // No version in the answer: keep the old one, so this comes again rather than a full refill.
    if (papers.version !== null) record.version = papers.version;
    await this.save(lib, [...touched]);
    if (touched.size) this.changed();
  }

  /**
   * While the app is in charge, notes zotero.org's version of the library now and then, if the app
   * has caught up with it, so the web can take over from there (see handoffVersion). Errors are
   * ignored: it's only a head start.
   */
  private async noteWeb(
    server: CacheServer,
    lib: Library,
    generation: number,
    asOf: { authority: string; version: number | null; reloads: number },
  ): Promise<void> {
    const { record } = lib;
    const current = () =>
      generation === this.generation &&
      this.libraries.get(record.id) === lib &&
      record.authority === asOf.authority &&
      record.version === asOf.version &&
      this.reloads === asOf.reloads;
    if (!server.webVersion || record.version === null || !record.filled || !current()) return;
    const now = this.now();
    if (now - (this.webAsked.get(record.id) ?? -Infinity) < NOTE_EVERY_MS) return;
    this.webAsked.set(record.id, now);
    try {
      const noted = await server.webVersion(record.id || null, record.version);
      // Dropped, synced again, handed over or reloaded while zotero.org answered: nothing to note.
      if (!noted || !current()) return;
      record.webNoted = noted;
      await this.save(lib, []);
    } catch (e) {
      // Out of reach: try again next time. Refused (say the app now syncs as another account than
      // the key's): what was noted no longer holds.
      if (isUnavailable(e) || !record.webNoted || !current()) return;
      record.webNoted = undefined;
      await this.save(lib, []);
    }
  }

  /**
   * The zotero.org version the web can take over from: the newest one the app was seen to have.
   * Changes the app made but hadn't uploaded aren't on the web and are kept. Null if there's none
   * for this user.
   */
  private handoffVersion(record: LibraryRecord, user: string): number | null {
    return record.webNoted?.user === user ? record.webNoted.version : null;
  }

  private apply(lib: Library, kind: Kind, item: RawItem): void {
    const { record } = lib;
    const { data } = item;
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
      const paper = { csl: compactCsl(item.csljson), dateModified: data.dateModified ?? "" };
      record.papers.records.set(item.key, paper);
      lib.entries.set(item.key, paperEntry(record, item.key, paper));
    } else {
      if (data.itemType !== "annotation" || !data.parentItem) {
        this.remove(lib, kind, item.key);
        return;
      }
      const h: CachedHighlight = {
        type: data.annotationType ?? "",
        text: (data.annotationText ?? "").trim(),
        comment: (data.annotationComment ?? "").trim(),
        tags: (data.tags ?? []).map((t) => t.tag).join(" "),
        pageLabel: (data.annotationPageLabel ?? "").trim(),
        file: data.parentItem,
        dateModified: data.dateModified ?? "",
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

/** Zotero moved to the web, or the app restarted on another profile: what came since isn't this authority's. */
function checkSource(server: CacheServer, authority: string): void {
  if (server.id() !== authority || !server.inUse()) throw new SourceMoved();
}

function pause(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function emptyRecord(id: string, name: string | null, authority: string): LibraryRecord {
  const kind = () => ({ versions: new Map(), records: new Map() });
  return { format: CACHE_FORMAT, id, name, authority, version: null, papers: kind(), highlights: kind(), files: kind() };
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
