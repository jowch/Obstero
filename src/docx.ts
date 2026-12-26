/**
 * A Word document with live Zotero citations. Each citation is the field Zotero's own Word add-in
 * inserts, and the citation style is in the document properties where the add-in keeps it
 * (zotero-word-for-mac-integration, document.m and field.m), so one Zotero → Refresh formats
 * everything. Pure functions, so they can be tested without Obsidian.
 */
import { type ClipBlock, type ClipInline, type ClipList, isCitation, keepsTogether } from "./docsclip.ts";
import { escapeHtml } from "./fieldcodes.ts";
import { zipText } from "./zip.ts";

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const WORD_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006";
const WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";

/** Word measures in twentieths of a point; this is half an inch. */
const INDENT = 720;
/** Text width of a Letter page with one-inch margins */
const TEXT_WIDTH = 9360;
/** Word's largest number for the first item of a list */
const MAX_START = 32767;
/** Word's limit; it refuses a file with a wider table. */
const MAX_COLUMNS = 63;
/** Word's longest text property; Zotero splits its data into pieces of this size. */
const PROPERTY_SIZE = 255;
/** Heading sizes in half-points, H1 to H6 */
const HEADING_SIZES = [40, 32, 28, 24, 22, 22];

/** The nearest of Word's few highlight colors to Obsidian's; any other is yellow */
const HIGHLIGHTS: Record<string, string> = { red: "red", orange: "darkYellow", green: "green", blue: "cyan", purple: "magenta" };

/** Escapes text for XML, without the control characters XML can't hold (Word rejects the file). */
const xml = (s: string): string => escapeHtml(s.replace(/[^\t\n\r\u0020-\ufffd]/g, ""));

function textRun(text: string, format = ""): string {
  const content = text
    .split(/([\v\t])/)
    .map((part) => (part === "\v" ? "<w:br/>" : part === "\t" ? "<w:tab/>" : part && `<w:t xml:space="preserve">${xml(part)}</w:t>`))
    .join("");
  return `<w:r>${format && `<w:rPr>${format}</w:rPr>`}${content}</w:r>`;
}

/** A Word field: its code, and the runs shown until the field is updated. */
function field(code: string, shown: string): string {
  const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  return `${mark("begin")}<w:r><w:instrText xml:space="preserve"> ${xml(code)} </w:instrText></w:r>${mark("separate")}${shown}${mark("end")}`;
}

/** A link's address as a field code can hold it, or null if it isn't a valid URL. */
function linkCode(link: string): string | null {
  try {
    return `HYPERLINK "${new URL(link).href.replace(/"/g, "%22").replace(/\\/g, "%5C")}"`;
  } catch {
    return null;
  }
}

function inline(run: ClipInline, bold: boolean): string {
  if (typeof run === "string") run = { text: run };
  if (isCitation(run)) return field(`ADDIN ZOTERO_${run.code}`, textRun(run.label));
  const link = run.link ? linkCode(run.link) : null;
  const shown = textRun(
    run.text,
    (run.mono ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/>' : "") +
      (run.bold || bold ? "<w:b/>" : "") +
      (run.italic ? "<w:i/>" : "") +
      (run.strike ? "<w:strike/>" : "") +
      (link ? '<w:color w:val="0563C1"/>' : "") +
      (run.highlight !== undefined ? `<w:highlight w:val="${HIGHLIGHTS[run.highlight] ?? "yellow"}"/>` : "") +
      (link ? '<w:u w:val="single"/>' : "") +
      (run.vertical ? `<w:vertAlign w:val="${run.vertical}"/>` : ""),
  );
  return link ? field(link, shown) : shown;
}

/** Word's list definition for one list: bullets or numbers at each level, as in the note. */
function listDefinition(id: number, list: ClipList): string {
  const kinds = list.kinds ?? [];
  const levels = Array.from({ length: 9 }, (_, n) => {
    const ordered = kinds[n] ?? kinds[0] ?? list.ordered;
    return (
      `<w:lvl w:ilvl="${n}"><w:start w:val="${n === Math.min(list.nest, 8) ? (list.start ?? 1) : 1}"/>` +
      `<w:numFmt w:val="${ordered ? "decimal" : "bullet"}"/><w:lvlText w:val="${ordered ? `%${n + 1}.` : "•"}"/><w:lvlJc w:val="left"/>` +
      `<w:pPr><w:ind w:left="${INDENT * (n + 1)}" w:hanging="${INDENT / 2}"/></w:pPr></w:lvl>`
    );
  });
  return `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="multilevel"/>${levels.join("")}</w:abstractNum>`;
}

const STYLES =
  `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>` +
  `<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
  `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
  `<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/></w:style>` +
  HEADING_SIZES.map(
    (size, i) =>
      `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>` +
      `<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`,
  ).join("");

const TABLE_BORDERS = ["top", "left", "bottom", "right", "insideH", "insideV"]
  .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`)
  .join("");

/** Builds a .docx from a note's blocks. preferences is Zotero's document data, which names the style. */
export function buildDocx(blocks: ClipBlock[], preferences: string): ArrayBuffer {
  /** Each list's id in Word, by its group, and its definition */
  const listIds = new Map<number, number>();
  const definitions: string[] = [];
  /** Items so far in lists that start past what Word can count, such as "20241225. Met the lab" */
  const written = new Map<ClipList, number>();

  const paragraph = (block: ClipBlock, next: ClipBlock | undefined): string => {
    const { list, cell } = block;
    let style = block.heading ? `<w:pStyle w:val="Heading${block.heading}"/>` : "";
    let indent = (block.quote && !cell ? INDENT : 0) + INDENT * (block.indent ?? 0);
    let number = "";
    if (list?.start && list.start > MAX_START) {
      const count = written.get(list) ?? 0;
      written.set(list, count + 1);
      number = textRun(`${list.start + count}. `);
      indent += INDENT * list.nest;
      // Word restarts a sub-list after a numbered item, which this isn't, so the next needs a new list.
      listIds.delete(list.group);
    } else if (list) {
      let id = listIds.get(list.group);
      if (!id) {
        id = definitions.length + 1;
        listIds.set(list.group, id);
        definitions.push(listDefinition(id, list));
      }
      const level = Math.min(list.nest, 8);
      style += `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;
      if (indent) indent += INDENT * (level + 1);
    }
    if (cell || keepsTogether(block, next)) style += '<w:spacing w:after="0"/>';
    if (indent) style += `<w:ind w:left="${indent}"${list && !number ? ` w:hanging="${INDENT / 2}"` : ""}/>`;
    return `<w:p>${style && `<w:pPr>${style}</w:pPr>`}${number}${block.runs.map((run) => inline(run, !!cell?.header)).join("")}</w:p>`;
  };

  /** One table, from the blocks in its cells. */
  const table = (cells: ClipBlock[]): string => {
    const { rows, cols } = cells[0].cell!.table;
    const width = Math.floor(TEXT_WIDTH / cols);
    const content = Array.from({ length: rows }, () => Array<string>(cols).fill(""));
    for (const block of cells) content[block.cell!.row][block.cell!.col] += paragraph(block, undefined);
    return (
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${TABLE_BORDERS}</w:tblBorders></w:tblPr>` +
      `<w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(cols)}</w:tblGrid>` +
      content
        .map((row) => `<w:tr>${row.map((c) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${c || "<w:p/>"}</w:tc>`).join("")}</w:tr>`)
        .join("") +
      // Word joins tables that touch, and needs a paragraph after one that ends the document.
      "</w:tbl><w:p/>"
    );
  };

  let body = "";
  for (let i = 0; i < blocks.length; i++) {
    const inTable = blocks[i].cell?.table;
    if (!inTable || inTable.cols > MAX_COLUMNS) {
      body += paragraph(blocks[i], blocks[i + 1]);
      continue;
    }
    const first = i;
    while (blocks[i + 1]?.cell?.table === inTable) i++;
    body += table(blocks.slice(first, i + 1));
  }

  const properties = (preferences.match(new RegExp(`[^]{1,${PROPERTY_SIZE}}`, "g")) ?? []).map(
    // Property ids start at 2, and this fmtid is the one Word uses for every custom property.
    (part, i) => `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${i + 2}" name="ZOTERO_PREF_${i + 1}"><vt:lpwstr>${xml(part)}</vt:lpwstr></property>`,
  );
  const numbers = definitions.map((_, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i + 1}"/></w:num>`);
  const part = (path: string, type: string) => `<Override PartName="/${path}" ContentType="${type}"/>`;
  const relation = (id: number, type: string, target: string) => `<Relationship Id="rId${id}" Type="${OFFICE}/relationships/${type}" Target="${target}"/>`;
  return zipText({
    "[Content_Types].xml":
      `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      part("word/document.xml", `${WORD_TYPE}.document.main+xml`) +
      part("word/styles.xml", `${WORD_TYPE}.styles+xml`) +
      part("word/numbering.xml", `${WORD_TYPE}.numbering+xml`) +
      part("word/settings.xml", `${WORD_TYPE}.settings+xml`) +
      part("docProps/custom.xml", "application/vnd.openxmlformats-officedocument.custom-properties+xml") +
      `</Types>`,
    "_rels/.rels":
      `${XML}<Relationships xmlns="${PACKAGE}/relationships">` +
      `${relation(1, "officeDocument", "word/document.xml")}${relation(2, "custom-properties", "docProps/custom.xml")}</Relationships>`,
    "word/_rels/document.xml.rels":
      `${XML}<Relationships xmlns="${PACKAGE}/relationships">` +
      `${relation(1, "styles", "styles.xml")}${relation(2, "numbering", "numbering.xml")}${relation(3, "settings", "settings.xml")}</Relationships>`,
    "word/document.xml":
      `${XML}<w:document ${WORD_NS}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>` +
      `<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `${XML}<w:styles ${WORD_NS}>${STYLES}</w:styles>`,
    "word/numbering.xml": `${XML}<w:numbering ${WORD_NS}>${definitions.join("")}${numbers.join("")}</w:numbering>`,
    // Without this Word opens the file in Compatibility Mode.
    "word/settings.xml":
      `${XML}<w:settings ${WORD_NS}><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
    "docProps/custom.xml": `${XML}<Properties xmlns="${OFFICE}/custom-properties" xmlns:vt="${OFFICE}/docPropsVTypes">${properties.join("")}</Properties>`,
  });
}
