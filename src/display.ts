/** How in-text citations and bibliography numbers look. Pure helpers with no Obsidian or DOM APIs. */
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
  style: "Citation style, e.g. (Lee et al., 2019)",
};

export function isCitationFormat(value: unknown): value is CitationFormat {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CITATION_FORMATS, value);
}

/** Zotero's in-text citation for one item on its own, as plain text. */
export interface StyleCitation {
  text: string;
  /** The style sets it in superscript, as Nature does with its numbers */
  superscript: boolean;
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
 * Zotero formats each item's citation on its own, so a numeric style numbers every item 1, as in
 * "[1]", "(1)" or a superscript 1. Returns what surrounds that 1, or null for any other style.
 */
export function numericWrapper(c: StyleCitation): NumericWrapper | null {
  const m = /^([^\p{L}\p{N}]*)1([^\p{L}\p{N}]*)$/u.exec(c.text.trim());
  return m ? { prefix: m[1], suffix: m[2], superscript: c.superscript } : null;
}

const WRAPPERS = [
  ["(", ")"],
  ["[", "]"],
];

/** Joins single-item citations into one: (Lee, 2019) and (Kim, 2020) become (Lee, 2019; Kim, 2020). */
export function joinStyleCitations(texts: string[]): string {
  const unique = [...new Set(texts.map((t) => t.trim()))];
  if (unique.length === 1) return unique[0];
  for (const [open, close] of WRAPPERS) {
    if (unique.every((t) => t.startsWith(open) && t.endsWith(close))) {
      return open + unique.map((t) => t.slice(open.length, -close.length).trim()).join("; ") + close;
    }
  }
  return unique.join("; ");
}

/**
 * The in-text citation for a group of items. nums are the items' numbers in the note and styled
 * their citations from Zotero, undefined until loaded. The citation-style format falls back to
 * brackets while any item is still loading or failed to load.
 */
export function displayCitation(
  format: CitationFormat,
  nums: number[],
  styled: (StyleCitation | undefined)[],
): CitationDisplay {
  const numbers = formatNumbers(nums);
  if (format === "style") {
    const loaded = styled.filter((c): c is StyleCitation => c !== undefined);
    if (loaded.length && loaded.length === styled.length) {
      const numeric = numericWrapper(loaded[0]);
      if (numeric) return { text: numeric.prefix + numbers + numeric.suffix, superscript: numeric.superscript };
      return { text: joinStyleCitations(loaded.map((c) => c.text)), superscript: false };
    }
    format = "brackets";
  }
  switch (format) {
    case "parentheses":
      return { text: `(${numbers})`, superscript: false };
    case "superscript":
      return { text: numbers.replace(/, /g, ","), superscript: true };
    default:
      return { text: `[${numbers}]`, superscript: false };
  }
}

/**
 * How the bibliography marks entry n, or null when it should not number entries: with the
 * citation-style format and a style that cites by author or note rather than by number.
 * styled holds the citations Zotero has returned so far for the note's items.
 */
export function bibliographyMarker(
  format: CitationFormat,
  styled: StyleCitation[],
): ((n: number) => string) | null {
  if (format === "style") {
    if (!styled.length) return (n) => `[${n}]`;
    const numeric = numericWrapper(styled[0]);
    if (!numeric) return null;
    // A superscript reads badly as a list marker; Nature-like styles list entries as "1."
    if (numeric.superscript || (!numeric.prefix && !numeric.suffix)) return (n) => `${n}.`;
    return (n) => `${numeric.prefix}${n}${numeric.suffix}`;
  }
  if (format === "parentheses") return (n) => `(${n})`;
  if (format === "superscript") return (n) => `${n}.`;
  return (n) => `[${n}]`;
}
