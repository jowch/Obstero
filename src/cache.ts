import { type ItemRef, itemId } from "./citations.ts";
import { ZoteroError, type ZoteroItem, isUnavailable } from "./csl.ts";

export interface ItemSource {
  fetch(refs: ItemRef[]): Promise<Map<string, ZoteroItem>>;
}

export type ItemState = "loaded" | "loading" | "missing" | "failed";

/** Holds fetched Zotero items for the session and notifies listeners when entries change. */
export class ItemCache {
  private items = new Map<string, ZoteroItem>();
  /** Items Zotero answered for but did not return */
  private missing = new Set<string>();
  /**
   * Items whose fetch failed, held until retryFailed() (Zotero unavailable) or clear() (an HTTP
   * error, such as a bad style, which a retry would only repeat)
   */
  private failed = new Map<string, { ref: ItemRef; retryable: boolean }>();
  private pending = new Set<string>();
  private queue: ItemRef[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<(ids: Set<string>) => void>();
  private outcomeListeners = new Set<(error: unknown) => void>();
  /** Bumped by clear(), so answers to requests made before it are dropped */
  private generation = 0;
  lastError: string | null = null;
  version = 0;

  private client: ItemSource;
  private flushDelayMs: number;

  constructor(client: ItemSource, flushDelayMs = 30) {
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

  get(ref: ItemRef): ZoteroItem | undefined {
    return this.items.get(itemId(ref));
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
      if (this.items.has(id) || this.missing.has(id) || this.failed.has(id) || this.pending.has(id)) continue;
      this.pending.add(id);
      this.queue.push(ref);
    }
    if (this.queue.length && this.flushTimer === null) {
      this.flushTimer = setTimeout(() => void this.flush(), this.flushDelayMs);
    }
  }

  /** Fetches refs now and waits for them. */
  async load(refs: ItemRef[]): Promise<void> {
    const need = refs.filter((r) => !this.items.has(itemId(r)));
    if (!need.length) return;
    const generation = this.generation;
    let got: Map<string, ZoteroItem>;
    try {
      got = await this.client.fetch(need);
    } catch (e) {
      this.reportOutcome(e);
      throw e;
    }
    if (generation === this.generation) this.store(need, got);
    this.reportOutcome(null);
  }

  /** Forgets every entry, for example after the citation style changes. */
  clear(): void {
    this.generation++;
    this.items.clear();
    this.missing.clear();
    this.failed.clear();
    this.pending.clear();
    this.queue = [];
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.lastError = null;
    this.notify(null);
  }

  /**
   * Fetches failed items again, for example once Zotero is back. Their views keep showing the
   * failure until the answer arrives, so only notes citing them re-render, and only once.
   */
  retryFailed(): void {
    const refs: ItemRef[] = [];
    for (const [id, { ref, retryable }] of this.failed) {
      if (!retryable) continue;
      this.failed.delete(id);
      refs.push(ref);
    }
    this.request(refs);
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

  private store(refs: ItemRef[], got: Map<string, ZoteroItem>): void {
    const ids = new Set<string>();
    for (const ref of refs) {
      const id = itemId(ref);
      ids.add(id);
      this.pending.delete(id);
      this.failed.delete(id);
      const item = got.get(id);
      if (item) this.items.set(id, item);
      else this.missing.add(id);
    }
    // Another library's fetch may still have failed; keep its error until those items load.
    if (!this.failed.size) this.lastError = null;
    this.notify(ids);
  }

  private async flush(): Promise<void> {
    this.flushTimer = null;
    const batch = this.queue;
    this.queue = [];
    // One fetch per library, so a library Zotero refuses does not fail items from the others.
    const byLibrary = new Map<string | null, ItemRef[]>();
    for (const ref of batch) {
      const refs = byLibrary.get(ref.groupId) ?? [];
      refs.push(ref);
      byLibrary.set(ref.groupId, refs);
    }
    let outcome: unknown = null;
    for (const refs of byLibrary.values()) {
      const error = await this.fetchBatch(refs);
      // One report per flush; Zotero being unavailable outweighs a refused request.
      if (error !== null && (outcome === null || isUnavailable(error))) outcome = error;
    }
    this.reportOutcome(outcome);
  }

  /** Fetches and records one library's items; returns the error, or null. */
  private async fetchBatch(batch: ItemRef[]): Promise<unknown> {
    const generation = this.generation;
    let got: Map<string, ZoteroItem>;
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
    this.lastError = e instanceof ZoteroError ? e.message : String(e);
    // Retry only failures from Zotero being away, which the status ping also sees. A refused
    // request (such as an unknown style) or a bad answer would fail the same way again, so those
    // wait for Reload or a style change.
    const retryable = isUnavailable(e);
    const ids = new Set<string>();
    for (const ref of batch) {
      const id = itemId(ref);
      ids.add(id);
      this.pending.delete(id);
      this.failed.set(id, { ref, retryable });
    }
    this.notify(ids);
  }
}
