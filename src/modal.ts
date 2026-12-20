import { App, Editor, Notice, SuggestModal, renderMatches } from "obsidian";
import { type AnnotationInfo, annotationSummary } from "./annotations.ts";
import { escapeLinkText, itemUri } from "./citations.ts";
import { ZoteroError } from "./csl.ts";
import type { AnnotationSearchResult } from "./zotero.ts";
import type { LibraryIndex } from "./library.ts";
import { type Mark, type Segment, highlightRuns } from "./richtext.ts";
import { type PickerEntry, matchRanges } from "./search.ts";

const MARK_TAG: Record<Mark, keyof HTMLElementTagNameMap> = { i: "em", b: "strong", sub: "sub", sup: "sup", sc: "span" };

/**
 * Renders a title's formatted parts as DOM nodes (never innerHTML), with the query's matches in
 * Obsidian's suggestion-highlight style, so a match can run across italic or subscript parts.
 */
function renderRichMatches(el: HTMLElement, segments: Segment[], ranges: [number, number][]): void {
  for (const run of highlightRuns(segments, ranges)) {
    let parent: HTMLElement = el;
    for (const mark of run.marks) {
      parent = parent.createEl(MARK_TAG[mark], mark === "sc" ? { cls: "zite-small-caps" } : {});
    }
    if (run.highlight) parent.createSpan({ cls: "suggestion-highlight", text: run.text });
    else parent.appendText(run.text);
  }
}


/** Searches annotations in one library; ZoteroClient.searchAnnotations. */
export interface AnnotationSearch {
  searchAnnotations(groupId: string | null, query: string, limit: number, peek?: boolean): Promise<AnnotationSearchResult>;
  /** A download of every annotation under way (reading from the web), so results so far are partial */
  annotationLoading?(): { loaded: number; total: number | null } | null;
  /** Hears when that download gets further or ends */
  onAnnotationProgress?(listener: (failure: Error | null, cleared: boolean) => void): () => void;
}

/** While highlights download, search again at most this often as pages land. */
const LOADING_RESEARCH_MS = 500;

/** What the picker lists: items from the in-memory index, or annotations from Zotero. */
export type PickerMode = "items" | "annotations";

type Suggestion =
  | { kind: "item"; entry: PickerEntry }
  /** entry is the item the annotation's file belongs to, which the citation cites */
  | { kind: "annotation"; annotation: AnnotationInfo; entry: PickerEntry };

const PLACEHOLDER: Record<PickerMode, string> = {
  items: "Search Zotero by title, author, journal or year",
  annotations: "Search Zotero highlights and comments",
};

/** Wait this long after typing stops before asking Zotero, which searches annotations itself. */
const ANNOTATION_DEBOUNCE_MS = 250;
const ANNOTATION_LIMIT = 25;

export class CitationModal extends SuggestModal<Suggestion> {
  private lastError: string | null = null;
  /** The query whose first load failed, so it is not retried on every re-render */
  private failedQuery: string | null = null;
  /** How many suggestions the list shows now */
  private shown = 0;
  private unsubscribe: (() => void) | null = null;
  /** Annotation results for the last query Zotero answered, or its error */
  /** partial: found while highlights were still downloading */
  private annotationResults: { query: string; results: Suggestion[]; error: string | null; partial: boolean } | null =
    null;
  private unsubscribeProgress: (() => void) | null = null;
  /** A search again after download progress, waiting to run */
  private progressTimer: number | null = null;
  /** A highlight download stopped with this error, not yet shown */
  private downloadFailure: string | null = null;
  /** The downloaded highlights were dropped (a reload, a new key): the next search loads them again */
  private highlightsCleared = false;
  /** A peek is out; peekAgain: progress came meanwhile, so peek once more when it lands */
  private peeking = false;
  private peekAgain = false;
  private annotationTimer: number | null = null;
  /** Bumped per annotation search, so a late answer to an older query is dropped */
  private annotationSeq = 0;
  /** The query whose search is waiting on the debounce or on Zotero */
  private annotationPending: string | null = null;

  constructor(
    app: App,
    private index: LibraryIndex,
    private zotero: AnnotationSearch,
    private editor: Editor,
    private mode: PickerMode,
  ) {
    super(app);
    this.emptyStateText = "Type to search your Zotero libraries";
    this.limit = 50;
    this.applyMode();
    this.scope.register([], "Tab", () => {
      this.mode = this.mode === "items" ? "annotations" : "items";
      this.applyMode();
      this.inputEl.dispatchEvent(new Event("input"));
      return false;
    });
  }

  private applyMode(): void {
    this.setPlaceholder(PLACEHOLDER[this.mode]);
    this.showInstructions(null);
  }

  /** The key hints, led by how far a highlight download has got while one is under way. */
  private showInstructions(loading: { loaded: number; total: number | null } | null): void {
    const hints = [
      { command: "↑↓", purpose: "to navigate" },
      { command: "↵", purpose: "to cite" },
      { command: "tab", purpose: this.mode === "items" ? "to search highlights" : "to search items" },
      { command: "esc", purpose: "to dismiss" },
    ];
    if (loading && this.mode === "annotations") {
      const n = (x: number) => x.toLocaleString();
      const count = loading.total === null ? "" : `: ${n(loading.loaded)} of ${n(loading.total)}`;
      hints.unshift({ command: "", purpose: `Loading highlights from zotero.org${count}, results so far` });
    }
    this.setInstructions(hints);
  }

  onOpen(): void {
    void super.onOpen();
    // Search what is already loaded, and pick up anything added to Zotero since the last refresh.
    // Re-run the query only while the list is empty (loading, or nothing matched yet), so a refresh
    // landing late never moves the selection the user is arrowing through.
    this.unsubscribe = this.index.onChange(() => {
      if (this.shown === 0) this.inputEl.dispatchEvent(new Event("input"));
    });
    this.index.refresh().catch(() => {});
    this.unsubscribeProgress =
      this.zotero.onAnnotationProgress?.((failure, cleared) => {
        if (failure) this.downloadFailure = failure instanceof ZoteroError ? failure.message : String(failure);
        if (cleared) this.highlightsCleared = true;
        this.searchAfterProgress();
      }) ?? null;
  }

  /**
   * Highlights downloaded further (or all, or stopped): search partial results again, once per short
   * while. These searches only peek, so they never start a download themselves.
   */
  private searchAfterProgress(): void {
    // The count moves on even before the first results are in (not over complete results, such as
    // the app's while a web download finishes in the background).
    if (this.mode === "annotations" && this.annotationResults?.partial !== false) {
      this.showInstructions(this.zotero.annotationLoading?.() ?? null);
    }
    if (this.progressTimer !== null) return;
    this.progressTimer = window.setTimeout(() => {
      this.progressTimer = null;
      const shown = this.annotationResults;
      const query = this.inputEl.value.trim();
      if (this.mode !== "annotations" || !shown || shown.query !== query) return;
      if (this.highlightsCleared) {
        // Nothing left to peek at: search in full, which downloads again.
        this.highlightsCleared = false;
        void this.searchAnnotations(query, ++this.annotationSeq);
      } else if (shown.partial) {
        // A newer peek would drop one still waiting on the web, so let that one land first.
        if (this.peeking) this.peekAgain = true;
        else void this.searchAnnotations(query, ++this.annotationSeq, true);
      }
    }, LOADING_RESEARCH_MS);
  }

  onClose(): void {
    super.onClose();
    this.unsubscribe?.();
    this.unsubscribeProgress?.();
    if (this.annotationTimer !== null) window.clearTimeout(this.annotationTimer);
    if (this.progressTimer !== null) window.clearTimeout(this.progressTimer);
    this.annotationSeq++;
  }

  getSuggestions(query: string): Suggestion[] {
    const results = this.mode === "items" ? this.suggestItems(query) : this.suggestAnnotations(query);
    this.shown = results.length;
    return results;
  }

  private suggestItems(query: string): Suggestion[] {
    if (query.trim().length < 2) {
      this.emptyStateText = "Type to search your Zotero libraries";
      return [];
    }
    if (!this.index.ready) {
      // First open before the background load finished. Show that it is loading; the onChange
      // listener re-runs the query when it lands. A failed load is reported once per query.
      if (this.failedQuery === query && this.lastError) {
        this.emptyStateText = this.lastError;
        return [];
      }
      this.emptyStateText = "Loading your Zotero libraries…";
      this.index.refresh().catch((e) => {
        const msg = e instanceof ZoteroError ? e.message : String(e);
        if (msg !== this.lastError) new Notice(msg, 8000);
        this.lastError = msg;
        this.failedQuery = this.inputEl.value;
        this.inputEl.dispatchEvent(new Event("input"));
      });
      return [];
    }
    this.lastError = null;
    // Shown only when nothing matches: say so, or why some libraries may be missing.
    this.emptyStateText = this.index.lastError ?? "No matching items in Zotero";
    return this.index.search(query, this.limit).map((entry) => ({ kind: "item", entry }));
  }

  /**
   * Annotations are too many to hold in memory, so Zotero searches them. Results for the current
   * query come back here; a new query waits for typing to pause, then re-runs this when answered.
   */
  private suggestAnnotations(query: string): Suggestion[] {
    const q = query.trim();
    if (q.length < 2) {
      this.emptyStateText = "Type to search the text and comments of your Zotero highlights";
      return [];
    }
    // Highlights dropped since these results (a new key, say): they may be another library's.
    if (this.highlightsCleared) this.annotationResults = null;
    const cached = this.annotationResults;
    if (cached?.query === q) {
      // Partial results with the download over (it ended while the picker showed items, say): show
      // them, and look again at all that arrived.
      if (cached.partial && !this.zotero.annotationLoading?.()) this.searchAfterProgress();
      // Back to a query already answered: a search still waiting for another one is moot.
      if (this.annotationPending !== null) {
        if (this.annotationTimer !== null) window.clearTimeout(this.annotationTimer);
        this.annotationTimer = null;
        this.annotationPending = null;
        this.annotationSeq++;
      }
      this.showInstructions(cached.partial ? (this.zotero.annotationLoading?.() ?? null) : null);
      this.emptyStateText = cached.error ?? "No matching highlights in Zotero";
      return cached.results;
    }
    this.emptyStateText = "Searching highlights…";
    // Re-runs for the same query (the item index loading, say) leave its search alone.
    if (this.annotationPending === q) return [];
    if (this.annotationTimer !== null) window.clearTimeout(this.annotationTimer);
    this.annotationPending = q;
    const seq = ++this.annotationSeq;
    this.annotationTimer = window.setTimeout(() => {
      this.annotationTimer = null;
      void this.searchAnnotations(q, seq);
    }, ANNOTATION_DEBOUNCE_MS);
    return [];
  }

  /** peek: a search again while highlights download, which reads what has arrived and asks for nothing new */
  private async searchAnnotations(query: string, seq: number, peek = false): Promise<void> {
    const loadingAtStart = this.zotero.annotationLoading?.() ?? null;
    if (!peek) this.highlightsCleared = false;
    if (peek) this.peeking = true;
    try {
      await this.runAnnotationSearch(query, seq, peek, loadingAtStart);
    } finally {
      if (peek) {
        this.peeking = false;
        if (this.peekAgain) {
          this.peekAgain = false;
          this.searchAfterProgress();
        }
      }
    }
  }

  private async runAnnotationSearch(
    query: string,
    seq: number,
    peek: boolean,
    loadingAtStart: { loaded: number; total: number | null } | null,
  ): Promise<void> {
    let results: Suggestion[] = [];
    let error: string | null = null;
    let partial = false;
    try {
      const search = (libraries: (string | null)[]) =>
        Promise.allSettled(
          libraries.map((groupId) => this.zotero.searchAnnotations(groupId, query, ANNOTATION_LIMIT, peek)),
        );
      // Search the libraries known so far at once: a first search over the web has to download every
      // highlight, and shouldn't wait for the item index. The item index names each annotation's
      // item, so wait for its refresh too (shared with the one the picker started on opening), and
      // search again if it found more libraries.
      const libraries = this.index.libraryIds();
      let pending = search(libraries);
      if (!peek) {
        await this.index.refresh().catch((e) => {
          if (!this.index.ready) throw e;
        });
        const now = this.index.libraryIds();
        if (now.length !== libraries.length || now.some((id, i) => id !== libraries[i])) pending = search(now);
      }
      // A library Zotero refuses should not hide the others' highlights.
      const settled = await pending;
      const failure = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (failure) error = failure.reason instanceof ZoteroError ? failure.reason.message : String(failure.reason);
      const found = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      partial = found.some((r) => r.partial);
      for (const annotation of found.flatMap((r) => r.annotations)) {
        // Only annotations on a file that belongs to an item can be cited.
        if (!annotation.parentKey) continue;
        const entry = this.index.entry({ groupId: annotation.ref.groupId, key: annotation.parentKey });
        if (entry) results.push({ kind: "annotation", annotation, entry });
      }
      results = results.slice(0, this.limit);
    } catch (e) {
      error = e instanceof ZoteroError ? e.message : String(e);
    }
    if (seq !== this.annotationSeq) return;
    this.annotationPending = null;
    const loading = this.zotero.annotationLoading?.() ?? null;
    // Nothing downloading any more, and this peek read everything that arrived: it is final. If a
    // download stopped short, show its error with what arrived; the next query tries again.
    // (A full search whose download ended meanwhile peeks once more, below.)
    if (peek && partial && !loadingAtStart && !loading) {
      partial = false;
      error ??= this.downloadFailure;
    }
    if (!partial && !loading) this.downloadFailure = null;
    const before = this.annotationResults?.query === query ? this.annotationResults : null;
    this.annotationResults = { query, results, error, partial };
    if (this.mode === "annotations") this.showInstructions(partial ? loading : null);
    // Redraw if something changed, or the list is empty while it waited for these results; not
    // otherwise, so a search again while loading doesn't move the selection for nothing.
    const same = before !== null && before.error === error && sameAnnotations(before.results, results);
    if ((!same || this.shown === 0) && this.mode === "annotations" && this.inputEl.value.trim() === query) {
      this.inputEl.dispatchEvent(new Event("input"));
    }
    // The download ended during this search: search the whole of it.
    if (partial && !loading) this.searchAfterProgress();
  }

  renderSuggestion(suggestion: Suggestion, el: HTMLElement): void {
    const query = this.inputEl.value;
    el.addClass("zite-suggestion");
    const { entry } = suggestion;
    if (suggestion.kind === "item") {
      const titleEl = el.createDiv({ cls: "zite-suggestion-title" });
      renderRichMatches(titleEl, entry.titleSegments, matchRanges(entry.title, query));
      renderMatches(el.createDiv({ cls: "zite-suggestion-meta" }), entry.meta, matchRanges(entry.meta, query));
    } else {
      const a = suggestion.annotation;
      const summary = annotationSummary(a);
      renderMatches(el.createDiv({ cls: "zite-suggestion-title zite-suggestion-quote" }), summary, matchRanges(summary, query));
      if (a.text && a.comment) {
        renderMatches(el.createDiv({ cls: "zite-suggestion-meta" }), a.comment, matchRanges(a.comment, query));
      }
      const where = [a.pageLabel ? `p. ${a.pageLabel}` : "", entry.title].filter(Boolean).join(" · ");
      el.createDiv({ cls: "zite-suggestion-meta", text: where });
    }
    if (entry.libraryName) el.createDiv({ cls: "zite-suggestion-library", text: entry.libraryName });
  }

  onChooseSuggestion(suggestion: Suggestion): void {
    const { entry } = suggestion;
    const annotation = suggestion.kind === "annotation" ? suggestion.annotation.ref.key : undefined;
    const link = `[${escapeLinkText(entry.linkText)}](${itemUri(entry.ref, annotation)})`;
    const cursor = this.editor.getCursor("from");
    const before = this.editor.getLine(cursor.line).slice(0, cursor.ch);
    const prefix = before.length && !/\s$/.test(before) ? " " : "";
    this.editor.replaceSelection(prefix + link);
  }
}

function sameAnnotations(a: Suggestion[], b: Suggestion[]): boolean {
  const key = (s: Suggestion) => (s.kind === "annotation" ? `${s.annotation.ref.groupId ?? ""}/${s.annotation.ref.key}` : "");
  return a.length === b.length && a.every((s, i) => key(s) === key(b[i]));
}
