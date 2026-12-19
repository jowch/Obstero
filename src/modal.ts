import { App, Editor, Notice, SuggestModal, renderMatches } from "obsidian";
import { type AnnotationInfo, annotationSummary } from "./annotations.ts";
import { escapeLinkText, itemUri } from "./citations.ts";
import { ZoteroError } from "./csl.ts";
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
  searchAnnotations(groupId: string | null, query: string, limit: number, peek?: boolean): Promise<AnnotationInfo[]>;
  /** A download of every annotation under way (reading from the web), so results so far are partial */
  annotationLoading?(): { loaded: number; total: number | null } | null;
}

/** While highlights are still downloading, search again this often to show more results. */
const LOADING_RESEARCH_MS = 750;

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
  private annotationResults: { query: string; results: Suggestion[]; error: string | null } | null = null;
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
      // Highlights still downloading: the results kept from before are partial, and their re-search
      // stopped while in item mode, so search again.
      if (this.mode === "annotations" && this.zotero.annotationLoading?.()) this.annotationResults = null;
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
  }

  onClose(): void {
    super.onClose();
    this.unsubscribe?.();
    if (this.annotationTimer !== null) window.clearTimeout(this.annotationTimer);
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
    if (this.annotationResults?.query === q) {
      const { results, error } = this.annotationResults;
      this.emptyStateText = error ?? "No matching highlights in Zotero";
      return results;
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
    // Read before searching: a download that ends during the search still needs one more search.
    let loadingSeen = !!this.zotero.annotationLoading?.();
    let results: Suggestion[] = [];
    let error: string | null = null;
    try {
      // The item index names each annotation's item, so wait for its refresh (shared with the one
      // the picker started on opening), which picks up items added since.
      // Once the index knows the libraries, search them while it refreshes: a first search over the
      // web has to download every highlight, and shouldn't wait for the item index first.
      const search = () => {
        const all = Promise.allSettled(
          this.index.libraryIds().map((groupId) => this.zotero.searchAnnotations(groupId, query, ANNOTATION_LIMIT, peek)),
        );
        // A first download starts with the search: if it ends during the search, the results may
        // still be from part of it, so one more search is needed then.
        loadingSeen ||= !!this.zotero.annotationLoading?.();
        return all;
      };
      const early = this.index.ready ? search() : null;
      if (!peek) {
        await this.index.refresh().catch((e) => {
          if (!this.index.ready) throw e;
        });
      }
      // A library Zotero refuses should not hide the others' highlights.
      const settled = await (early ?? search());
      const failure = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (failure) error = failure.reason instanceof ZoteroError ? failure.reason.message : String(failure.reason);
      const found = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      for (const annotation of found.flat()) {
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
    const before = this.annotationResults?.query === query ? this.annotationResults : null;
    this.annotationResults = { query, results, error };
    const loading = this.zotero.annotationLoading?.() ?? null;
    if (this.mode === "annotations") this.showInstructions(loading);
    // Redraw only if something changed, so a search again while loading doesn't move the selection
    // for nothing.
    const same = before !== null && before.error === error && sameAnnotations(before.results, results);
    if (!same && this.mode === "annotations" && this.inputEl.value.trim() === query) {
      this.inputEl.dispatchEvent(new Event("input"));
    }
    if (loading || loadingSeen) {
      this.annotationTimer = window.setTimeout(() => {
        this.annotationTimer = null;
        if (this.mode !== "annotations" || this.inputEl.value.trim() !== query) return;
        // Still loading: peek at what has arrived. Done: one last full search.
        void this.searchAnnotations(query, ++this.annotationSeq, !!this.zotero.annotationLoading?.());
      }, LOADING_RESEARCH_MS);
    }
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
