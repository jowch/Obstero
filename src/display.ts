/** How in-text citations and bibliography numbers look. Pure helpers with no Obsidian or DOM APIs. */
import { pagesText } from "./annotations.ts";
import { formatNumbers } from "./citations.ts";

/**
 * brackets [1], parentheses (1), superscript ¹, or "style": the citation style's own in-text
 * citation as Zotero formats it, such as (Lee et al., 2019).
 */
export type CitationFormat = "brackets" | "parentheses" | "superscript" | "style";

export const CITATION_FORMATS: Record<CitationFormat, string> = {
  brackets: "Brackets [1]",
  parentheses: "Parentheses (1)",
  superscript: "Superscript ¹",
  style: "Match citation style",
};

export function isCitationFormat(value: unknown): value is CitationFormat {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CITATION_FORMATS, value);
}

/** Zotero's in-text citation for one item on its own, as plain text. */
export interface StyleCitation {
  text: string;
  /** The style sets it in superscript, as Nature does with its numbers */
  superscript: boolean;
  /** A note style, such as Chicago notes: the text is a whole footnote */
  note?: boolean;
  /** The number the style's reference list gives the item, such as "1." or "[1]", if it has one */
  listNumber?: string;
}

/** What a citation shows: its text, and whether to set it in superscript. */
export interface CitationDisplay {
  text: string;
  superscript: boolean;
}

interface NumericWrapper {
  prefix: string;
  suffix: string;
  superscript: boolean;
}

/**
 * What surrounds the number in "[1]", "(1)" or "1.", or null for text that isn't just a number.
 * Any number, though Zotero formats each item alone and so returns 1 (server_localAPI.js, toResponseJSON).
 */
function aroundNumber(text: string): { prefix: string; suffix: string } | null {
  const m = /^([^\p{L}\p{N}]*)\p{N}+([^\p{L}\p{N}]*)$/u.exec(text.trim());
  return m && { prefix: m[1], suffix: m[2] };
}

/**
 * Zotero formats each item's citation on its own, so a numeric style numbers every item 1, as in
 * "[1]", "(1)" or a superscript 1. Returns what surrounds that 1, or null for any other style.
 * Note styles count as numeric: inline, a footnote reads as a superscript number.
 */
export function numericWrapper(c: StyleCitation): NumericWrapper | null {
  if (c.note) return { prefix: "", suffix: "", superscript: true };
  const around = aroundNumber(c.text);
  return around && { ...around, superscript: c.superscript };
}

/**
 * A numeric style that also names the author, such as "Lee [1]": the number is the only digit and
 * stands apart from the words. Returns the text before and after it, or null.
 */
function namedNumber(c: StyleCitation): { before: string; after: string } | null {
  const m = /^(.*[^\p{L}\p{N}])1([^\p{L}\p{N}]*)$/u.exec(c.text.trim());
  if (!m || c.note || /\p{N}/u.test(m[1]) || !/\p{L}/u.test(m[1])) return null;
  return { before: m[1], after: m[2] };
}

/**
 * One numeric style in eight, such as AIP and Nucleic Acids Research, starts the entry's text with
 * its number ("1. Kim T") instead of setting it in a margin. Returns that number and the length of
 * text it takes up, or null. Only for a style that cites by number: elsewhere a leading 1 belongs to
 * the entry, as in "1 Corinthians". A space or bracket must end it, so "1,000 Genomes" stays whole.
 * own holds the names and title the entry may start with. A few numeric styles write no number at
 * all, so an entry that opens with one of these ("1 Million Women Study") keeps its 1.
 */
export function leadingNumber(
  entry: string,
  citation: StyleCitation,
  own: string[],
): { number: string; length: number } | null {
  if (citation.note || !(numericWrapper(citation) || namedNumber(citation))) return null;
  const m = /^\s*([[(]?1(?:[.)\]]*(?=\s)|[)\]]))\s*(?:[-–]\s+)?/.exec(entry);
  // The style may change case and punctuation or shorten a title, so compare a few letters and digits.
  const opening = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").slice(0, 5);
  const opensWith = (text: string) => opening(text).length > 1 && opening(entry).startsWith(opening(text));
  if (!m || own.some(opensWith)) return null;
  return { number: m[1], length: m[0].length };
}

/** "(Lee et al., 2019)" with "p. 12" becomes "(Lee et al., 2019, p. 12)". */
function addPages(text: string, pages: string): string {
  if (!pages) return text;
  const close = WRAPPERS.find(([, c]) => text.endsWith(c))?.[1];
  return close ? `${text.slice(0, -close.length)}, ${pages}${close}` : `${text}, ${pages}`;
}

const WRAPPERS = [
  ["(", ")"],
  ["[", "]"],
];

/**
 * Joins single-item citations into one: (Lee, 2019) and (Kim, 2020) become (Lee, 2019; Kim, 2020).
 * Identical texts are kept: Zotero formats each item alone, so two works by Lee from 2019 both read
 * (Lee, 2019), without the 2019a and 2019b a whole-document citation would give them.
 */
export function joinStyleCitations(texts: string[]): string {
  const unique = texts.map((t) => t.trim());
  if (unique.length === 1) return unique[0];
  for (const [open, close] of WRAPPERS) {
    if (unique.every((t) => t.startsWith(open) && t.endsWith(close))) {
      return open + unique.map((t) => t.slice(open.length, -close.length).trim()).join("; ") + close;
    }
  }
  return unique.join("; ");
}

/**
 * The in-text citation for a group of items. nums are the items' numbers in the note, styled their
 * citations from Zotero (undefined until loaded, or if the item failed to load) and texts their link
 * texts. noteStyle is any citation Zotero has returned for the note, which tells the style's kind
 * before this group's items arrive; it must be the same sample bibliographyMarker sees, so the
 * citations and the bibliography agree on whether entries are numbered. pages holds each link's
 * page label, from an annotation, when page numbers are shown.
 */
export function displayCitation(
  format: CitationFormat,
  nums: number[],
  styled: (StyleCitation | undefined)[],
  texts: string[] = [],
  noteStyle?: StyleCitation,
  pages: (string | undefined)[] = [],
): CitationDisplay {
  const pagesFor = (n: number) => pagesText(nums.map((m, i) => (m === n ? pages[i] : undefined)));
  const withPages = (text: string, n: number) => {
    const pg = pagesFor(n);
    return pg ? `${text}, ${pg}` : text;
  };
  // With pages, each number keeps its own: "1, p. 3; 2". Without, runs collapse: "1–3".
  const numbers = pages.some(Boolean)
    ? [...new Set(nums)].sort((a, b) => a - b).map((n) => withPages(String(n), n)).join("; ")
    : formatNumbers(nums);
  if (format === "style") {
    const sample = noteStyle ?? styled.find((c) => c !== undefined);
    if (sample) {
      const numeric = numericWrapper(sample);
      if (numeric) {
        const nums = numeric.superscript && !pages.some(Boolean) ? numbers.replace(/, /g, ",") : numbers;
        return { text: numeric.prefix + nums + numeric.suffix, superscript: numeric.superscript };
      }
      if (namedNumber(sample)) {
        // Each item keeps its own words with its own number: "Lee [1]; Kim [2]".
        return {
          text: nums
            .map((n, i) => {
              const own = styled[i] && namedNumber(styled[i]);
              return own ? `${own.before}${withPages(String(n), n)}${own.after}` : `${texts[i] ?? ""} [${withPages(String(n), n)}]`.trim();
            })
            .filter((t, i, all) => all.indexOf(t) === i)
            .join("; "),
          superscript: false,
        };
      }
      // An item Zotero has not formatted shows its link text, in the style's parentheses or brackets.
      const wrap = WRAPPERS.find(([open, close]) => sample.text.startsWith(open) && sample.text.endsWith(close));
      const seen = new Set<number>();
      const parts: string[] = [];
      nums.forEach((n, i) => {
        if (seen.has(n)) return;
        seen.add(n);
        const text = styled[i]?.text ?? texts[i] ?? String(n);
        parts.push(addPages(styled[i] || !wrap ? text : `${wrap[0]}${text}${wrap[1]}`, pagesFor(n)));
      });
      // Author-date styles (APA, Chicago, Harvard) order a citation's works alphabetically.
      parts.sort((a, b) => a.localeCompare(b));
      return { text: joinStyleCitations(parts), superscript: false };
    }
    format = "brackets";
  }
  switch (format) {
    case "parentheses":
      return { text: `(${numbers})`, superscript: false };
    case "superscript":
      return { text: pages.some(Boolean) ? numbers : numbers.replace(/, /g, ","), superscript: true };
    default:
      return { text: `[${numbers}]`, superscript: false };
  }
}

/**
 * How the bibliography marks entry n, or null when it should not number entries: with the
 * citation-style format and a style that cites by author. Entries read "1." whatever the citations
 * look like, except that the citation-style format uses the number the style's own list has, which
 * can differ from its citations: ACS cites with a superscript 1 and lists "(1)".
 * styled holds the citations Zotero has returned so far for the note's items.
 */
export function bibliographyMarker(
  format: CitationFormat,
  styled: StyleCitation[],
): ((n: number) => string) | null {
  const sample = format === "style" ? styled[0] : undefined;
  if (sample && !numericWrapper(sample) && !namedNumber(sample)) return null;
  const { prefix, suffix } = aroundNumber(sample?.listNumber ?? "") ?? { prefix: "", suffix: "." };
  return (n) => `${prefix}${n}${suffix}`;
}
