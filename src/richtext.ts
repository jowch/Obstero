/**
 * Zotero's rich-text markup in titles: <i>, <b>, <sub>, <sup>, <span style="font-variant:small-caps;">
 * and <span class="nocase">. Pure: parses to plain segments, so callers build DOM nodes from them
 * and never pass a title to innerHTML. Anything else in angle brackets is kept as literal text.
 */

export type Mark = "i" | "b" | "sub" | "sup" | "sc";

export interface Segment {
  text: string;
  /** Formatting that applies to the text, outermost first */
  marks: Mark[];
}

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s[^<>]*)?)\/?>/g;

/** What an opening tag turns on: a mark, null for a tag that formats nothing (nocase, unknown spans). */
function markOf(name: string, attrs: string): Mark | null {
  switch (name) {
    case "i":
    case "em":
      return "i";
    case "b":
    case "strong":
      return "b";
    case "sub":
      return "sub";
    case "sup":
      return "sup";
    case "span":
      return /font-variant\s*:\s*small-caps/i.test(attrs) ? "sc" : null;
    default:
      return null;
  }
}

const PAIRED = new Set(["i", "em", "b", "strong", "sub", "sup", "span"]);

/**
 * Whitespace that holds a line break and touches <sub> or <sup> is layout from the source: Crossref
 * titles arrive indented, one tag per line. Decide per side whether it was a word break:
 * - inside the tag, and before <sub>, it never is: "α\n  <sub>2</sub>" reads α₂;
 * - before <sup>, it isn't after a chemical symbol, a capital, a digit or a bracket (Ca²⁺, (x)²),
 *   and is after an ordinary word ("Using ¹³C");
 * - after the closing tag, it isn't before punctuation ("α₂-m") or after an isotope number before
 *   a capital ("¹³C"), and is before any other letter or digit ("CO₂ alters").
 * Every other whitespace run becomes one space later.
 */
const LAYOUT = String.raw`[ \t\r]*\n\s*`;
const SUP_ATTACHES = /(?:^|[^\p{L}])\p{Lu}\p{Ll}?$|[\p{Lu}\d)\]]$/u;

function tidy(raw: string): string {
  return raw
    .replace(new RegExp(`(<su[bp]\\b[^<>]*>)${LAYOUT}`, "gi"), "$1")
    .replace(new RegExp(`${LAYOUT}(</su[bp]>)`, "gi"), "$1")
    .replace(new RegExp(`([^\\s<>]*)${LAYOUT}(?=<su([bp])\\b)`, "giu"), (_, word: string, kind: string) =>
      kind.toLowerCase() === "b" || !word || SUP_ATTACHES.test(word) ? word : `${word} `,
    )
    .replace(new RegExp(`(<sup\\b[^<>]*>\\d+</sup>)${LAYOUT}(?=\\p{Lu})`, "giu"), "$1")
    .replace(new RegExp(`(</su[bp]>)${LAYOUT}(?=(.))`, "giu"), (_, tag: string, next: string) =>
      /[\p{L}\p{N}]/u.test(next) ? `${tag} ` : tag,
    );
}

export function parseRichText(raw: string): Segment[] {
  const src = tidy(raw);
  const segments: Segment[] = [];
  // Open paired tags, innermost last, each with the mark it added (null if none).
  const stack: { name: string; mark: Mark | null }[] = [];
  const push = (text: string) => {
    if (!text) return;
    const marks = stack.map((s) => s.mark).filter((m): m is Mark => m !== null);
    const uniq = [...new Set(marks)];
    const prev = segments[segments.length - 1];
    if (prev && prev.marks.join() === uniq.join()) prev.text += text;
    else segments.push({ text, marks: uniq });
  };
  let at = 0;
  for (const m of src.matchAll(TAG_RE)) {
    const [, close, rawName, attrs] = m;
    const name = rawName.toLowerCase();
    // Only Zotero's own tags are markup; "Optional<T>" or "Role of <T> cells" stay text. <i>, <b>,
    // <sub> and <sup> never carry attributes, so "a<b and c>d" stays text too.
    if (!PAIRED.has(name) || (name !== "span" && attrs.trim())) continue;
    push(src.slice(at, m.index));
    at = m.index! + m[0].length;
    const normal = name === "em" ? "i" : name === "strong" ? "b" : name;
    if (close) {
      // Close the innermost matching tag, and anything left open inside it.
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].name === normal) {
          stack.length = k;
          break;
        }
      }
    } else if (!m[0].endsWith("/>")) {
      stack.push({ name: normal, mark: markOf(name, attrs) });
    }
  }
  push(src.slice(at));
  // Collapse whitespace across segment boundaries, then drop the ends.
  let prevSpace = true;
  for (const s of segments) {
    s.text = s.text.replace(/\s+/g, " ");
    if (prevSpace) s.text = s.text.replace(/^ /, "");
    if (s.text) prevSpace = s.text.endsWith(" ");
  }
  const kept = segments.filter((s) => s.text);
  if (kept.length) {
    const last = kept[kept.length - 1];
    last.text = last.text.replace(/ $/, "");
    if (!last.text) kept.pop();
  }
  return kept;
}

/** The title as plain text, with markup removed: what search, highlights and link text use. */
export function plainRichText(raw: string): string {
  return parseRichText(raw)
    .map((s) => s.text)
    .join("");
}

export interface Run extends Segment {
  highlight: boolean;
}

/**
 * Splits segments at highlight ranges, which are offsets into the plain text, so a match can span
 * formatted parts and each piece keeps its own formatting.
 */
export function highlightRuns(segments: Segment[], ranges: [number, number][]): Run[] {
  const runs: Run[] = [];
  let offset = 0;
  for (const seg of segments) {
    const start = offset;
    const end = offset + seg.text.length;
    const cuts = new Set([start, end]);
    for (const [a, b] of ranges) {
      if (a > start && a < end) cuts.add(a);
      if (b > start && b < end) cuts.add(b);
    }
    const points = [...cuts].sort((x, y) => x - y);
    for (let k = 0; k + 1 < points.length; k++) {
      const [a, b] = [points[k], points[k + 1]];
      runs.push({
        text: seg.text.slice(a - start, b - start),
        marks: seg.marks,
        highlight: ranges.some(([ra, rb]) => ra <= a && b <= rb),
      });
    }
    offset = end;
  }
  return runs;
}
