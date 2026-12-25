import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { ZoteroError } from "../src/csl.ts";
import { LocalTimeout } from "../src/router.ts";
import {
  type Edited,
  CACHE_FORMAT,
  type CacheServer,
  type CacheStore,
  type Kind,
  type LibraryRecord,
  type RawItem,
  KINDS,
  ZoteroCache,
} from "../src/zoterocache.ts";

interface FakeItem extends RawItem {
  kind: Kind;
}

/** A Zotero with one personal library and optional groups, logging what it is asked. */
class FakeServer implements CacheServer {
  web = false;
  batch = 2;
  pageSize = 1000;
  serverId: string | null = "app-1";
  local = true;
  libraryVersion = 10;
  libraries = new Map<string, FakeItem[]>([["", []]]);
  groupNames = new Map<string, string>();
  log: string[] = [];
  /** Keys left out of item answers, as if deleted between listing and fetching */
  hide = new Set<string>();
  fail: ZoteroError | null = null;

  id(): string | null {
    return this.serverId;
  }
  inUse(): boolean {
    return this.serverInUse;
  }
  serverInUse = true;
  localVersions(): boolean {
    return this.local;
  }
  groups(): Promise<{ id: string; name: string }[]> {
    this.log.push("groups");
    if (this.fail) return Promise.reject(this.fail);
    return Promise.resolve([...this.groupNames].map(([id, name]) => ({ id, name })));
  }
  versions(
    groupId: string | null,
    kind: Kind,
    since: number | null,
  ): Promise<{ version: number | null; versions: Record<string, number> } | null> {
    this.log.push(`versions ${groupId ?? ""} ${kind} ${since ?? "-"}`);
    if (this.fail) return Promise.reject(this.fail);
    if (since !== null && since >= this.libraryVersion) return Promise.resolve(null);
    const items = this.list(groupId).filter((i) => i.kind === kind);
    return Promise.resolve({ version: this.libraryVersion, versions: Object.fromEntries(items.map((i) => [i.key, i.version])) });
  }
  items(groupId: string | null, kind: Kind, keys: string[]): Promise<RawItem[]> {
    this.log.push(`items ${groupId ?? ""} ${kind} ${keys.join(",")}`);
    return Promise.resolve(this.list(groupId).filter((i) => i.kind === kind && keys.includes(i.key) && !this.hide.has(i.key)));
  }
  /** Keys deleted, with the library version that deleted them */
  deletions: [string, number][] = [];
  /** Whether the app is signed in as the key's user (see CacheServer.account); undefined without a key */
  account?: () => Promise<string | null | undefined>;
  changedSince?: CacheServer["changedSince"];
  deletedSince?: CacheServer["deletedSince"];
  /** Turns this into the web: changes and deletions since a version. */
  goWeb(user = "web:1"): void {
    this.web = true;
    this.serverId = user;
    this.changedSince = (groupId, kind, since) => {
      this.log.push(`changed ${groupId ?? ""} ${kind} ${since}`);
      if (since >= this.libraryVersion) return Promise.resolve(null);
      const items = this.list(groupId).filter((i) => i.kind === kind && i.version > since);
      return Promise.resolve({ version: this.libraryVersion, versions: Object.fromEntries(items.map((i) => [i.key, i.version])) });
    };
    this.deletedSince = (groupId, since) => {
      this.log.push(`deleted ${groupId ?? ""} ${since}`);
      return Promise.resolve(this.deletions.filter(([, v]) => v > since).map(([k]) => k));
    };
  }
  page(groupId: string | null, kind: Kind, start: number, limit: number): Promise<RawItem[]> {
    this.log.push(`page ${groupId ?? ""} ${kind} ${start}`);
    const items = this.list(groupId).filter((i) => i.kind === kind && !this.hide.has(i.key));
    items.sort((a, b) => (b.data.dateModified ?? "").localeCompare(a.data.dateModified ?? ""));
    return Promise.resolve(items.slice(start, start + limit));
  }
  recent(groupId: string | null, kind: Kind, limit: number): Promise<RawItem[]> {
    this.log.push(`recent ${groupId ?? ""} ${kind}`);
    const items = this.list(groupId).filter((i) => i.kind === kind);
    items.sort((a, b) => (b.data.dateModified ?? "").localeCompare(a.data.dateModified ?? ""));
    return Promise.resolve(items.slice(0, limit));
  }
  private list(groupId: string | null): FakeItem[] {
    return this.libraries.get(groupId ?? "") ?? [];
  }

  add(item: FakeItem, library = ""): void {
    this.libraries.get(library)!.push(item);
    this.libraryVersion = Math.max(this.libraryVersion, item.version);
  }
  /** Replaces an item's data as a save would: it and the library get a new version. */
  edit(key: string, change: (item: FakeItem) => void, library = ""): void {
    const item = this.libraries.get(library)!.find((i) => i.key === key)!;
    change(item);
    item.version = ++this.libraryVersion;
  }
  remove(key: string, library = ""): void {
    this.libraries.set(library, this.libraries.get(library)!.filter((i) => i.key !== key));
    this.deletions.push([key, ++this.libraryVersion]);
  }
  fetched(): string[] {
    return this.log.filter((l) => l.startsWith("items"));
  }
}

/** Pages a fill asks for at once (PARALLEL in the cache) */
const PARALLEL_PAGES = 4;

function paper(key: string, title: string, family: string, version = 1, dateModified = "2024-01-01T00:00:00Z"): FakeItem {
  return {
    kind: "papers",
    key,
    version,
    data: { itemType: "journalArticle", dateModified },
    csljson: {
      id: key,
      title,
      author: [{ family, given: "A." }],
      "container-title": "Nature",
      issued: { "date-parts": [[2021, 7, 15]] },
      abstract: "Long text the cache leaves out",
      DOI: "10.1/x",
    },
  };
}

function file(key: string, parent: string | null, version = 1): FakeItem {
  return { kind: "files", key, version, data: { itemType: "attachment", ...(parent ? { parentItem: parent } : {}) } };
}

function highlight(key: string, fileKey: string, text: string, version = 1, dateModified = "2024-01-01T00:00:00Z", comment = ""): FakeItem {
  return {
    kind: "highlights",
    key,
    version,
    data: {
      itemType: "annotation",
      parentItem: fileKey,
      annotationType: "highlight",
      annotationText: text,
      annotationComment: comment,
      annotationPageLabel: "3",
      dateModified,
    },
  };
}

class MemoryStore implements CacheStore {
  records = new Map<string, LibraryRecord>();
  saves = 0;
  load(): Promise<LibraryRecord[]> {
    return Promise.resolve([...this.records.values()].map((r) => structuredClone(r)));
  }
  /** Lists written, by kind, as IndexedDB would write them */
  written: string[] = [];
  save(record: LibraryRecord, kinds: readonly Kind[]): Promise<void> {
    this.saves++;
    this.written.push(...kinds);
    // Like IndexedDB: the library's own fields, and only the lists named (a list never saved is empty).
    const before = this.records.get(record.id);
    const saved = structuredClone({ ...record, papers: undefined, highlights: undefined, files: undefined }) as unknown as LibraryRecord;
    for (const kind of KINDS) {
      saved[kind] = (kinds.includes(kind) ? structuredClone(record[kind]) : (before?.[kind] ?? { app: new Map(), web: new Map(), records: new Map() })) as never;
    }
    this.records.set(record.id, saved);
    return Promise.resolve();
  }
  remove(id: string): Promise<void> {
    this.records.delete(id);
    return Promise.resolve();
  }
}

/** A library with two papers, one with a PDF holding two highlights, plus a standalone note. */
function library(): FakeServer {
  const server = new FakeServer();
  server.add(paper("JUMPER21", "Highly accurate protein structure prediction with AlphaFold", "Jumper", 3));
  server.add(paper("VASWANI7", "Attention is all you need", "Vaswani", 4));
  server.add({ kind: "papers", key: "NOTE0001", version: 5, data: { itemType: "note" } });
  server.add(file("PDF00001", "JUMPER21", 6));
  server.add(highlight("HL000001", "PDF00001", "the Evoformer block exchanges information", 7, "2024-02-01T00:00:00Z"));
  server.add(highlight("HL000002", "PDF00001", "recycling the structure module", 8, "2024-03-01T00:00:00Z", "key idea"));
  return server;
}

function make(server: FakeServer | (() => FakeServer), store = new MemoryStore()): { cache: ZoteroCache; store: MemoryStore } {
  const current = typeof server === "function" ? server : () => server;
  return { cache: new ZoteroCache(current, store), store };
}

/**
 * zotero.org's view of the same library as the app: the same items, numbered its own way. Edits
 * to one aren't seen by the other until a test copies them over, as Zotero's sync would.
 */
function twin(app: FakeServer, offset = 1000): FakeServer {
  const web = new FakeServer();
  web.libraries = new Map([...app.libraries].map(([id, items]) => [id, items.map((i) => ({ ...structuredClone(i), version: i.version + offset }))]));
  web.groupNames = new Map(app.groupNames);
  web.libraryVersion = app.libraryVersion + offset;
  web.goWeb();
  return web;
}

/** An app signed in as the key's user, and zotero.org with the same library; `use` picks where requests go. */
function pair(app = library()): { app: FakeServer; web: FakeServer; use: (s: "app" | "web") => void; current: () => FakeServer } {
  app.account = () => Promise.resolve("web:1");
  const web = twin(app);
  let now = app;
  return { app, web, use: (s) => (now = s === "app" ? app : web), current: () => now };
}

describe("ZoteroCache", () => {
  it("says when the saved copy has been read, even an empty one, so views stop waiting on it", async () => {
    const { cache } = make(() => null as unknown as FakeServer);
    let changes = 0;
    cache.onChange(() => changes++);
    assert.equal(cache.opened, false);
    await cache.refresh();
    assert.equal(cache.opened, true);
    assert.equal(cache.ready, false, "nothing was saved");
    assert.ok(changes >= 1, "listeners heard it");
  });

  it("fills every list from nothing, newest first, and saves it", async () => {
    const server = library();
    const { cache, store } = make(server);
    await cache.refresh();
    assert.equal(cache.ready, true);
    assert.deepEqual(
      cache.search("alphafold").map((e) => e.ref.key),
      ["JUMPER21"],
    );
    const hits = cache.searchHighlights("evoformer", 10);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].annotation.parentKey, "JUMPER21");
    assert.equal(hits[0].annotation.attachmentKey, "PDF00001");
    assert.equal(hits[0].annotation.pageLabel, "3");
    assert.equal(hits[0].entry.ref.key, "JUMPER21");
    // Few enough to fetch by key, newest first within a kind, in batches of server.batch. Files
    // last, and only those holding highlights.
    assert.deepEqual(server.fetched(), [
      "items  papers NOTE0001,VASWANI7",
      "items  papers JUMPER21",
      "items  highlights HL000002,HL000001",
      "items  files PDF00001",
    ]);
    const saved = store.records.get("")!;
    assert.equal(saved.format, CACHE_FORMAT);
    assert.equal(saved.appVersion, server.libraryVersion);
    assert.equal(saved.app, "app-1");
    assert.equal(saved.web, null);
    // Only the fields the picker uses are kept.
    assert.equal(saved.papers.records.get("JUMPER21")!.csl.abstract, undefined);
    assert.equal(saved.papers.records.get("JUMPER21")!.csl.DOI, undefined);
    assert.deepEqual(saved.papers.records.get("JUMPER21")!.csl.issued, { "date-parts": [[2021]] });
    // The note's version is kept, so it isn't fetched again, but it's no paper.
    assert.equal(saved.papers.app.get("NOTE0001"), 5);
    assert.equal(saved.papers.records.has("NOTE0001"), false);
  });

  it("asks only for the library version when nothing changed", async () => {
    const server = library();
    const { cache } = make(server);
    await cache.refresh();
    server.log = [];
    await cache.refresh();
    assert.deepEqual(server.log, ["groups", `versions  papers ${server.libraryVersion}`]);
  });

  it("fetches only what changed, and drops what was deleted", async () => {
    const server = library();
    const { cache } = make(server);
    await cache.refresh();
    server.edit("HL000001", (i) => (i.data.annotationText = "the Evoformer trunk"));
    server.remove("VASWANI7");
    server.log = [];
    await cache.refresh();
    assert.deepEqual(server.fetched(), ["items  highlights HL000001"]);
    assert.equal(cache.searchHighlights("trunk", 10).length, 1);
    assert.equal(cache.searchHighlights("exchanges", 10).length, 0);
    assert.deepEqual(cache.search("attention"), []);
  });

  it("tells listeners after each sync which papers and highlights were edited, not which are new", async () => {
    const server = library();
    const { cache } = make(server);
    const heard: string[][] = [];
    cache.onSync(({ papers, highlights }) => heard.push([...papers, ...highlights].map((r) => r.key)));
    await cache.refresh();
    assert.deepEqual(heard, [[]], "a first fill edits nothing");
    server.edit("JUMPER21", (i) => (i.data.dateModified = "2025-01-01T00:00:00Z"));
    server.edit("HL000001", (i) => (i.data.dateModified = "2025-01-01T00:00:00Z"));
    server.add(paper("NEWPAPER", "Just added", "Lee", ++server.libraryVersion));
    await cache.refresh();
    assert.deepEqual(heard[1], ["JUMPER21", "HL000001"]);
    assert.equal(cache.holds("papers", { groupId: null, key: "NEWPAPER" }), true);
    assert.equal(cache.holds("papers", { groupId: null, key: "HL000001" }), false);
    await cache.refresh();
    assert.deepEqual(heard[2], [], "heard once");
  });

  it("refreshIfOlder() skips a sync soon after one that worked, not after one that failed", async () => {
    const server = library();
    const { cache } = make(server);
    server.fail = new ZoteroError("Could not reach Zotero.", "unreachable");
    await assert.rejects(cache.refreshIfOlder(60_000));
    server.fail = null;
    await cache.refreshIfOlder(60_000);
    assert.equal(cache.ready, true);
    server.log = [];
    await cache.refreshIfOlder(60_000);
    assert.deepEqual(server.log, []);
  });

  it("searches a saved copy at once after a restart, before Zotero answers", async () => {
    const server = library();
    const store = new MemoryStore();
    await make(server, store).cache.refresh();
    server.fail = new ZoteroError("Could not reach Zotero.", "unreachable");
    const { cache } = make(server, store);
    await assert.rejects(cache.refresh());
    assert.equal(cache.ready, true);
    assert.equal(cache.search("alphafold").length, 1);
    assert.equal(cache.searchHighlights("evoformer", 10).length, 1);
  });

  it("syncs groups, and drops a group the user left", async () => {
    const server = library();
    server.groupNames.set("4711", "Lab group");
    server.libraries.set("4711", [paper("GROUP001", "Group paper", "Lee")]);
    const { cache, store } = make(server);
    await cache.refresh();
    const [hit] = cache.search("group paper");
    assert.equal(hit.libraryName, "Lab group");
    assert.equal(hit.ref.groupId, "4711");
    assert.equal(cache.paper({ groupId: "4711", key: "GROUP001" })?.title, "Group paper");
    assert.equal(cache.paper({ groupId: null, key: "GROUP001" }), undefined);
    server.groupNames.clear();
    await cache.refresh();
    assert.deepEqual(cache.search("group paper"), []);
    assert.equal(store.records.has("4711"), false);
  });

  it("an item listed but gone by the time it's fetched is looked for again next time", async () => {
    const server = library();
    server.hide.add("HL000001");
    const { cache, store } = make(server);
    await cache.refresh();
    assert.equal(store.records.get("")!.appVersion, null);
    assert.equal(cache.searchHighlights("evoformer", 10).length, 0);
    server.hide.clear();
    server.log = [];
    await cache.refresh();
    // No library version saved: the lists are read in full, and the missing one is fetched.
    assert.equal(server.log[1], "versions  papers -");
    assert.deepEqual(server.fetched(), ["items  highlights HL000001"]);
    assert.equal(cache.searchHighlights("evoformer", 10).length, 1);
  });

  it("before Zotero 10, rechecks recently modified items, as edits don't move versions", async () => {
    const server = library();
    server.local = false;
    const { cache } = make(server);
    await cache.refresh();
    // An edit in Zotero 9: the date moves, the version doesn't.
    const item = server.libraries.get("")!.find((i) => i.key === "HL000002")!;
    item.data = { ...item.data, annotationComment: "renamed note", dateModified: "2024-04-01T00:00:00Z" };
    server.log = [];
    const edited: Edited[] = [];
    cache.onSync((e) => edited.push(e));
    await cache.refresh();
    assert.deepEqual(edited, [{ papers: [], highlights: [{ groupId: null, key: "HL000002" }] }], "notes hear of it too");
    assert.equal(server.log[1], "versions  papers -");
    assert.equal(cache.searchHighlights("renamed", 10).length, 1);
  });

  it("ignores a saved copy in an older format", async () => {
    const server = library();
    const store = new MemoryStore();
    await make(server, store).cache.refresh();
    store.records.get("")!.format = CACHE_FORMAT - 1;
    store.records.set("old", { ...store.records.get("")!, id: "old" });
    const { cache } = make(server, store);
    server.log = [];
    await cache.refresh();
    assert.equal(server.fetched().length, 4);
    assert.equal(store.records.get("")!.format, CACHE_FORMAT);
    assert.equal(store.records.has("old"), false);
  });

  it("saves only the list that changed", async () => {
    const server = library();
    const { cache, store } = make(server);
    await cache.refresh();
    store.written = [];
    server.edit("HL000001", (i) => (i.data.annotationText = "the Evoformer trunk"));
    await cache.refresh();
    assert.deepEqual(store.written, ["highlights"]);
  });

  it("reload keeps the saved copy while Zotero can't be reached", async () => {
    const server = library();
    const { cache, store } = make(server);
    await cache.refresh();
    server.fail = new ZoteroError("Could not reach Zotero.", "unreachable");
    await assert.rejects(cache.reload());
    assert.equal(cache.search("alphafold").length, 1);
    assert.equal(store.records.get("")!.papers.records.size, 2);
  });

  it("before Zotero 10, an unchanged sync saves nothing, even with a recent standalone note", async () => {
    const server = library();
    server.local = false;
    const item = server.libraries.get("")!.find((i) => i.key === "NOTE0001")!;
    item.data = { ...item.data, dateModified: "2025-01-01T00:00:00Z" };
    const { cache, store } = make(server);
    await cache.refresh();
    const saves = store.saves;
    await cache.refresh();
    assert.equal(store.saves, saves);
  });

  it("reload fetches everything again", async () => {
    const server = library();
    const { cache, store } = make(server);
    await cache.refresh();
    server.log = [];
    await cache.reload();
    assert.equal(server.fetched().length, 4);
    assert.equal(store.records.size, 1);
  });

  it("matches highlights by their paper too, ranking their own text first", async () => {
    const server = library();
    const { cache } = make(server);
    await cache.refresh();
    // Every highlight of Jumper's paper.
    assert.equal(cache.searchHighlights("jumper", 10).length, 2);
    // Both match: one has "structure" in its own text, the other only in its paper's title. Its
    // own text ranks the first one higher, though it is older.
    assert.deepEqual(
      cache.searchHighlights("structure jumper", 10).map((h) => h.annotation.ref.key),
      ["HL000002", "HL000001"],
    );
    // Comments count as the highlight's own text.
    assert.deepEqual(
      cache.searchHighlights("key idea", 10).map((h) => h.annotation.ref.key),
      ["HL000002"],
    );
  });

  it("fetches only files that hold highlights", async () => {
    const server = library();
    server.add(file("PDF00009", "VASWANI7", 30));
    const { cache, store } = make(server);
    await cache.refresh();
    assert.ok(!server.fetched().some((l) => l.includes("PDF00009")));
    // Once a highlight is made on it, it is fetched.
    server.add(highlight("HL000009", "PDF00009", "multi-head attention", 31));
    server.log = [];
    await cache.refresh();
    assert.deepEqual(server.fetched(), ["items  highlights HL000009", "items  files PDF00009"]);
    assert.equal(cache.searchHighlights("multi head", 10)[0].entry.ref.key, "VASWANI7");
    assert.equal(store.records.get("")!.files.records.size, 2);
  });

  it("matches a highlight's tags", async () => {
    const server = library();
    server.edit("HL000001", (i) => (i.data.tags = [{ tag: "methods" }]));
    const { cache } = make(server);
    await cache.refresh();
    assert.deepEqual(
      cache.searchHighlights("methods", 10).map((h) => h.annotation.ref.key),
      ["HL000001"],
    );
  });

  it("stops a sync when Zotero turns out to be another profile midway, and refills from it at once", async () => {
    const server = library();
    const items = server.items.bind(server);
    server.items = (groupId, kind, keys) => {
      server.serverId = "app-2";
      return items(groupId, kind, keys);
    };
    const { cache, store } = make(server);
    await cache.refresh();
    assert.equal(cache.lastError, null);
    assert.equal(store.records.get("")!.app, "app-2");
    assert.equal(cache.searchHighlights("evoformer", 10).length, 1);
    assert.equal(cache.search("attention").length, 1);
  });

  it("a sync under way when the key changes doesn't save the old user's library back", async () => {
    const server = library();
    server.web = true;
    server.serverId = "web:1";
    const { cache, store } = make(server);
    await cache.refresh();
    server.remove("VASWANI7");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const versions = server.versions.bind(server);
    server.versions = async (g, kind, since) => {
      const answer = await versions(g, kind, since);
      if (kind === "highlights") await gate;
      return answer;
    };
    const sync = cache.refresh();
    await new Promise((r) => setTimeout(r, 0));
    await cache.forgetWeb();
    release();
    await sync;
    assert.equal(store.records.size, 0);
  });

  it("stops a fill when auto mode moves to another source", async () => {
    const server = library();
    const items = server.items.bind(server);
    server.items = (groupId, kind, keys) => {
      server.serverInUse = false;
      return items(groupId, kind, keys);
    };
    const { cache } = make(server);
    await cache.refresh();
    assert.equal(cache.lastError, null);
    // One round of papers, then nothing more.
    assert.ok(server.fetched().every((l) => l.startsWith("items  papers")));
  });

  it("keeps what the same web user's new key would read", async () => {
    const server = library();
    server.web = true;
    server.serverId = "web:1";
    const { cache, store } = make(server);
    await cache.refresh();
    await cache.forgetWeb("web:1");
    assert.equal(cache.search("attention").length, 1);
    assert.equal(store.records.size, 1);
    server.log = [];
    await cache.refresh();
    assert.deepEqual(server.fetched(), []);
  });

  it("forgets what came from the web after a key change", async () => {
    const server = library();
    server.web = true;
    server.serverId = "web:1";
    const { cache, store } = make(server);
    await cache.refresh();
    await cache.forgetWeb();
    assert.deepEqual(cache.search("attention"), []);
    assert.equal(store.records.size, 0);
    assert.equal(cache.ready, false);
  });

  it("leaves out highlights on a standalone file, which have no paper to cite", async () => {
    const server = library();
    server.add(file("PDF00002", null, 20));
    server.add(highlight("HL000003", "PDF00002", "orphan evoformer", 21));
    const { cache } = make(server);
    await cache.refresh();
    assert.deepEqual(
      cache.searchHighlights("evoformer", 10).map((h) => h.annotation.ref.key),
      ["HL000001"],
    );
  });

  it("fills a big list by pages, then fetches by key what the pages missed", async () => {
    const server = library();
    server.pageSize = 1;
    // Pages that skip an item, as when one is deleted while they are read.
    const page = server.page.bind(server);
    server.page = async (groupId, kind, start, limit) => (await page(groupId, kind, start, limit)).filter((i) => i.key !== "HL000001");
    const { cache } = make(server);
    let readyDuringFill = false;
    cache.onChange(() => (readyDuringFill ||= cache.loading() !== null && cache.ready));
    await cache.refresh();
    assert.ok(server.log.some((l) => l.startsWith("page  highlights")));
    // The one file is too few for pages; of the highlights, only the one the pages missed.
    assert.deepEqual(server.fetched(), ["items  highlights HL000001", "items  files PDF00001"]);
    assert.equal(cache.searchHighlights("evoformer", 10).length, 1);
    assert.equal(cache.searchHighlights("recycling", 10).length, 1);
    assert.equal(cache.search("attention").length, 1);
    // Searchable as soon as the first page lands, not only at the end.
    assert.equal(readyDuringFill, true);
  });

  it("a list that can't be saved doesn't let the saved version run ahead of it", async () => {
    const server = library();
    server.goWeb();
    const store = new MemoryStore();
    const { cache } = make(server, store);
    await cache.refresh();
    const before = store.records.get("")!.webVersion;
    server.edit("HL000001", (i) => (i.data.annotationText = "the Evoformer trunk"));
    const save = store.save.bind(store);
    store.save = (record, kinds) => (kinds.length ? Promise.reject(new Error("quota")) : save(record, kinds));
    await cache.refresh();
    assert.equal(store.records.get("")!.webVersion, before);
    // The list goes with the next save, here a later change.
    store.save = save;
    server.edit("JUMPER21", (i) => (i.csljson = { ...i.csljson!, title: "AlphaFold 2" }));
    await cache.refresh();
    assert.equal(store.records.get("")!.webVersion, server.libraryVersion);
    const restarted = make(server, store).cache;
    server.log = [];
    await restarted.refresh();
    assert.deepEqual(server.fetched(), []);
    assert.equal(restarted.searchHighlights("trunk", 10).length, 1);
  });

  it("resumes a fill that stopped partway by pages, from about where it stopped", async () => {
    const server = new FakeServer();
    for (let i = 0; i < 12; i++) {
      server.add(paper(`P${String(i).padStart(7, "0")}`, `Paper ${i}`, "Lee", i + 1, `2024-01-${String(i + 1).padStart(2, "0")}T00:00:00Z`));
    }
    server.pageSize = 2;
    // The first fill fails after its first round of pages.
    const page = server.page.bind(server);
    let rounds = 0;
    server.page = (groupId, kind, start, limit) => {
      if (kind === "papers" && start >= 2 * PARALLEL_PAGES && rounds++ >= 0) return Promise.reject(new ZoteroError("dropped", "unreachable"));
      return page(groupId, kind, start, limit);
    };
    const { cache } = make(server);
    await cache.refresh().catch(() => {});
    assert.equal(cache.search("paper").length, 2 * PARALLEL_PAGES);
    server.page = page;
    server.log = [];
    let progress = false;
    cache.onChange(() => (progress ||= cache.loading() !== null));
    await cache.refresh();
    assert.equal(cache.search("paper").length, 12);
    // Pages from about where it stopped, and nothing by key.
    const pages = server.log.filter((l) => l.startsWith("page  papers")).map((l) => Number(l.split(" ").at(-1)));
    assert.ok(Math.min(...pages) >= 2 * PARALLEL_PAGES - 2, `pages from ${Math.min(...pages)}`);
    assert.deepEqual(server.fetched().filter((f) => f.includes("papers")), []);
    assert.equal(progress, true);
  });

  it("before Zotero 10, sees a file moved to another paper", async () => {
    const server = library();
    server.local = false;
    server.add(paper("OTHER001", "Another paper", "Smith", 9));
    const { cache } = make(server);
    await cache.refresh();
    const file = server.libraries.get("")!.find((i) => i.key === "PDF00001")!;
    file.data = { ...file.data, parentItem: "OTHER001", dateModified: "2024-05-01T00:00:00Z" };
    await cache.refresh();
    const [hit] = cache.searchHighlights("evoformer", 10);
    assert.equal(hit.entry.ref.key, "OTHER001");
  });

  it("has at most a few requests in flight across all libraries", async () => {
    const server = library();
    for (let g = 0; g < 6; g++) {
      server.groupNames.set(`${g}`, `Group ${g}`);
      server.libraries.set(`${g}`, [paper(`G${g}000001`, `Group paper ${g}`, "Lee")]);
    }
    let inFlight = 0;
    let peak = 0;
    const versions = server.versions.bind(server);
    server.versions = async (...args) => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return versions(...args);
    };
    const { cache } = make(server);
    await cache.refresh();
    assert.equal(cache.search("group paper").length, 6);
    assert.ok(peak <= 8, `peak ${peak}`);
  });

  it("reports how far a first fill has got", async () => {
    const server = library();
    const { cache } = make(server);
    const seen: string[] = [];
    cache.onChange(() => {
      const l = cache.loading();
      if (l) seen.push(`${l.loaded}/${l.total}`);
    });
    await cache.refresh();
    assert.ok(seen.length > 0);
    assert.equal(cache.loading(), null);
  });
  it("asks zotero.org once, not on every sync, for a file it doesn't send", async () => {
    const server = library();
    server.goWeb();
    const { cache } = make(server);
    await cache.refresh();
    // A new highlight on a file in the trash: zotero.org sends the highlight, not the file.
    server.add(file("PDF00002", "VASWANI7", server.libraryVersion + 1));
    server.add(highlight("HL000003", "PDF00002", "scaled dot-product", server.libraryVersion + 1));
    server.hide.add("PDF00002");
    await cache.refresh();
    server.edit("JUMPER21", (i) => (i.csljson = { ...i.csljson!, title: "AlphaFold 2" }));
    server.log = [];
    await cache.refresh();
    assert.deepEqual(server.fetched(), ["items  papers JUMPER21"]);
  });

  it("keeps a copy filled from zotero.org current from its version, without full lists", async () => {
    const server = library();
    server.goWeb();
    const { cache } = make(server);
    await cache.refresh();
    server.edit("VASWANI7", (i) => (i.csljson = { ...i.csljson!, title: "Attention is still all you need" }));
    server.log = [];
    await cache.refresh();
    assert.ok(!server.log.some((l) => l.startsWith("versions")));
    assert.deepEqual(server.fetched(), ["items  papers VASWANI7"]);
    assert.equal(cache.search("still").length, 1);
  });

  describe("the app and zotero.org together", () => {
    it("zotero.org's first fill of a library the app filled fetches only what the copy lacks", async () => {
      const { web, use, current } = pair();
      const { cache, store } = make(current);
      await cache.refresh();
      use("web");
      web.log = [];
      await cache.refresh();
      assert.deepEqual(web.fetched(), []);
      const saved = store.records.get("")!;
      assert.equal(saved.app, "app-1");
      assert.equal(saved.web, "web:1");
      assert.equal(saved.webVersion, web.libraryVersion);
      // Each keeps its own numbers.
      assert.equal(saved.papers.app.get("JUMPER21"), 3);
      assert.equal(saved.papers.web.get("JUMPER21"), 1003);
      // Back to the app: nothing to fetch, and nothing asked of zotero.org.
      use("app");
      web.log = [];
      await cache.refresh();
      assert.deepEqual(web.log, []);
      assert.equal(cache.search("alphafold").length, 1);
    });

    it("zotero.org fetches what an unfinished app fill missed, searching what the app brought meanwhile", async () => {
      const { app, web, use, current } = pair();
      app.hide.add("HL000001");
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      let seenDuringFill = -1;
      cache.onChange(() => {
        if (seenDuringFill < 0) seenDuringFill = cache.search("attention").length;
      });
      web.log = [];
      await cache.refresh();
      assert.equal(seenDuringFill, 1);
      assert.deepEqual(web.fetched(), ["items  highlights HL000001"]);
      assert.equal(cache.searchHighlights("evoformer", 10).length, 1);
    });

    it("after an unfinished first fill, zotero.org still fetches what changed on it", async () => {
      const { web, use, current } = pair();
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      // Listed but deleted before it's fetched: the fill is unfinished, so no checkpoint yet.
      web.add(highlight("HL000009", "PDF00001", "gone again", web.libraryVersion + 1));
      web.hide.add("HL000009");
      await cache.refresh();
      web.edit("VASWANI7", (i) => (i.csljson = { ...i.csljson!, title: "Attention is still all you need" }));
      web.log = [];
      await cache.refresh();
      assert.ok(web.fetched().includes("items  papers VASWANI7"), web.fetched().join("; "));
      assert.equal(cache.search("still").length, 1);
    });

    it("drops an item zotero.org sends as in the trash", async () => {
      const { web, use, current } = pair();
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      web.edit("VASWANI7", (i) => (i.data = { ...i.data, deleted: 1 }));
      await cache.refresh();
      assert.deepEqual(cache.search("attention"), []);
      // The app, which still shows it (restored there, say), brings it back.
      use("app");
      await cache.refresh();
      assert.equal(cache.search("attention").length, 1);
    });

    it("the app keeps My Library current while its account can't be told", async () => {
      const { app, use, current } = pair();
      app.account = () => Promise.resolve(undefined);
      use("web");
      const { cache } = make(current);
      await cache.refresh();
      use("app");
      app.add(paper("APPONLY1", "Added in the app", "Ng", app.libraryVersion + 1));
      await cache.refresh();
      assert.equal(cache.search("added in the app").length, 1);
    });

    it("once set to zotero.org alone, zotero.org's older content replaces what the app had", async () => {
      const { app, web, use, current } = pair();
      app.edit("HL000001", (i) => (i.data = { ...i.data, annotationText: "never uploaded", dateModified: "2025-01-01T00:00:00Z" }));
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.forgetApp();
      web.edit("HL000001", (i) => (i.data = { ...i.data, annotationText: "the Evoformer trunk", dateModified: "2024-06-01T00:00:00Z" }));
      await cache.refresh();
      assert.equal(cache.searchHighlights("trunk", 10).length, 1);
      assert.deepEqual(cache.searchHighlights("uploaded", 10), []);
    });

    it("keeps an item added on the phone when the app answers before Zotero syncs it", async () => {
      const { app, web, use, current } = pair();
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      web.add(paper("PHONE001", "Notes from the phone", "Okafor", web.libraryVersion + 1));
      await cache.refresh();
      assert.equal(cache.search("phone").length, 1);
      use("app");
      app.log = [];
      await cache.refresh();
      assert.equal(cache.search("phone").length, 1);
      // Once Zotero syncs it, the app has it too, and fetches it once.
      app.add(paper("PHONE001", "Notes from the phone", "Okafor", app.libraryVersion + 1));
      await cache.refresh();
      assert.deepEqual(app.fetched(), ["items  papers PHONE001"]);
      assert.equal(cache.search("phone").length, 1);
    });

    it("zotero.org's first fill doesn't undo an edit the app hasn't uploaded", async () => {
      const { app, use, current } = pair();
      app.edit("HL000001", (i) => (i.data = { ...i.data, annotationText: "the Evoformer trunk", dateModified: "2025-01-01T00:00:00Z" }));
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      assert.equal(cache.searchHighlights("trunk", 10).length, 1);
      assert.equal(cache.searchHighlights("exchanges", 10).length, 0);
    });

    it("an edit made just before quitting survives zotero.org's older copy", async () => {
      const { app, web, use, current } = pair();
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      use("app");
      // Two edits: the first reaches zotero.org, the second doesn't before Zotero quits.
      app.edit("HL000002", (i) => (i.data = { ...i.data, annotationComment: "first", dateModified: "2025-01-01T00:00:00Z" }));
      web.edit("HL000002", (i) => (i.data = { ...i.data, annotationComment: "first", dateModified: "2025-01-01T00:00:00Z" }));
      app.edit("HL000002", (i) => (i.data = { ...i.data, annotationComment: "second", dateModified: "2025-01-02T00:00:00Z" }));
      await cache.refresh();
      use("web");
      web.log = [];
      await cache.refresh();
      assert.deepEqual(web.fetched(), ["items  highlights HL000002"]);
      assert.equal(cache.searchHighlights("second", 10).length, 1);
      assert.equal(cache.searchHighlights("first", 10).length, 0);
    });

    it("a tag rename from zotero.org applies, though its date doesn't move", async () => {
      const { web, use, current } = pair();
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      web.edit("HL000001", (i) => (i.data = { ...i.data, tags: [{ tag: "methods" }] }));
      await cache.refresh();
      assert.equal(cache.searchHighlights("methods", 10).length, 1);
    });

    it("a device whose clock runs ahead doesn't hide a later edit on the Mac", async () => {
      const { app, web, use, current } = pair();
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      web.edit("HL000001", (i) => (i.data = { ...i.data, annotationComment: "from the fast clock", dateModified: "2030-01-01T00:00:00Z" }));
      await cache.refresh();
      assert.equal(cache.searchHighlights("fast clock", 10).length, 1);
      use("app");
      app.edit("HL000001", (i) => (i.data = { ...i.data, annotationComment: "edited on the mac", dateModified: "2025-06-01T00:00:00Z" }));
      await cache.refresh();
      assert.equal(cache.searchHighlights("edited mac", 10).length, 1);
      assert.equal(cache.searchHighlights("fast clock", 10).length, 0);
    });

    it("a delete on either side goes, and comes back only while the app still has it", async () => {
      const { app, web, use, current } = pair();
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      // Deleted on another device: gone from zotero.org, still in the app until Zotero syncs.
      web.remove("VASWANI7");
      await cache.refresh();
      assert.deepEqual(cache.search("attention"), []);
      use("app");
      app.log = [];
      await cache.refresh();
      // The app still has it, so it shows, until Zotero syncs the deletion.
      assert.deepEqual(app.fetched(), ["items  papers VASWANI7"]);
      assert.equal(cache.search("attention").length, 1);
      app.remove("VASWANI7");
      await cache.refresh();
      assert.deepEqual(cache.search("attention"), []);
      // Deleted in the app: gone, and zotero.org, which hasn't heard yet, doesn't bring it back.
      app.remove("JUMPER21");
      await cache.refresh();
      assert.deepEqual(cache.search("alphafold"), []);
      use("web");
      await cache.refresh();
      assert.deepEqual(cache.search("alphafold"), []);
    });

    it("My Library takes zotero.org's items only when the app is signed in as the key's user", async () => {
      const { app, web, use, current } = pair();
      app.account = () => Promise.resolve(null);
      web.add(paper("PHONE001", "Notes from the phone", "Okafor", web.libraryVersion + 1));
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      web.log = [];
      await cache.refresh();
      assert.ok(!web.log.some((l) => l.startsWith("versions  ") || l.startsWith("items  ")), web.log.join("; "));
      assert.deepEqual(cache.search("phone"), []);
      assert.equal(cache.search("alphafold").length, 1);
    });

    it("drops zotero.org's items from My Library once the app turns out to be another account", async () => {
      const { app, web, use, current } = pair();
      app.account = () => Promise.resolve(null);
      web.add(paper("PHONE001", "Notes from the phone", "Okafor", web.libraryVersion + 1));
      use("web");
      const { cache, store } = make(current);
      await cache.refresh();
      assert.equal(cache.search("phone").length, 1);
      use("app");
      await cache.refresh();
      assert.deepEqual(cache.search("phone"), []);
      assert.equal(cache.search("alphafold").length, 1);
      assert.equal(store.records.get("")!.web, null);
    });

    it("leaves My Library to the app while the app's account isn't known", async () => {
      const { app, web, use, current } = pair();
      app.account = undefined;
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      web.log = [];
      await cache.refresh();
      assert.deepEqual(web.fetched(), []);
    });

    it("in gaps mode, zotero.org's first fill fetches only what the copy lacks", async () => {
      const { web, use, current } = pair();
      web.add(paper("PHONE001", "Notes from the phone", "Okafor", web.libraryVersion + 1));
      const { cache, store } = make(current);
      await cache.refresh();
      use("web");
      web.log = [];
      await cache.refresh();
      assert.deepEqual(web.fetched(), ["items  papers PHONE001"]);
      assert.equal(cache.search("phone").length, 1);
      // And then it keeps up from its version as usual.
      assert.equal(store.records.get("")!.webVersion, web.libraryVersion);
      web.edit("VASWANI7", (i) => (i.csljson = { ...i.csljson!, title: "Attention is still all you need" }));
      web.log = [];
      await cache.refresh();
      assert.deepEqual(web.fetched(), ["items  papers VASWANI7"]);
    });

    it("Reload with the app open drops what the app doesn't list, and zotero.org brings it back", async () => {
      const { web, use, current } = pair();
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      web.add(paper("PHONE001", "Notes from the phone", "Okafor", web.libraryVersion + 1));
      await cache.refresh();
      use("app");
      await cache.reload();
      assert.deepEqual(cache.search("phone"), []);
      assert.equal(cache.search("alphafold").length, 1);
      use("web");
      await cache.refresh();
      assert.equal(cache.search("phone").length, 1);
    });

    it("a key change keeps what the app showed, and drops what only zotero.org did", async () => {
      const { web, use, current } = pair();
      const { cache, store } = make(current);
      await cache.refresh();
      use("web");
      web.add(paper("PHONE001", "Notes from the phone", "Okafor", web.libraryVersion + 1));
      await cache.refresh();
      await cache.forgetWeb("web:2");
      assert.deepEqual(cache.search("phone"), []);
      assert.equal(cache.search("alphafold").length, 1);
      assert.equal(store.records.get("")!.web, null);
      assert.equal(store.records.get("")!.papers.web.size, 0);
    });

    it("Reload on zotero.org refills from it, and the app refills when it's back", async () => {
      const { app, use, current } = pair();
      const { cache, store } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      await cache.reload();
      const saved = store.records.get("")!;
      assert.equal(saved.app, null);
      assert.equal(saved.web, "web:1");
      assert.equal(cache.search("alphafold").length, 1);
      // A key change now leaves nothing the app vouched for.
      await cache.forgetWeb("web:2");
      assert.deepEqual(cache.search("alphafold"), []);
      use("app");
      app.log = [];
      await cache.refresh();
      assert.equal(app.fetched().length, 4);
      assert.equal(cache.search("alphafold").length, 1);
    });

    it("set to zotero.org alone, what only the app showed goes, and zotero.org keeps My Library current", async () => {
      const { app, web, use, current } = pair();
      app.account = undefined;
      app.add(paper("APPONLY1", "Never synced", "Ng", app.libraryVersion + 1));
      const { cache, store } = make(current);
      await cache.refresh();
      use("web");
      await cache.forgetApp();
      assert.deepEqual(cache.search("never synced"), []);
      await cache.refresh();
      assert.equal(cache.search("alphafold").length, 1);
      web.add(paper("PHONE001", "Notes from the phone", "Okafor", web.libraryVersion + 1));
      await cache.refresh();
      assert.equal(cache.search("phone").length, 1);
      assert.equal(store.records.get("")!.app, null);
    });

    it("another app profile drops what only the old one showed", async () => {
      const { app, use, current } = pair();
      app.add(paper("APPONLY1", "Never synced", "Ng", app.libraryVersion + 1));
      const { cache } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      use("app");
      app.serverId = "app-2";
      app.libraries.set("", app.libraries.get("")!.filter((i) => i.key !== "APPONLY1"));
      await cache.refresh();
      assert.deepEqual(cache.search("never synced"), []);
      assert.equal(cache.search("alphafold").length, 1);
    });

    it("a group the key can't read stays the app's", async () => {
      const app = library();
      app.groupNames.set("4711", "Lab group");
      app.libraries.set("4711", [paper("GROUP001", "Group paper", "Lee")]);
      const { web, use, current } = pair(app);
      web.groupNames.clear();
      const { cache, store } = make(current);
      await cache.refresh();
      use("web");
      web.log = [];
      await cache.refresh();
      assert.ok(!web.log.some((l) => l.includes("4711")));
      assert.equal(cache.search("group paper").length, 1);
      assert.equal(store.records.get("4711")!.web, null);
    });

    it("a group zotero.org no longer lists keeps the app's items, and loses only zotero.org's", async () => {
      const app = library();
      app.groupNames.set("4711", "Lab group");
      app.libraries.set("4711", [paper("GROUP001", "Group paper", "Lee")]);
      const { web, use, current } = pair(app);
      web.add(paper("GROUP002", "Second group paper", "Lee", web.libraryVersion + 1), "4711");
      const { cache, store } = make(current);
      await cache.refresh();
      use("web");
      await cache.refresh();
      assert.equal(cache.search("group paper").length, 2);
      web.groupNames.clear();
      await cache.refresh();
      assert.deepEqual(cache.search("second group"), []);
      assert.equal(cache.search("group paper").length, 1);
      assert.equal(store.records.get("4711")!.web, null);
    });
  });
});
