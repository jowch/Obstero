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

const LINK_RE =
  /\[((?:\\.|[^\]\\])*)\]\((zotero:\/\/select\/(?:library|groups\/(\d+))\/items\/([A-Z0-9]{8}))\)/g;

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

/** Ranges of fenced code blocks and inline code, which never hold citations. */
export function codeRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  const fence = /^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\1\2[`~]*[ \t]*(?=\n|$)|$)/gm;
  for (const m of text.matchAll(fence)) ranges.push([m.index!, m.index! + m[0].length]);
  const inline = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;
  for (const m of text.matchAll(inline)) {
    const start = m.index!;
    if (!ranges.some(([a, b]) => start >= a && start < b)) ranges.push([start, start + m[0].length]);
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
  const code = codeRanges(text);
  const links = findCitationLinks(text).filter(
    (l) => !code.some(([a, b]) => l.from >= a && l.from < b),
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
