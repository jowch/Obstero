import { Prec, RangeSetBuilder, StateEffect, StateField, EditorState, Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { editorLivePreviewField, sanitizeHTMLToDom, setTooltip } from "obsidian";
import {
  type CitationGroup,
  type CitationIndex,
  type ItemRef,
  formatNumbers,
  indexCitations,
  itemId,
  itemUri,
  matchRenderedLinks,
  parseItemUri,
  type RenderedLink,
} from "./citations.ts";
import { ItemCache, type ItemState } from "./cache.ts";
import { plainText } from "./zotero.ts";

/** Text of the first link that cites each item, shown when Zotero cannot supply an entry. */
function fallbackTexts(index: CitationIndex): Map<string, string> {
  const texts = new Map<string, string>();
  for (const g of index.groups) for (const l of g.links) {
    const id = itemId(l.item);
    if (!texts.has(id)) texts.set(id, l.text);
  }
  return texts;
}

function openExternal(url: string): void {
  window.open(url);
}

const STATUS: Record<ItemState, string> = {
  loaded: "",
  loading: " (loading…)",
  missing: " (not found in Zotero)",
  failed: " (Zotero unavailable)",
};

function tooltipText(ref: ItemRef, n: number, cache: ItemCache, fallback: string): string {
  const item = cache.get(ref);
  if (item?.bibHtml) return `[${n}] ${plainText(item.bibHtml)}`;
  return `[${n}] ${fallback}${STATUS[cache.state(ref)]}`;
}

export function renderCitation(
  group: { refs: ItemRef[]; texts: string[] },
  index: CitationIndex,
  cache: ItemCache,
): HTMLElement {
  const nums = group.refs.map((r) => index.numbers.get(itemId(r)) ?? 0);
  const el = createSpan({ cls: "zotsidian-cite", text: `[${formatNumbers(nums)}]` });
  const order = group.refs.map((_, i) => i).sort((a, b) => nums[a] - nums[b]);
  const unique = [...new Set(order.map((i) => tooltipText(group.refs[i], nums[i], cache, group.texts[i])))];
  setTooltip(el, unique.join("\n\n"), { placement: "top" });
  el.setAttr("aria-label", unique.join("\n\n"));
  el.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openExternal(itemUri(group.refs[0]));
  });
  return el;
}

export function renderBibliography(index: CitationIndex, cache: ItemCache, heading: string): HTMLElement {
  const root = createDiv({ cls: "zotsidian-bibliography" });
  root.createDiv({ cls: "zotsidian-bibliography-heading", text: heading });
  if (cache.lastError) root.createDiv({ cls: "zotsidian-bibliography-error", text: cache.lastError });
  const fallback = fallbackTexts(index);
  const list = root.createEl("ol", { cls: "zotsidian-bibliography-list" });
  index.items.forEach((ref, i) => {
    const li = list.createEl("li", { cls: "zotsidian-bibliography-entry" });
    li.createSpan({ cls: "zotsidian-bibliography-number", text: `[${i + 1}]` });
    const body = li.createSpan({ cls: "zotsidian-bibliography-text" });
    const item = cache.get(ref);
    if (item?.bibHtml) {
      body.appendChild(sanitizeHTMLToDom(item.bibHtml));
    } else {
      body.setText(fallback.get(itemId(ref)) ?? ref.key);
      body.createSpan({ cls: "zotsidian-bibliography-status", text: STATUS[cache.state(ref)] });
    }
    const links = li.createSpan({ cls: "zotsidian-bibliography-links" });
    const doi = item?.csl.DOI;
    if (doi) {
      const url = `https://doi.org/${encodeURI(doi)}`;
      links.createEl("a", { text: `doi:${doi}`, href: url, cls: "external-link" });
    }
    links.createEl("a", { text: "Zotero", href: itemUri(ref), cls: "external-link zotsidian-zotero-link" });
  });
  root.querySelectorAll("a").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openExternal(a.getAttr("href") ?? "");
    }),
  );
  return root;
}

// ---------- Reading view ----------

function blankText(node: Node | null): boolean {
  return node?.nodeType === Node.TEXT_NODE && /^[ \t]*$/.test(node.textContent ?? "");
}

/** The blank text nodes between two sibling links, or null if anything else lies between them. */
function gapBetween(a: Node, b: Node): Node[] | null {
  const gap: Node[] = [];
  for (let n = a.nextSibling; n !== b; n = n.nextSibling) {
    if (!n || !blankText(n)) return null;
    gap.push(n);
  }
  return gap;
}

/**
 * Replaces zotero:// links in a rendered section with numbers, using the numbering of the whole
 * note. groups are the note's parsed groups for this section; which links form one citation is
 * decided there, and the rendered links are only matched to them in order.
 */
export function processReadingSection(
  el: HTMLElement,
  groups: CitationGroup[],
  index: CitationIndex,
  cache: ItemCache,
): void {
  const anchors: HTMLAnchorElement[] = [];
  const rendered: RenderedLink[] = [];
  for (const a of Array.from(el.querySelectorAll("a"))) {
    const item = parseItemUri(a.getAttr("href") ?? "");
    if (!item) continue;
    anchors.push(a);
    rendered.push({ item, text: a.textContent ?? "" });
  }
  for (const { group, positions } of matchRenderedLinks(groups, rendered)) {
    const members = positions.map((p) => anchors[p]);
    // A group's links render side by side; if these do not, the match is wrong, so leave them.
    const gaps = members.slice(1).map((m, i) => gapBetween(members[i], m));
    if (gaps.some((g) => g === null)) continue;
    cache.request(group.links.map((l) => l.item));
    members[0].replaceWith(
      renderCitation({ refs: group.links.map((l) => l.item), texts: group.links.map((l) => l.text) }, index, cache),
    );
    for (const a of members.slice(1)) a.remove();
    for (const n of gaps.flat()) n?.parentNode?.removeChild(n);
  }
}

// ---------- Live preview ----------

export const refreshCitations = StateEffect.define<null>();

class CitationWidget extends WidgetType {
  constructor(
    private group: CitationGroup,
    private index: CitationIndex,
    private cache: ItemCache,
    private key: string,
  ) {
    super();
  }
  eq(other: CitationWidget): boolean {
    return other.key === this.key;
  }
  toDOM(): HTMLElement {
    return renderCitation(
      { refs: this.group.links.map((l) => l.item), texts: this.group.links.map((l) => l.text) },
      this.index,
      this.cache,
    );
  }
}

class BibliographyWidget extends WidgetType {
  constructor(
    private index: CitationIndex,
    private cache: ItemCache,
    private heading: string,
    private key: string,
  ) {
    super();
  }
  eq(other: BibliographyWidget): boolean {
    return other.key === this.key;
  }
  toDOM(): HTMLElement {
    return renderBibliography(this.index, this.cache, this.heading);
  }
}

interface LiveState {
  index: CitationIndex | null;
  decorations: DecorationSet;
}

export function livePreviewExtension(cache: ItemCache, heading: () => string) {
  const decorate = (state: EditorState, index: CitationIndex | null): DecorationSet => {
    if (!index || !index.items.length) return Decoration.none;
    cache.request(index.items);
    const order = index.items.map(itemId).join(",");
    const builder = new RangeSetBuilder<Decoration>();
    const sel = state.selection.ranges;
    for (const group of index.groups) {
      const touched = sel.some((r) => r.from <= group.to && r.to >= group.from);
      if (touched) continue;
      const key = `${group.links.map((l) => `${itemId(l.item)}|${l.text}`).join(";")}#${order}#${cache.version}`;
      builder.add(
        group.from,
        group.to,
        Decoration.replace({ widget: new CitationWidget(group, index, cache, key) }),
      );
    }
    const end = state.doc.length;
    builder.add(
      end,
      end,
      Decoration.widget({
        widget: new BibliographyWidget(index, cache, heading(), `${order}#${cache.version}#${heading()}`),
        block: true,
        side: 1,
      }),
    );
    return builder.finish();
  };

  const indexFor = (state: EditorState): CitationIndex | null =>
    state.field(editorLivePreviewField, false) ? indexCitations(state.doc.toString()) : null;

  // Highest precedence so these widgets win over Obsidian's own link decorations on the same range.
  const field = StateField.define<LiveState>({
    create(state) {
      const index = indexFor(state);
      return { index, decorations: decorate(state, index) };
    },
    update(value: LiveState, tr: Transaction) {
      const modeChanged =
        tr.startState.field(editorLivePreviewField, false) !== tr.state.field(editorLivePreviewField, false);
      if (tr.docChanged || modeChanged) {
        const index = indexFor(tr.state);
        return { index, decorations: decorate(tr.state, index) };
      }
      if (tr.selection || tr.effects.some((e) => e.is(refreshCitations))) {
        return { index: value.index, decorations: decorate(tr.state, value.index) };
      }
      return value;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
  });
  return Prec.highest(field);
}
