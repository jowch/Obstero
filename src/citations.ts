export interface ItemRef {
  /** null for the personal library */
  groupId: string | null;
  key: string;
}

export interface CitationLink {
  item: ItemRef;
  text: string;
  from: number;
  to: number;
}

export interface CitationGroup {
  links: CitationLink[];
  from: number;
  to: number;
}

// A `[` after an odd number of backslashes is escaped, so it does not start a link.
const LINK_RE =
  /(?<=(?:^|[^\\])(?:\\\\)*)\[((?:\\[^\n]|[^\[\]\\\n])*)\]\((zotero:\/\/select\/(?:library|groups\/(\d+))\/items\/([A-Z0-9]{8}))\)/g;

export function itemUri(item: ItemRef): string {
  return item.groupId
    ? `zotero://select/groups/${item.groupId}/items/${item.key}`
    : `zotero://select/library/items/${item.key}`;
}

export function itemId(item: ItemRef): string {
  return `${item.groupId ?? "user"}/${item.key}`;
}

export function parseItemUri(uri: string): ItemRef | null {
  const m = /^zotero:\/\/select\/(?:library|groups\/(\d+))\/items\/([A-Z0-9]{8})$/.exec(uri);
  return m ? { groupId: m[1] ?? null, key: m[2] } : null;
}

export function unescapeLinkText(text: string): string {
  return text.replace(/\\([\[\]\\])/g, "$1");
}

export function escapeLinkText(text: string): string {
  return text.replace(/([\[\]\\])/g, "\\$1");
}

export function findCitationLinks(text: string): CitationLink[] {
  const links: CitationLink[] = [];
  for (const m of text.matchAll(LINK_RE)) {
    const linkText = unescapeLinkText(m[1]);
    links.push({
      item: { groupId: m[3] ?? null, key: m[4] },
      text: linkText,
      from: m.index!,
      to: m.index! + m[0].length,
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

/**
 * Ranges that never hold citations: frontmatter, fenced and inline code, and Obsidian (%% %%) and
 * HTML comments. Export strips the same frontmatter, so numbering matches the views.
 */
export function excludedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  const inside = (pos: number) => ranges.some(([a, b]) => pos >= a && pos < b);
  const front = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?=\r?\n|$)/.exec(text);
  if (front) ranges.push([0, front[0].length]);
  // CommonMark lets the closing fence be indented 0–3 spaces, whatever the opening indent was.
  // An unclosed fence runs to the end of the note; `$` would end it at the next line under the m flag.
  const fence = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\1[`~]*[ \t]*(?=\n|$)|(?![\s\S]))/gm;
  for (const m of text.matchAll(fence)) if (!inside(m.index!)) ranges.push([m.index!, m.index! + m[0].length]);
  const other = /(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?[^`]\1(?!`)|%%[\s\S]*?(?:%%|$)|<!--[\s\S]*?(?:-->|$)/g;
  // Inline code cannot cross a blank line, so a lone backtick stays literal.
  for (const m of text.matchAll(other)) {
    if (!inside(m.index!)) ranges.push([m.index!, m.index! + m[0].length]);
  }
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

/** Offset of the start of each line in text. */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

/** Groups that start within lines lineStart..lineEnd (inclusive, 0-based) of the indexed text. */
export function groupsInLines(
  groups: CitationGroup[],
  starts: number[],
  lineStart: number,
  lineEnd: number,
): CitationGroup[] {
  const from = starts[lineStart] ?? Infinity;
  const to = starts[lineEnd + 1] ?? Infinity;
  return groups.filter((g) => g.from >= from && g.from < to);
}

/**
 * Groups inside footnotes: definitions (`[^label]: …` and the indented lines that continue it)
 * and inline footnotes (`^[…]`), also inside blockquotes. A definition ends at the next definition, or at a line that is
 * not indented after a blank line.
 */
export function footnoteGroups(groups: CitationGroup[], text: string): CitationGroup[] {
  const ranges: [number, number][] = [];
  let open: number | null = null;
  let blank = false;
  let pos = 0;
  for (const raw of text.split("\n")) {
    // A definition may sit in a blockquote or callout.
    const line = raw.replace(/^(?: {0,3}>[ \t]?)+/, "");
    const isDef = /^ {0,3}\[\^[^\]\s]+\]:/.test(line);
    const ends = isDef || (blank && line.trim() !== "" && !/^[ \t]/.test(line));
    if (open !== null && ends) {
      ranges.push([open, pos]);
      open = null;
    }
    if (isDef) open = pos;
    blank = line.trim() === "";
    pos += raw.length + 1;
  }
  if (open !== null) ranges.push([open, pos]);
  for (const m of text.matchAll(/\^\[/g)) {
    let depth = 0;
    for (let i = m.index! + 1; i < text.length; i++) {
      const c = text[i];
      if (c === "\\") i++;
      else if (c === "[") depth++;
      else if (c === "]" && --depth === 0) {
        ranges.push([m.index!, i + 1]);
        break;
      } else if (c === "\n" && text[i + 1] === "\n") break;
    }
  }
  return groups.filter((g) => ranges.some(([a, b]) => g.from >= a && g.from < b));
}

export interface RenderedLink {
  item: ItemRef;
  text: string;
  /** Only spaces or tabs separate this link from the previous rendered citation link. */
  joined: boolean;
}

/**
 * Matches the rendered citation links of a section (in document order) to the section's parsed
 * groups, in order. A group matches a run of joined rendered links with the same items. The
 * match covers as many parsed links as it can, so rendered links the parser does not read (such
 * as reference-style links) and parsed links that did not render as links are both skipped; among
 * equal matches it prefers links whose text matches, then fewer, longer groups. Returns each matched group with the
 * positions of its rendered links; the caller leaves the rest as links.
 */
export function matchRenderedLinks(
  groups: CitationGroup[],
  rendered: RenderedLink[],
): { group: CitationGroup; positions: number[] }[] {
  const n = groups.length;
  const m = rendered.length;
  // Score of matching group i at rendered position j, or -1 if its items differ there.
  const score = (i: number, j: number): number => {
    const links = groups[i].links;
    if (j + links.length > m) return -1;
    // Matched links count most, then matching text; each group costs a little, so that one group
    // wins over two with the same links.
    let s = -1;
    for (let k = 0; k < links.length; k++) {
      const r = rendered[j + k];
      if (itemId(r.item) !== itemId(links[k].item) || (k > 0 && !r.joined)) return -1;
      s += r.text === links[k].text ? 10_010 : 10_000;
    }
    return s;
  };
  // best[i][j]: best total score for groups i.. against rendered links j..
  const best = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      let b = Math.max(best[i + 1][j], j < m ? best[i][j + 1] : 0);
      const s = j < m ? score(i, j) : -1;
      if (s >= 0) b = Math.max(b, s + best[i + 1][j + groups[i].links.length]);
      best[i][j] = b;
    }
  }
  const result: { group: CitationGroup; positions: number[] }[] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    const len = groups[i].links.length;
    const s = score(i, j);
    if (s >= 0 && best[i][j] === s + best[i + 1][j + len]) {
      result.push({ group: groups[i], positions: Array.from({ length: len }, (_, k) => j + k) });
      i++;
      j += len;
    } else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return result;
}
