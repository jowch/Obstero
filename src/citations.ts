export interface ItemRef {
  /** null for the personal library */
  groupId: string | null;
  key: string;
}

export interface CitationLink {
  item: ItemRef;
  /** Key of the Zotero annotation (a PDF highlight or image) the link points into, if any */
  annotation?: string;
  text: string;
  from: number;
  to: number;
}

export interface CitationGroup {
  links: CitationLink[];
  from: number;
  to: number;
}

/**
 * A citation link. The path names the cited item (the paper), so numbering, the bibliography and
 * exports never need the annotation. An annotation citation adds ?annotation=KEY, which Zotero's
 * zotero://select handler ignores, so the link still opens the paper without Zite.
 */
const LINK_RE =
  /\[((?:\\[^\n]|[^[\]\\\n])*)\]\((zotero:\/\/select\/(?:library|groups\/(\d+))\/items\/([A-Z0-9]{8})(?:\?annotation=([A-Z0-9]{8}))?)\)/g;

export function itemUri(item: ItemRef, annotation?: string): string {
  const base = item.groupId
    ? `zotero://select/groups/${item.groupId}/items/${item.key}`
    : `zotero://select/library/items/${item.key}`;
  return annotation ? `${base}?annotation=${annotation}` : base;
}

/** Opens the annotation's file in Zotero's reader, scrolled to the annotation. */
export function annotationOpenUri(groupId: string | null, attachmentKey: string, annotation: string): string {
  const library = groupId ? `groups/${groupId}` : "library";
  return `zotero://open-pdf/${library}/items/${attachmentKey}?annotation=${annotation}`;
}

export function itemId(item: ItemRef): string {
  return `${item.groupId ?? "user"}/${item.key}`;
}

export function parseItemUri(uri: string): ItemRef | null {
  return parseCitationUri(uri)?.item ?? null;
}

/** The cited item and, for an annotation citation, the annotation key. */
export function parseCitationUri(uri: string): { item: ItemRef; annotation?: string } | null {
  const m = /^zotero:\/\/select\/(?:library|groups\/(\d+))\/items\/([A-Z0-9]{8})(?:\?annotation=([A-Z0-9]{8}))?$/.exec(uri);
  if (!m) return null;
  const item = { groupId: m[1] ?? null, key: m[2] };
  return m[3] ? { item, annotation: m[3] } : { item };
}

export function unescapeLinkText(text: string): string {
  return text.replace(/\\([[\]\\])/g, "$1");
}

export function escapeLinkText(text: string): string {
  return text.replace(/([[\]\\])/g, "\\$1");
}

export function findCitationLinks(text: string): CitationLink[] {
  const links: CitationLink[] = [];
  for (const m of text.matchAll(LINK_RE)) {
    const linkText = unescapeLinkText(m[1]);
    links.push({
      item: { groupId: m[3] ?? null, key: m[4] },
      ...(m[5] ? { annotation: m[5] } : {}),
      text: linkText,
      from: m.index,
      to: m.index + m[0].length,
    });
  }
  return links;
}

/** Links separated only by spaces or tabs belong to one citation. */
export function groupCitationLinks(links: CitationLink[], text: string): CitationGroup[] {
  const groups: CitationGroup[] = [];
  let current: CitationGroup | null = null;
  for (const link of links) {
    if (current && /^[ \t]*$/.test(text.slice(current.to, link.from))) {
      current.links.push(link);
      current.to = link.to;
    } else {
      current = { links: [link], from: link.from, to: link.to };
      groups.push(current);
    }
  }
  return groups;
}

/** Starts of blocks. Obsidian takes any other line as more of the quote or list item above it, even without its `>` or indent. */
const BLOCK_START = /^ {0,3}(?:>|(?:#{1,6}|[-+*]|\d{1,9}[.)])(?:[ \t]|$)|`{3}|~{3}|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/;
/** Headings (and the line under one), rules, table rows and callout titles: text, but no paragraph for the next line to continue */
const NOT_PARAGRAPH = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|\||\[![^\]]+\]|[-=*_ \t]+$)/;
/** The start of a quote or list item, with the number of a numbered one; a rule ("* * *") isn't one */
const CONTAINER_START = /^ {0,3}(?!([-*])(?:[ \t]*\1){2,}[ \t]*$)(?:>[ \t]?|(?:[-+*]|(\d{1,9})[.)])(?: {1,4}(?! )|[ \t]|$))/;

/**
 * Ranges of fenced code from `start` on, in whole lines, as Obsidian draws it. A fence can open
 * inside quotes and list items, on the line that starts them too ("1. ```"), and ends with them
 * if it isn't closed.
 */
function fencedCode(text: string, start: number): [number, number][] {
  const ranges: [number, number][] = [];
  if (!/`{3}|~{3}/.test(text)) return ranges;
  // The quotes (0) and list items (how far their text is indented) the line is in, outermost first
  let open: number[] = [];
  let fence: { from: number; marker: string } | null = null;
  /** The mark that ends the comment the line is in; a comment that starts a line can hold unclosed fences */
  let comment: string | null = null;
  let afterText = false;
  let afterParagraph = false;
  let from = start;
  for (const raw of text.slice(start).split("\n")) {
    const end = from + raw.length;
    if (comment) {
      if (raw.includes(comment)) comment = null;
      afterText = afterParagraph = false;
      from = end + 1;
      continue;
    }
    let line = raw.replace(/\r$/, "");
    let depth = 0;
    for (; depth < open.length; depth++) {
      const inner = open[depth] ? dedent(line, open[depth]) : /^ {0,3}>[ \t]?(.*)/.exec(line)?.[1];
      if (inner == null) break;
      line = inner;
    }
    const blank = !line.trim();
    const continues = depth === open.length || (afterText && !blank && !BLOCK_START.test(line));
    if (fence && !continues) {
      ranges.push([fence.from, from]);
      fence = null;
    }
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close?.[1].startsWith(fence.marker)) {
        ranges.push([fence.from, end]);
        fence = null;
      }
      afterParagraph = false;
    } else {
      // In the middle of a paragraph only 1 starts a numbered list, unless it's the list's next item.
      let anyNumber = !afterParagraph || !!open[depth];
      if (!continues) open = open.slice(0, depth);
      for (let m; (m = CONTAINER_START.exec(line)) && (anyNumber || !m[2] || Number(m[2]) === 1); anyNumber = true) {
        const quote = m[0].includes(">");
        open.push(quote ? 0 : m[0].length);
        line = line.slice(m[0].length);
        if (!quote) line = line.replace(/^\[.\] +/, ""); // a task's checkbox
      }
      // Backticks after a ``` fence make it inline code.
      const opening = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line);
      if (opening) fence = { from, marker: opening[1] };
      const [, mark, rest] = /^ {0,3}(%%|<!--)(.*)/.exec(line) ?? [];
      const closes = mark === "%%" ? mark : "-->";
      if (mark && !rest.includes(closes)) comment = closes;
      afterParagraph = !opening && !!line.trim() && !NOT_PARAGRAPH.test(line);
    }
    afterText = !blank;
    from = end + 1;
  }
  if (fence) ranges.push([fence.from, text.length]);
  return ranges;
}

/** The line without a list item's indent, or null if it isn't indented that far. A tab goes whole, as in Obsidian. */
function dedent(line: string, indent: number): string | null {
  let at = 0;
  for (let width = 0; width < indent && at < line.length; at++) {
    if (line[at] === "\t") width += 4;
    else if (line[at] === " ") width++;
    else return null;
  }
  return line.slice(at);
}

/**
 * Ranges that never hold citations: frontmatter, fenced and inline code, and Obsidian (%% %%) and
 * HTML comments. Frontmatter with nothing in it still ends at its own "---", not at a later rule.
 */
export function excludedRanges(text: string): [number, number][] {
  const front = /^---\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?=\r?\n|$)/.exec(text);
  const body = front ? front[0].length : 0;
  const ranges: [number, number][] = [[0, body], ...fencedCode(text, body)];
  // Blank lines stand in for these, so that nothing in them pairs up with marks outside.
  let rest = "";
  for (const [from, to] of ranges) rest += text.slice(rest.length, from) + "\n".repeat(to - from);
  rest += text.slice(rest.length);
  // Inline code cannot cross a blank line or what always ends a paragraph (a bullet, "1." or a
  // heading), so a lone backtick ("5` end") stays literal, as does an escaped one.
  const other =
    /\\[\\`]|(`+)(?!`)(?:(?!\n[ \t>]*(?:\n|(?:#{1,6}|[-+*]|1[.)])[ \t]+\S))[\s\S])*?[^`]\1(?!`)|%%[\s\S]*?(?:%%|$)|<!--[\s\S]*?(?:-->|$)/g;
  for (const m of rest.matchAll(other)) if (!m[0].startsWith("\\")) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

export interface CitationIndex {
  groups: CitationGroup[];
  /** Item id (see itemId) to citation number, in order of first appearance */
  numbers: Map<string, number>;
  /** Items in citation-number order */
  items: ItemRef[];
}

export function indexCitations(text: string): CitationIndex {
  const excluded = excludedRanges(text);
  const links = findCitationLinks(text).filter(
    (l) => !excluded.some(([a, b]) => l.from >= a && l.from < b),
  );
  const groups = groupCitationLinks(links, text);
  const numbers = new Map<string, number>();
  const items: ItemRef[] = [];
  for (const link of links) {
    const id = itemId(link.item);
    if (!numbers.has(id)) {
      numbers.set(id, items.length + 1);
      items.push(link.item);
    }
  }
  return { groups, numbers, items };
}

/**
 * The citation link at a text offset, ends included so a cursor just after a citation counts. Where
 * two links touch, the one starting at the offset wins.
 */
export function citationLinkAt(index: CitationIndex, offset: number): CitationLink | null {
  let touching: CitationLink | null = null;
  for (const group of index.groups) {
    if (offset < group.from || offset > group.to) continue;
    for (const link of group.links) {
      if (offset >= link.from && offset < link.to) return link;
      if (offset === link.to) touching = link;
    }
  }
  return touching;
}

/** Formats numbers as "1", "1, 3" or "1–3" (runs of three or more collapse). */
export function formatNumbers(nums: number[]): string {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const out: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    if (j - i >= 2) out.push(`${sorted[i]}–${sorted[j]}`);
    else for (let k = i; k <= j; k++) out.push(String(sorted[k]));
    i = j + 1;
  }
  return out.join(", ");
}

/**
 * The 0-based number of the last line with any text, or -1 for a blank note. Reading view puts
 * the bibliography in the section that ends there, so when this changes another section holds it.
 */
export function lastContentLine(text: string): number {
  const trimmed = text.trimEnd();
  return trimmed ? trimmed.split("\n").length - 1 : -1;
}
