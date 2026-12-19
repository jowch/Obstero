import { type ItemRef, itemId } from "./citations.ts";
import { ZoteroError, type ZoteroItem, isUnavailable } from "./csl.ts";

export interface ItemSource<T = ZoteroItem> {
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
  private missing = new Set<string>();
  /** Items whose fetch failed, with the error, held until retryFailed() or clear() */
  private failed = new Map<string, { ref: ItemRef; error: string; unavailable: boolean }>();
  /** Refused items (not Zotero being away) already retried once; they wait for clear() now */
  private retriedRefused = new Set<string>();
  private pending = new Set<string>();
  /** Every ref asked for since the last clear(), so refetch() can ask again */
  private known = new Map<string, ItemRef>();
  /** Items refetch() found already out: asked again once their answer lands */
  private refetchAfter = new Set<string>();
  private queue: ItemRef[] = [];
  private flushTimer: number | null = null;
  private listeners = new Set<(ids: Set<string>) => void>();
  private outcomeListeners = new Set<(error: unknown) => void>();
  /** Bumped by clear(), so answers to requests made before it are dropped */
  private generation = 0;
  version = 0;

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

  /** True while some item is held because Zotero could not be reached. */
  hasUnavailableFailures(): boolean {
    for (const f of this.failed.values()) if (f.unavailable) return true;
    return false;
  }

  /** Why the item's fetch failed, if it did. */
  error(ref: ItemRef): string | undefined {
    const id = itemId(ref);
    // A failed refetch leaves the old entry on screen, which is better shown without an error.
    return this.items.has(id) ? undefined : this.failed.get(id)?.error;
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
      this.known.set(id, ref);
      if (this.items.has(id) || this.missing.has(id) || this.failed.has(id) || this.pending.has(id)) continue;
      this.pending.add(id);
      this.queue.push(ref);
    }
    if (this.queue.length && this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => void this.flush(), this.flushDelayMs);
    }
  }

  /** Fetches refs now and waits for them. */
  async load(refs: ItemRef[]): Promise<void> {
    for (const ref of refs) this.known.set(itemId(ref), ref);
    const need = refs.filter((r) => !this.items.has(itemId(r)));
    if (!need.length) return;
    const generation = this.generation;
    let got: Map<string, T>;
    try {
      got = await this.client.fetch(need);
    } catch (e) {
      this.reportOutcome(e);
      throw e;
    }
    if (generation === this.generation) this.store(need, got);
    this.reportOutcome(null);
  }

  /**
   * Fetches every item asked for again, keeping what is shown until the new answers land: for a
   * switch of source that should not blank the page. A refetch that fails leaves the old entry.
   */
  refetch(): void {
    for (const [id, ref] of this.known) {
      if (this.pending.has(id)) {
        this.refetchAfter.add(id);
        continue;
      }
      this.missing.delete(id);
      this.failed.delete(id);
      this.pending.add(id);
      this.queue.push(ref);
    }
    if (this.queue.length && this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => void this.flush(), this.flushDelayMs);
    }
  }

  /** Forgets every entry, for example after the citation style changes. */
  clear(): void {
    this.generation++;
    this.known.clear();
    this.refetchAfter.clear();
    this.items.clear();
    this.missing.clear();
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
    // A failed refetch still shows its old entry, which request() would skip: queue those directly.
    const shown = refs.filter((r) => this.items.has(itemId(r)) && !this.pending.has(itemId(r)));
    for (const ref of shown) {
      this.pending.add(itemId(ref));
      this.queue.push(ref);
    }
    this.request(refs);
    if (this.queue.length && this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => void this.flush(), this.flushDelayMs);
    }
    return refs;
  }

  /** Re-renders without refetching, for display-only setting changes. */
  refresh(): void {
    this.notify(null);
  }

  destroy(): void {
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
    for (const ref of refs) {
      const id = itemId(ref);
      ids.add(id);
      this.pending.delete(id);
      this.failed.delete(id);
      this.retriedRefused.delete(id);
      const item = got.get(id);
      if (item) this.items.set(id, item);
      // A refetch answered by the web lacks items the app has but hasn't synced: keep what is shown.
      // (An item deleted in Zotero stays shown until Reload, as it always has: items are fetched once.)
      else if (!this.items.has(id)) this.missing.add(id);
    }
    this.notify(ids);
    this.requeueRefetches(refs);
  }

  /** Asks again for items refetch() found out at the time, now that their earlier answer is in. */
  private requeueRefetches(refs: ItemRef[]): void {
    let queued = false;
    for (const ref of refs) {
      const id = itemId(ref);
      if (!this.refetchAfter.delete(id)) continue;
      this.missing.delete(id);
      this.failed.delete(id);
      this.pending.add(id);
      this.queue.push(ref);
      queued = true;
    }
    if (queued && this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => void this.flush(), this.flushDelayMs);
    }
  }

  private async flush(): Promise<void> {
    this.flushTimer = null;
    const batch = this.queue;
    this.queue = [];
    const generation = this.generation;
    // One fetch per library, so a library Zotero refuses does not fail items from the others.
    const byLibrary = new Map<string | null, ItemRef[]>();
    for (const ref of batch) {
      const refs = byLibrary.get(ref.groupId) ?? [];
      refs.push(ref);
      byLibrary.set(ref.groupId, refs);
    }
    let outcome: unknown = null;
    for (const refs of byLibrary.values()) {
      // clear() or destroy() started over: the rest of this batch is no longer wanted.
      if (generation !== this.generation) break;
      const error = await this.fetchBatch(refs);
      // One report per flush; Zotero being unavailable outweighs a refused request.
      if (error !== null && (outcome === null || isUnavailable(error))) outcome = error;
    }
    this.reportOutcome(outcome);
  }

  /** Fetches and records one library's items; returns the error, or null. */
  private async fetchBatch(batch: ItemRef[]): Promise<unknown> {
    const generation = this.generation;
    let got: Map<string, T>;
    try {
      got = await this.client.fetch(batch);
    } catch (e) {
      if (generation === this.generation) this.markFailed(batch, e);
      return e;
    }
    if (generation === this.generation) this.store(batch, got);
    return null;
  }

  private markFailed(batch: ItemRef[], e: unknown): void {
    const error = e instanceof ZoteroError ? e.message : String(e);
    const unavailable = isUnavailable(e);
    const ids = new Set<string>();
    for (const ref of batch) {
      const id = itemId(ref);
      ids.add(id);
      this.pending.delete(id);
      this.failed.set(id, { ref, error, unavailable });
    }
    this.notify(ids);
    this.requeueRefetches(batch);
  }
}
