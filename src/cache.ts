import { type ItemRef, itemId } from "./citations.ts";
import { ZoteroError, type ZoteroItem, isUnavailable, libraryRefused, onlyUnreachable } from "./csl.ts";

/** Items asked for in one request */
const BATCH = 50;

export interface ItemSource<T = ZoteroItem> {
  /** Items by ref, all from one library and at most BATCH of them; those Zotero doesn't have are left out. */
  fetch(refs: ItemRef[]): Promise<Map<string, T>>;
}

export type ItemState = "loaded" | "loading" | "missing" | "failed";

/**
 * Holds fetched Zotero items for the session and notifies listeners when entries change. Items are
 * papers by default; a second cache holds annotations, which load and fail on their own.
 */
export class ItemCache<T = ZoteroItem> {
  private items = new Map<string, T>();
  /** Items Zotero answered for but did not return */
  private missing = new Map<string, ItemRef>();
  /** Loaded and missing items to ask for again (see recheck); they stay as they are until the answer */
  private stale = new Set<string>();
  /** Items edited while a request for them was out, whose answer may be from before the edit */
  private editedWhilePending = new Set<string>();
  /** Items whose fetch failed, with the error, held until retryFailed() or clear() */
  private failed = new Map<
    string,
    { ref: ItemRef; error: string; unavailable: boolean; unreachable: boolean; /** The savedText views last drew */ saved?: string }
  >();
  /** Refused items (not Zotero being away) already retried once; they wait for clear() now */
  private retriedRefused = new Set<string>();
  private pending = new Set<string>();
  private queue: ItemRef[] = [];
  private flushTimer: number | null = null;
  private listeners = new Set<(ids: Set<string>) => void>();
  private outcomeListeners = new Set<(error: unknown) => void>();
  /** Bumped by clear(), so answers to requests made before it are dropped */
  private generation = 0;
  private destroyed = false;
  version = 0;

  /**
   * A short reference this device keeps for an item, shown while Zotero hasn't formatted it (offline,
   * say). Set by the plugin from the search cache; none by default.
   */
  savedText: (ref: ItemRef) => string | undefined = () => undefined;
  /**
   * True while those saved references haven't been read yet (just after Obsidian starts). An item
   * that failed only because Zotero didn't answer then shows as loading, not as an error, since its
   * saved reference may be about to arrive.
   */
  savedPending: () => boolean = () => false;

  private client: ItemSource<T>;
  private flushDelayMs: number;

  constructor(client: ItemSource<T>, flushDelayMs = 30) {
    this.client = client;
    this.flushDelayMs = flushDelayMs;
  }

  onUpdate(listener: (ids: Set<string>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Hears each fetch's outcome after the cache has recorded it: null on success, else the error. */
  onFetchOutcome(listener: (error: unknown) => void): () => void {
    this.outcomeListeners.add(listener);
    return () => this.outcomeListeners.delete(listener);
  }

  get(ref: ItemRef): T | undefined {
    return this.items.get(itemId(ref));
  }

  /** True while the item has been requested and its answer has not arrived. */
  isPending(ref: ItemRef): boolean {
    return this.pending.has(itemId(ref));
  }

  /**
   * Re-renders views citing items whose fetch failed, without refetching; none if nothing failed.
   * newSavedOnly: only those whose saved reference changed, as most syncs change none.
   */
  refreshFailed(newSavedOnly = false): void {
    const ids = new Set<string>();
    for (const [id, f] of this.failed) {
      const saved = this.savedText(f.ref);
      if (!newSavedOnly || saved !== f.saved) ids.add(id);
      f.saved = saved;
    }
    if (ids.size) this.notify(ids);
  }

  /** True while some item is held because Zotero could not be reached. */
  hasUnavailableFailures(): boolean {
    for (const f of this.failed.values()) if (f.unavailable) return true;
    return false;
  }

  /** Why the item's fetch failed, if it did. */
  error(ref: ItemRef): string | undefined {
    return this.failed.get(itemId(ref))?.error;
  }

  /**
   * True if the item's fetch failed only because Zotero didn't answer (closed, offline, timed out),
   * not for something the person can fix, such as a refused key or style.
   */
  unreachable(ref: ItemRef): boolean {
    return this.failed.get(itemId(ref))?.unreachable ?? false;
  }

  state(ref: ItemRef): ItemState {
    const id = itemId(ref);
    if (this.items.has(id)) return "loaded";
    if (this.missing.has(id)) return "missing";
    if (this.failed.has(id)) return "failed";
    return "loading";
  }

  /** Queues fetches for refs not yet loaded. */
  request(refs: ItemRef[]): void {
    for (const ref of refs) {
      const id = itemId(ref);
      if (this.failed.has(id) || this.pending.has(id)) continue;
      if ((this.items.has(id) || this.missing.has(id)) && !this.stale.has(id)) continue;
      this.pending.add(id);
      this.queue.push(ref);
    }
    if (this.queue.length && this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => void this.flush(), this.flushDelayMs);
    }
  }

  /**
   * Fetches refs now and waits for them. Items in a library Zotero can't read (a group it doesn't
   * have, say) are recorded as failed and the rest still load; any other error is thrown, as it may
   * pass or be fixed, and leaving those items out would lose citations.
   */
  async load(refs: ItemRef[]): Promise<void> {
    const need = refs.filter((r) => !this.items.has(itemId(r)));
    if (!need.length) return;
    const generation = this.generation;
    const errors = await this.fetchAll(need);
    if (this.destroyed) throw new Error("Zite was turned off.");
    // clear() meanwhile (a new style, say) dropped what came: load it again.
    if (generation !== this.generation) return this.load(refs);
    for (const error of errors) if (!libraryRefused(error)) throw error;
  }

  /**
   * Asks again for loaded items that were edited in Zotero, and for missing ones it now has. Views
   * keep what they show until the answer arrives, and redraw only if it differs.
   */
  recheck(edited: ItemRef[], held: (ref: ItemRef) => boolean): void {
    const refs = [
      ...edited.filter((r) => this.items.has(itemId(r))),
      ...[...this.missing.values()].filter(held),
    ];
    for (const ref of refs) {
      const id = itemId(ref);
      this.stale.add(id);
      if (this.pending.has(id)) this.editedWhilePending.add(id);
      // An earlier recheck that Zotero refused doesn't hold back this one: there's something new to get.
      this.failed.delete(id);
      this.retriedRefused.delete(id);
    }
    this.request(refs);
  }

  /** Forgets every entry, for example after the citation style changes. */
  clear(): void {
    this.generation++;
    this.items.clear();
    this.missing.clear();
    this.stale.clear();
    this.editedWhilePending.clear();
    this.failed.clear();
    this.retriedRefused.clear();
    this.pending.clear();
    this.queue = [];
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.notify(null);
  }

  /**
   * Fetches failed items again, once Zotero is known to be usable. Items that failed because Zotero
   * was away are retried every time; items Zotero refused (a bad style, a passing 500) get one
   * retry, since a lasting refusal would only repeat. Views keep showing the failure until the
   * answer arrives, so only notes citing these items re-render, and only once.
   */
  retryFailed(unavailableOnly = false): ItemRef[] {
    const refs: ItemRef[] = [];
    for (const [id, { ref, unavailable }] of this.failed) {
      if (!unavailable) {
        if (unavailableOnly) continue;
        if (this.retriedRefused.has(id)) continue;
        this.retriedRefused.add(id);
      }
      this.failed.delete(id);
      refs.push(ref);
    }
    this.request(refs);
    return refs;
  }

  /**
   * Re-renders without refetching: every view (display-only setting changes), or only views citing
   * these items.
   */
  refresh(refs?: ItemRef[]): void {
    if (refs && !refs.length) return;
    this.notify(refs ? new Set(refs.map(itemId)) : null);
  }

  destroy(): void {
    this.destroyed = true;
    this.clear();
    this.listeners.clear();
    this.outcomeListeners.clear();
  }

  private reportOutcome(error: unknown): void {
    this.outcomeListeners.forEach((l) => l(error));
  }

  private notify(ids: Set<string> | null): void {
    this.version++;
    const all = ids ?? new Set(["*"]);
    this.listeners.forEach((l) => l(all));
  }

  private store(refs: ItemRef[], got: Map<string, T>): void {
    const ids = new Set<string>();
    const again: ItemRef[] = [];
    for (const ref of refs) {
      const id = itemId(ref);
      this.pending.delete(id);
      this.failed.delete(id);
      this.retriedRefused.delete(id);
      if (this.editedWhilePending.delete(id)) again.push(ref);
      else this.stale.delete(id);
      const item = got.get(id);
      // Still missing: nothing to redraw.
      if (!item && this.missing.has(id)) continue;
      ids.add(id);
      if (item) {
        this.items.set(id, item);
        this.missing.delete(id);
      } else {
        this.items.delete(id);
        this.missing.set(id, ref);
      }
    }
    if (again.length) this.request(again);
    if (ids.size) this.notify(ids);
  }

  private async flush(): Promise<void> {
    this.flushTimer = null;
    const batch = this.queue;
    this.queue = [];
    await this.fetchAll(batch);
  }

  /**
   * Fetches refs in batches, each recorded as it arrives, so one that fails doesn't cost the others.
   * Batches hold one library each, as Zotero may refuse a single library. Returns the errors.
   */
  private async fetchAll(refs: ItemRef[]): Promise<Error[]> {
    const generation = this.generation;
    const errors: Error[] = [];
    const queue = batches(refs);
    for (let batch = queue.shift(); batch; batch = queue.shift()) {
      const error = await this.fetchBatch(batch);
      // clear() or destroy() started over: the rest is no longer wanted.
      if (generation !== this.generation) break;
      if (error === null) continue;
      errors.push(error);
      if (isUnavailable(error) && !libraryRefused(error)) {
        // Zotero is away: the rest would only wait to fail the same way.
        if (queue.length) this.markFailed(queue.flat(), error);
        break;
      }
    }
    // One report for all; Zotero being unavailable outweighs a refused request.
    this.reportOutcome(errors.find(isUnavailable) ?? errors[0] ?? null);
    return errors;
  }

  /** Fetches and records one batch; returns the error, or null. */
  private async fetchBatch(batch: ItemRef[]): Promise<Error | null> {
    const generation = this.generation;
    let got: Map<string, T>;
    try {
      got = await this.client.fetch(batch);
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      if (generation === this.generation) this.markFailed(batch, error);
      return error;
    }
    if (generation === this.generation) this.store(batch, got);
    return null;
  }

  private markFailed(batch: ItemRef[], e: unknown): void {
    const error = e instanceof ZoteroError ? e.message : String(e);
    const unavailable = isUnavailable(e);
    const unreachable = onlyUnreachable(e);
    const ids = new Set<string>();
    for (const ref of batch) {
      const id = itemId(ref);
      ids.add(id);
      this.pending.delete(id);
      this.editedWhilePending.delete(id);
      this.failed.set(id, { ref, error, unavailable, unreachable, saved: this.savedText(ref) });
    }
    this.notify(ids);
  }
}

/** Splits refs into requests: one library each, at most BATCH items. */
function batches(refs: ItemRef[]): ItemRef[][] {
  const byLibrary = new Map<string | null, ItemRef[]>();
  for (const ref of refs) {
    const list = byLibrary.get(ref.groupId);
    if (list) list.push(ref);
    else byLibrary.set(ref.groupId, [ref]);
  }
  const out: ItemRef[][] = [];
  for (const list of byLibrary.values()) {
    for (let i = 0; i < list.length; i += BATCH) out.push(list.slice(i, i + BATCH));
  }
  return out;
}
