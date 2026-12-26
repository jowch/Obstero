import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { itemId, type ItemRef } from "../src/citations.ts";
import { ItemCache, type ItemSource } from "../src/cache.ts";
import { ZoteroError, type ZoteroItem } from "../src/csl.ts";

mock.timers.enable({ apis: ["setTimeout"] });

function item(key: string, style = "s1"): ZoteroItem {
  return { ref: { groupId: null, key }, libraryPath: "users/1", csl: { id: key }, bibHtml: `${style}:${key}`, itemType: "book" };
}

const ref = (key: string): ItemRef => ({ groupId: null, key });

/** A fake Zotero whose answers the test releases by hand. */
class FakeSource implements ItemSource {
  calls: { refs: ItemRef[]; resolve: (m: Map<string, ZoteroItem>) => void; reject: (e: Error) => void }[] = [];
  fetch(refs: ItemRef[]): Promise<Map<string, ZoteroItem>> {
    return new Promise((resolve, reject) => this.calls.push({ refs, resolve, reject }));
  }
}

function answer(keys: string[], style = "s1"): Map<string, ZoteroItem> {
  return new Map(keys.map((k) => [itemId(ref(k)), item(k, style)]));
}

const flushMicrotasks = () => new Promise<void>((r) => setImmediate(r));

test("batches requests, then marks unreturned items missing", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  let updates = 0;
  cache.onUpdate(() => updates++);
  cache.request([ref("AAAAAAAA"), ref("BBBBBBBB")]);
  cache.request([ref("AAAAAAAA")]);
  assert.equal(src.calls.length, 0);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 1);
  assert.deepEqual(src.calls[0].refs.map((r) => r.key), ["AAAAAAAA", "BBBBBBBB"]);
  assert.equal(cache.state(ref("AAAAAAAA")), "loading");
  src.calls[0].resolve(answer(["AAAAAAAA"]));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "loaded");
  assert.equal(cache.state(ref("BBBBBBBB")), "missing");
  assert.equal(updates, 1);
  cache.request([ref("AAAAAAAA"), ref("BBBBBBBB")]);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 1, "loaded and missing items are not refetched");
});

test("a failed fetch is labelled failed, not missing, and held until retryFailed()", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  let updates = 0;
  cache.onUpdate(() => updates++);
  cache.request([ref("AAAAAAAA"), ref("BBBBBBBB")]);
  mock.timers.tick(30);
  src.calls[0].reject(new ZoteroError("Could not reach Zotero.", "unreachable"));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "failed");
  assert.equal(cache.error(ref("AAAAAAAA")), "Could not reach Zotero.");
  assert.equal(cache.unreachable(ref("AAAAAAAA")), true);
  assert.equal(updates, 1);
  let redrawn: string[] = [];
  const off = cache.onUpdate((ids) => (redrawn = [...ids]));
  cache.refreshFailed();
  assert.deepEqual(redrawn, ["user/AAAAAAAA", "user/BBBBBBBB"], "only the failed items redraw");
  off();
  updates = 1;
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(60000);
  assert.equal(src.calls.length, 1, "no request and no timer while failed");
  assert.equal(updates, 1, "nothing re-renders while waiting");
  cache.retryFailed();
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2);
  assert.deepEqual(src.calls[1].refs.map((r) => r.key), ["AAAAAAAA", "BBBBBBBB"]);
  assert.equal(updates, 1, "no re-render until the answer arrives");
  src.calls[1].resolve(answer(["AAAAAAAA", "BBBBBBBB"]));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "loaded");
  assert.equal(cache.error(ref("AAAAAAAA")), undefined);
  assert.equal(updates, 2);
  cache.refreshFailed();
  assert.equal(updates, 2, "nothing failed, nothing redraws");
  cache.retryFailed();
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "nothing left to retry");
});

test("a refused request is retried once, not again; outcomes are reported after they are recorded", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  const seen: [unknown, string][] = [];
  cache.onFetchOutcome((e) => seen.push([e, cache.state(ref("AAAAAAAA"))]));
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  const err = new ZoteroError("Zotero returned 400: unknown style", "http");
  src.calls[0].reject(err);
  await flushMicrotasks();
  assert.deepEqual(seen, [[err, "failed"]], "the listener sees the item already marked failed");
  assert.equal(cache.unreachable(ref("AAAAAAAA")), false, "a refusal is something to fix, not to wait out");
  cache.retryFailed();
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "one retry, in case the refusal was passing");
  src.calls[1].reject(err);
  await flushMicrotasks();
  cache.retryFailed();
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "a lasting refusal, such as a bad style, is not retried again");
  assert.equal(cache.state(ref("AAAAAAAA")), "failed");
  cache.clear();
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  src.calls[2].resolve(answer(["AAAAAAAA"]));
  await flushMicrotasks();
  assert.deepEqual(seen[2], [null, "loaded"]);
});

test("clear() drops answers to requests made before it", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  cache.clear();
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "the item is requested again after clear");
  src.calls[1].resolve(answer(["AAAAAAAA"], "new"));
  src.calls[0].resolve(answer(["AAAAAAAA"], "old"));
  await flushMicrotasks();
  assert.equal(cache.get(ref("AAAAAAAA"))?.bibHtml, "new:AAAAAAAA");
});

test("clear() also discards a stale failure", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  cache.clear();
  src.calls[0].reject(new Error("400 unknown style"));
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "loading");
  assert.equal(cache.error(ref("AAAAAAAA")), undefined);
});

test("each library is fetched separately, so one failing library does not fail the others", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  const group: ItemRef = { groupId: "42", key: "GGGGGGGG" };
  cache.request([ref("AAAAAAAA"), group]);
  const outcomes: unknown[] = [];
  cache.onFetchOutcome((e) => outcomes.push(e));
  mock.timers.tick(30);
  assert.equal(src.calls.length, 1);
  src.calls[0].resolve(answer(["AAAAAAAA"]));
  await flushMicrotasks();
  assert.equal(src.calls.length, 2);
  const err = new ZoteroError("Zotero returned 404", "http");
  src.calls[1].reject(err);
  await flushMicrotasks();
  assert.equal(cache.state(ref("AAAAAAAA")), "loaded");
  assert.equal(cache.state(group), "failed");
  assert.deepEqual(outcomes, [err], "one outcome for the whole flush");
});

test("clear() during a multi-library flush stops the rest of it", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  cache.request([ref("AAAAAAAA"), { groupId: "42", key: "GGGGGGGG" }]);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 1);
  cache.clear();
  src.calls[0].resolve(answer(["AAAAAAAA"]));
  await flushMicrotasks();
  assert.equal(src.calls.length, 1, "the group library is not fetched after clear()");
  assert.equal(cache.state({ groupId: "42", key: "GGGGGGGG" }), "loading");
});

test("retryFailed(true) leaves refused items, and their one retry, alone", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  cache.request([ref("AAAAAAAA")]);
  mock.timers.tick(30);
  src.calls[0].reject(new ZoteroError("Zotero returned 500", "http"));
  await flushMicrotasks();
  assert.deepEqual(cache.retryFailed(true), []);
  assert.equal(cache.retryFailed().length, 1, "the one retry is still there");
});

/** Answers each request at once with every item, except what `refuse` returns an error for. */
function autoSource(refuse: (refs: ItemRef[]) => Error | null) {
  const calls: ItemRef[][] = [];
  const fetch = (refs: ItemRef[]): Promise<Map<string, ZoteroItem>> => {
    calls.push(refs);
    const error = refuse(refs);
    if (error) return Promise.reject(error);
    return Promise.resolve(new Map(refs.map((r) => [itemId(r), { ...item(r.key), ref: r }])));
  };
  return { calls, fetch };
}

const many = (n: number) => Array.from({ length: n }, (_, i) => ref(`ITEM${String(i).padStart(4, "0")}`));

test("a batch that fails keeps the items other batches brought", async () => {
  const src = autoSource((refs) => (refs.some((r) => r.key === "ITEM0060") ? new ZoteroError("Zotero returned 500", "http", 500) : null));
  const cache = new ItemCache(src, 30);
  const refs = many(120);
  cache.request(refs);
  mock.timers.tick(30);
  await flushMicrotasks();
  assert.deepEqual(src.calls.map((c) => c.length), [50, 50, 20]);
  assert.deepEqual([0, 60, 119].map((i) => cache.state(refs[i])), ["loaded", "failed", "loaded"]);
});

test("with Zotero away, the first batch's failure stands for the rest", async () => {
  const src = autoSource(() => new ZoteroError("Could not reach Zotero.", "unreachable"));
  const cache = new ItemCache(src, 30);
  const refs = many(120);
  cache.request(refs);
  mock.timers.tick(30);
  await flushMicrotasks();
  assert.equal(src.calls.length, 1);
  assert.equal(cache.state(refs[119]), "failed");
  assert.equal(cache.isPending(refs[119]), false);
});

test("load() goes ahead without a library Zotero can't read, and fails for anything else", async () => {
  const group: ItemRef = { groupId: "42", key: "GGGGGGGG" };
  let error = new ZoteroError("Zotero returned 404", "http", 404);
  const src = autoSource((refs) => (refs[0].groupId === "42" ? error : null));
  const cache = new ItemCache(src, 30);
  await cache.load([group, ref("AAAAAAAA")]);
  assert.equal(cache.state(ref("AAAAAAAA")), "loaded");
  assert.equal(cache.state(group), "failed");

  // zotero.org refusing the group while the app is closed is the same refusal.
  error = new ZoteroError("The app isn't reachable, and zotero.org failed too", "unreachable");
  error.web = new ZoteroError("Your key can't read this group", "http", 403);
  await cache.load([group, ref("BBBBBBBB")]);
  assert.equal(cache.state(ref("BBBBBBBB")), "loaded");

  // A passing error would lose citations from the copy, so it's thrown.
  error = new ZoteroError("Zotero returned 500", "http", 500);
  await assert.rejects(cache.load([group]), /500/);
  error = new ZoteroError("Could not reach Zotero.", "unreachable");
  await assert.rejects(cache.load([group]), /reach/);
});

test("load() overtaken by clear() loads again rather than coming back empty", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  const loading = cache.load([ref("AAAAAAAA")]);
  cache.clear();
  src.calls[0].resolve(answer(["AAAAAAAA"], "old"));
  await flushMicrotasks();
  src.calls[1].resolve(answer(["AAAAAAAA"], "new"));
  await loading;
  assert.equal(cache.get(ref("AAAAAAAA"))?.bibHtml, "new:AAAAAAAA");
});

test("recheck() refetches edited items and missing ones Zotero now has, and redraws only what differs", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  const [a, b, c] = [ref("AAAAAAAA"), ref("BBBBBBBB"), ref("CCCCCCCC")];
  cache.request([a, b, c]);
  mock.timers.tick(30);
  src.calls[0].resolve(answer(["AAAAAAAA"], "old"));
  await flushMicrotasks();
  const redrawn: string[][] = [];
  cache.onUpdate((ids) => redrawn.push([...ids]));

  // DDDDDDDD was edited too, but no note cites it. BBBBBBBB and CCCCCCCC are now in the search copy.
  cache.recheck([a, ref("DDDDDDDD")], (r) => r.key !== "DDDDDDDD");
  mock.timers.tick(30);
  assert.deepEqual(src.calls[1].refs, [a, b, c]);
  assert.equal(cache.get(a)?.bibHtml, "old:AAAAAAAA", "the old entry shows until the answer arrives");
  assert.equal(cache.state(b), "missing");
  src.calls[1].resolve(answer(["AAAAAAAA", "BBBBBBBB"], "new"));
  await flushMicrotasks();
  assert.equal(cache.get(a)?.bibHtml, "new:AAAAAAAA");
  assert.equal(cache.state(b), "loaded");
  assert.equal(cache.state(c), "missing");
  assert.deepEqual(redrawn, [["user/AAAAAAAA", "user/BBBBBBBB"]]);

  cache.recheck([], () => false);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "nothing edited or found, nothing asked");
});

test("a recheck that fails keeps the loaded item, and is tried again once Zotero is back", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  const a = ref("AAAAAAAA");
  cache.request([a]);
  mock.timers.tick(30);
  src.calls[0].resolve(answer(["AAAAAAAA"], "old"));
  await flushMicrotasks();
  cache.recheck([a], () => false);
  mock.timers.tick(30);
  src.calls[1].reject(new ZoteroError("Could not reach Zotero.", "unreachable"));
  await flushMicrotasks();
  assert.equal(cache.state(a), "loaded");
  cache.retryFailed();
  mock.timers.tick(30);
  src.calls[2].resolve(answer(["AAAAAAAA"], "new"));
  await flushMicrotasks();
  assert.equal(cache.get(a)?.bibHtml, "new:AAAAAAAA");
});

test("a recheck Zotero refused twice doesn't hold back the next edit's", async () => {
  let refuse = false;
  const src = autoSource(() => (refuse ? new ZoteroError("Zotero returned 500", "http", 500) : null));
  const cache = new ItemCache(src, 30);
  const a = ref("AAAAAAAA");
  const settle = async () => {
    mock.timers.tick(30);
    await flushMicrotasks();
  };
  cache.request([a]);
  await settle();
  refuse = true;
  cache.recheck([a], () => false);
  await settle();
  cache.retryFailed();
  await settle();
  cache.retryFailed();
  await settle();
  assert.equal(src.calls.length, 3, "the refused recheck is retried once");
  refuse = false;
  cache.recheck([a], () => false);
  await settle();
  assert.equal(src.calls.length, 4);
  assert.equal(cache.error(a), undefined);
});

test("load() fails, and asks nothing more, once the plugin is turned off", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  const loading = cache.load([ref("AAAAAAAA")]);
  cache.destroy();
  src.calls[0].resolve(answer(["AAAAAAAA"], "old"));
  await assert.rejects(loading, /turned off/);
  assert.equal(src.calls.length, 1);
});

test("refreshFailed(true) redraws only failed items whose saved reference changed", async () => {
  const src = autoSource(() => new ZoteroError("Zotero returned 404", "http", 404));
  const cache = new ItemCache(src, 30);
  const saved = new Map<string, string>();
  cache.savedText = (r) => saved.get(r.key);
  cache.request([ref("AAAAAAAA"), ref("BBBBBBBB")]);
  mock.timers.tick(30);
  await flushMicrotasks();
  const redrawn: string[][] = [];
  cache.onUpdate((ids) => redrawn.push([...ids]));
  cache.refreshFailed(true);
  assert.deepEqual(redrawn, [], "a sync that changed nothing redraws nothing");
  saved.set("AAAAAAAA", "Lee. A title. Nature (2019).");
  cache.refreshFailed(true);
  cache.refreshFailed(true);
  assert.deepEqual(redrawn, [["user/AAAAAAAA"]]);
});

test("an item edited again while its recheck is out is asked for once more", async () => {
  const src = new FakeSource();
  const cache = new ItemCache(src, 30);
  const a = ref("AAAAAAAA");
  cache.request([a]);
  mock.timers.tick(30);
  src.calls[0].resolve(answer(["AAAAAAAA"], "s1"));
  await flushMicrotasks();
  cache.recheck([a], () => false);
  mock.timers.tick(30);
  cache.recheck([a], () => false);
  mock.timers.tick(30);
  assert.equal(src.calls.length, 2, "one request at a time");
  // From before the second edit
  src.calls[1].resolve(answer(["AAAAAAAA"], "s2"));
  await flushMicrotasks();
  mock.timers.tick(30);
  assert.equal(src.calls.length, 3);
  src.calls[2].resolve(answer(["AAAAAAAA"], "s3"));
  await flushMicrotasks();
  mock.timers.tick(30);
  assert.equal(cache.get(a)?.bibHtml, "s3:AAAAAAAA");
  assert.equal(src.calls.length, 3, "and not again after that");
});
