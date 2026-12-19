/**
 * Google Docs' own clipboard format ("document slice"). Docs writes it when you copy inside a
 * Doc, and the Zotero Connector reads it on paste to relink citations: each citation is a link
 * to https://www.zotero.org/google-docs/?<key> carrying named ranges whose names hold the
 * Zotero field code in 255-character chunks (zotero-google-docs-integration, src/connector/ui.jsx
 * interceptPaste and document.js addPastedRanges). Writing it lets a note paste anywhere in a
 * Doc with live citations. The format is undocumented; this mirrors a capture from Docs in
 * December 2026 (Chrome and Safari carried the same JSON).
 */

export const SLICE_MIME = "application/x-vnd.google-docs-document-slice-clip+wrapped";

const FIELD_URL = "https://www.zotero.org/google-docs/?";
const FIELD_PREFIX = "Z_F";
const KEY_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const ENTITY_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

export interface ClipCitation {
  /** Text shown in the Doc until Zotero → Refresh */
  label: string;
  /** Zotero field code, "ITEM CSL_CITATION {…}" */
  code: string;
}

/** A paragraph as runs of plain text and citations. */
export type ClipParagraph = (string | ClipCitation)[];

function random(chars: string, n: number, rnd: () => number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += chars[Math.floor(rnd() * chars.length)];
  return s;
}

/** Splits a field code into named-range names, as Zotero's encodeRange does. */
export function encodeRangeNames(prefix: string, code: string): string[] {
  const names: string[] = [];
  const size = 255 - prefix.length - 3;
  for (let i = 0; i * size < code.length; i++) {
    names.push(prefix + String(i).padStart(3, "0") + code.slice(i * size, (i + 1) * size));
  }
  return names;
}

const set = (opValue: string[]) => ({ cv: { op: "set", opValue } });

const TEXT_STYLE = {
  ts_bd: false, ts_fs: 11, ts_ff: "Arial", ts_it: false, ts_sc: false, ts_st: false, ts_tw: 400, ts_un: false,
  ts_va: "nor", ts_bgc2: { clr_type: 0, hclr_color: null }, ts_fgc2: { clr_type: 0, hclr_color: "#000000" },
  ts_lsp: { lsp_type: 0, lspp_points: 0 }, ts_bd_i: false, ts_fs_i: false, ts_ff_i: false, ts_it_i: false,
  ts_sc_i: false, ts_st_i: false, ts_un_i: false, ts_va_i: false, ts_bgc2_i: false, ts_fgc2_i: false, ts_lsp_i: false,
};

const PARAGRAPH_STYLE = {
  ps_al: 0, ps_awao: false, ps_sd: null, ps_bbtw: null, ps_bb: null, ps_bl: null, ps_br: null, ps_bt: null,
  ps_hd: 0, ps_hdid: "", ps_ifl: 0, ps_il: 0, ps_ir: 0, ps_klt: false, ps_kwn: false, ps_ltr: true, ps_ls: 1,
  ps_lslm: 0, ps_pbb: false, ps_sm: 0, ps_sa: 11.25, ps_sb: 0, ps_al_i: false, ps_awao_i: false, ps_sd_i: false,
  ps_bbtw_i: false, ps_bb_i: false, ps_bl_i: false, ps_br_i: false, ps_bt_i: false, ps_ifl_i: false,
  ps_il_i: false, ps_ir_i: false, ps_klt_i: false, ps_kwn_i: false, ps_ls_i: false, ps_lslm_i: false,
  ps_pbb_i: false, ps_rd: "", ps_sm_i: false, ps_sa_i: false, ps_sb_i: false, ps_shd: false, ps_ts: set([]),
};

const LIST_STYLE = { ls_nest: 0, ls_id: null, ls_c: null, ls_ts: TEXT_STYLE };

const COLUMN_SECTOR = {
  css_cols: set([]), css_ln: null, css_lb: false, css_ltr: true, css_st: "continuous", css_mb: null, css_mh: null,
  css_mf: null, css_ml: null, css_mr: null, css_mt: null, css_fi: null, css_hi: null, css_epfi: null,
  css_ephi: null, css_fpfi: null, css_fphi: null, css_ufphf: null, css_pnsi: null, css_fpo: null,
};

const DOCUMENT_STYLE = {
  ds_b: { bg_c2: { clr_type: 0, hclr_color: null } }, ds_df: { df_dm: 0 }, ds_ln: { ln_lne: false, ln_lnm: 0 },
  ds_ci: null, ds_fi: null, ds_hi: null, ds_epfi: null, ds_ephi: null, ds_uephf: false, ds_fpfi: null,
  ds_fphi: null, ds_ufphf: false, ds_pnsi: 1, ds_mb: 72, ds_ml: 72, ds_mr: 72, ds_mt: 72, ds_ph: 792, ds_pw: 612,
  ds_rtd: "", ds_mh: 36, ds_mf: 36, ds_ulhfl: true, ds_js: 0, ds_esr: false, ds_lbs: 0, ds_lhs: 0, ds_fpo: false,
};

const META_STYLE_SLICES = [
  { stsl_type: "agent_content", stsl_styles: [{ agc_id: "", agc_sid: "", agc_cit: 0, agc_usr: false }] },
  { stsl_type: "ai_suggestion", stsl_styles: [{ aiss_sm: null }] },
  { stsl_type: "autocorrect", stsl_styles: [{ ac_ot: null, ac_ct: null, ac_type: null, ac_sm: { asm_s: 0, asm_rl: 0, asm_l: "" }, ac_id: "" }] },
  { stsl_type: "collapsed_content", stsl_styles: [{ colc_icc: false }] },
  { stsl_type: "composing_decoration", stsl_styles: [{ cd_u: false, cd_bgc: { clr_type: 0, hclr_color: null } }] },
  { stsl_type: "composing_region", stsl_styles: [{ cr_c: false }] },
  { stsl_type: "draft_comment", stsl_styles: [{ dcs_cids: set([]) }] },
  { stsl_type: "ignore_word", stsl_styles: [{ iwos_i: false }] },
  { stsl_type: "on_canvas_nudges", stsl_styles: [{ ocn_sttc: 0, ocn_tdsm: null, ocn_tfsm: null }] },
  { stsl_type: "preview_diff", stsl_styles: [{ aiprev_dt: 0 }] },
  { stsl_type: "revision_diff", stsl_styles: [{ revdiff_dt: 0, revdiff_a: "", revdiff_aid: "" }] },
  { stsl_type: "spellcheck", stsl_styles: [{ sc_id: "", sc_ow: null, sc_sl: null, sc_sugg: set([]), sc_sm: set([]) }] },
  { stsl_type: "voice_corrections", stsl_styles: [{ vcs_c: set([]), vcs_id: "" }] },
  { stsl_type: "voice_dotted_span", stsl_styles: [{ vdss_p: null, vdss_id: "" }] },
];

/** A sparse style array: entries at the given offsets, null elsewhere (JSON writes holes as null). */
function sparse(entries: Map<number, unknown>): unknown[] {
  const out: unknown[] = [];
  for (const [i, v] of [...entries].sort((a, b) => a[0] - b[0])) out[i] = v;
  return Array.from(out, (v) => (v === undefined ? null : v));
}

export interface SliceOptions {
  /** Random source, for tests */
  random?: () => number;
}

export interface Slice {
  /** The text Docs inserts: paragraphs joined by "\n" */
  text: string;
  /** The wrapped slice, ready for SLICE_MIME */
  json: string;
}

export function buildSlice(paragraphs: ClipParagraph[], options: SliceOptions = {}): Slice {
  const rnd = options.random ?? Math.random;
  let text = "";
  const links = new Map<number, unknown>([[0, { lnks_link: null }]]);
  const ranges = new Map<number, unknown>([[0, { nrs_ei: set([]) }]]);
  const paragraphStyles = new Map<number, unknown>();
  const listStyles = new Map<number, unknown>();
  const entities: Record<string, { nre_n: string }> = {};
  const entityTypes: Record<string, string> = {};
  const usedKeys = new Set<string>();

  paragraphs.forEach((runs, p) => {
    if (p > 0) {
      // Docs keeps a paragraph's style on the newline that ends it.
      paragraphStyles.set(text.length, PARAGRAPH_STYLE);
      listStyles.set(text.length, LIST_STYLE);
      text += "\n";
    }
    let afterCitation = false;
    for (const run of runs) {
      if (typeof run === "string") {
        text += run;
        afterCitation = false;
        continue;
      }
      if (!run.label) continue;
      // The Connector reads a link up to the next link break, so a citation that directly
      // follows another would be swallowed by it. A space keeps them apart.
      if (afterCitation) text += " ";
      afterCitation = true;
      let key: string;
      do key = random(KEY_CHARS, 6, rnd);
      while (usedKeys.has(key));
      usedKeys.add(key);
      const ids = encodeRangeNames(FIELD_PREFIX + key, run.code).map((name) => {
        let id: string;
        do id = `kix.${random(ENTITY_CHARS, 12, rnd)}`;
        while (id in entities);
        entities[id] = { nre_n: name };
        entityTypes[id] = "named-range";
        return id;
      });
      const start = text.length;
      text += run.label;
      links.set(start, { lnks_link: { lnk_type: 0, ulnk_url: FIELD_URL + key } });
      ranges.set(start, { nrs_ei: set(ids) });
      links.set(text.length, { lnks_link: null });
      ranges.set(text.length, { nrs_ei: set([]) });
    }
  });
  // A citation that ends the text keeps its link break one past the end: the Connector reads a
  // link up to the next break and would otherwise take only its first character.

  const resolved = {
    dsl_spacers: text,
    dsl_styleslices: [
      { stsl_type: "autogen", stsl_styles: [] },
      { stsl_type: "bookmark_range", stsl_styles: [{ brs_id: set([]) }] },
      { stsl_type: "cell", stsl_styles: [] },
      { stsl_type: "code_snippet", stsl_styles: [] },
      { stsl_type: "collapsed_heading", stsl_styles: [] },
      {
        stsl_type: "column_sector", stsl_leading: COLUMN_SECTOR, stsl_leadingType: "column_sector",
        stsl_trailing: COLUMN_SECTOR, stsl_trailingType: "column_sector", stsl_styles: [],
      },
      { stsl_type: "comment", stsl_styles: [{ cs_cids: set([]) }] },
      { stsl_type: "doco_anchor", stsl_styles: [{ das_a: set([]) }] },
      { stsl_type: "document", stsl_leading: DOCUMENT_STYLE, stsl_leadingType: "document", stsl_styles: [] },
      { stsl_type: "equation", stsl_styles: [] },
      { stsl_type: "equation_function", stsl_styles: [] },
      { stsl_type: "esignature_signers", stsl_trailing: { esgs_s: set([]) }, stsl_trailingType: "esignature_signers", stsl_styles: [] },
      { stsl_type: "field", stsl_styles: [] },
      { stsl_type: "footnote", stsl_styles: [] },
      { stsl_type: "headings", stsl_styles: [] },
      { stsl_type: "horizontal_rule", stsl_styles: [] },
      { stsl_type: "ignore_spellcheck", stsl_styles: [{ isc_osh: null, isc_smer: true }] },
      { stsl_type: "import_warnings", stsl_styles: [{ iws_iwids: set([]) }] },
      { stsl_type: "language", stsl_styles: [] },
      { stsl_type: "link", stsl_styles: sparse(links) },
      { stsl_type: "list", stsl_trailing: LIST_STYLE, stsl_trailingType: "list", stsl_styles: sparse(listStyles) },
      { stsl_type: "markup", stsl_styles: [{ ms_id: set([]) }] },
      { stsl_type: "named_range", stsl_styles: sparse(ranges) },
      { stsl_type: "paragraph", stsl_trailing: PARAGRAPH_STYLE, stsl_trailingType: "paragraph", stsl_styles: sparse(paragraphStyles) },
      { stsl_type: "row", stsl_styles: [] },
      { stsl_type: "suppress_feature", stsl_styles: [{ sfs_sst: false }] },
      { stsl_type: "tbl", stsl_styles: [] },
      { stsl_type: "text", stsl_styles: [TEXT_STYLE] },
    ],
    dsl_metastyleslices: META_STYLE_SLICES,
    dsl_suggestedinsertions: { sgsl_sugg: [] },
    dsl_suggesteddeletions: { sgsl_sugg: [] },
    dsl_entitypositionmap: {},
    dsl_entitymap: entities,
    dsl_entitytypemap: entityTypes,
    dsl_drawingrevisionaccesstokenmap: {},
    dsl_relateddocslices: {},
    dsl_nestedmodelmap: {},
  };
  const wrapped = {
    dih: Math.floor(rnd() * 2 ** 32),
    data: JSON.stringify({ resolved, autotext_content: {} }),
    edi: "",
    edrk: "",
    dct: "kix",
    ds: false,
    cses: false,
    sm: "other",
    si: "",
  };
  return { text, json: JSON.stringify(wrapped) };
}

const TOKEN = /ZOTSIDIANCITE(\d+)X/g;

/** Splits text holding citation tokens (see tokenizeCitations) into runs. */
export function toRuns(text: string, citations: (ClipCitation | undefined)[]): ClipParagraph {
  const runs: ClipParagraph = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > last) runs.push(text.slice(last, m.index));
    const c = citations[Number(m[1])];
    if (c) runs.push(c);
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push(text.slice(last));
  return runs;
}
