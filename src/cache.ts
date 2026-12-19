import { Events } from "obsidian";
import { ItemRef, itemId } from "./citations.ts";
import { ZoteroClient, ZoteroError, ZoteroItem } from "./zotero.ts";

const RETRY_MS = 15000;

/** Holds fetched Zotero items for the session and fires "updated" when new ones arrive. */
export class ItemCache extends Events {
  private items = new Map<string, ZoteroItem>();
  /** Items Zotero did not return, so they are not requested again on every render */
  private missing = new Set<string>();
  private pending = new Set<string>();
  private queue: ItemRef[] = [];
  private timer: number | null = null;
  lastError: string | null = null;
  version = 0;

  constructor(private client: ZoteroClient) {
    super();
  }

  get(ref: ItemRef): ZoteroItem | undefined {
    return this.items.get(itemId(ref));
  }

  isMissing(ref: ItemRef): boolean {
    return this.missing.has(itemId(ref));
  }

  /** Queues fetches for refs not yet loaded. Returns true when every ref is already loaded. */
  request(refs: ItemRef[]): boolean {
    let ready = true;
    for (const ref of refs) {
      const id = itemId(ref);
      if (this.items.has(id) || this.missing.has(id)) continue;
      ready = false;
      if (this.pending.has(id)) continue;
      this.pending.add(id);
      this.queue.push(ref);
    }
    if (this.queue.length && this.timer === null) {
      this.timer = window.setTimeout(() => void this.flush(), 30);
    }
    return ready;
  }

  /** Fetches refs now and waits for them. */
  async load(refs: ItemRef[]): Promise<void> {
    const need = refs.filter((r) => !this.items.has(itemId(r)));
    if (!need.length) return;
    const got = await this.client.fetch(need);
    this.store(need, got);
  }

  clear(): void {
    this.items.clear();
    this.missing.clear();
    this.lastError = null;
    this.version++;
    this.trigger("updated");
  }

  private store(refs: ItemRef[], got: Map<string, ZoteroItem>): void {
    for (const ref of refs) {
      const id = itemId(ref);
      this.pending.delete(id);
      const item = got.get(id);
      // A search result has no formatted entry; replace it with the full item.
      if (item) this.items.set(id, item);
      else this.missing.add(id);
    }
    this.lastError = null;
    this.version++;
    this.trigger("updated");
  }

  private async flush(): Promise<void> {
    this.timer = null;
    const batch = this.queue;
    this.queue = [];
    try {
      this.store(batch, await this.client.fetch(batch));
    } catch (e) {
      for (const ref of batch) this.pending.delete(itemId(ref));
      this.lastError = e instanceof ZoteroError ? e.message : String(e);
      // Hold these back for a while so a closed Zotero does not cause a request on every keystroke.
      const ids = batch.map(itemId);
      for (const id of ids) this.missing.add(id);
      window.setTimeout(() => {
        for (const id of ids) this.missing.delete(id);
        this.version++;
        this.trigger("updated");
      }, RETRY_MS);
      this.version++;
      this.trigger("updated");
    }
  }
}
