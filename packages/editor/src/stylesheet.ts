/**
 * CSS generated from the document's styles.xml and theme, so paragraphs and
 * runs render with Word's style inheritance (docDefaults → style chain →
 * direct formatting, the last of which is inline CSS from the schema).
 */
import { type PropList, PPR_ORDER, RPR_ORDER, mergeProps, resolveStyle, getProp, attr, twipsToPt, halfPtToPt, elements, type XElement } from "@essman/ooxml";
import { pPrCss, rPrCss, cssText, tableBorderVars, cellMarginVars, fontStack, cssString, THEME_FONTS, type CssDecls } from "@essman/model";
import type { DocumentContext } from "@essman/docx";

const FALLBACK_FONTS = `"Aptos", "Calibri", "Carlito", "Segoe UI", "Helvetica Neue", Arial, sans-serif`;

function rule(selector: string, d: CssDecls): string {
  const body = cssText(d);
  return body ? `${selector}{${body}}\n` : "";
}

/**
 * CSS of a style's paragraphs. Shading and a border of its run properties are
 * drawn on the whole paragraph, by the variables that pPrCss sets for its own.
 */
function paragraphCss(pPr: PropList, rPr: PropList): CssDecls {
  const run = rPrCss(rPr);
  const drawn: CssDecls = {};
  if (run["background-color"]) drawn["--ps"] = run["background-color"];
  if (run.border) {
    Object.assign(drawn, { "--pb": '""', "--pb-on": "1", "--pb-top-c": "transparent" });
    for (const side of ["top", "right", "bottom", "left"]) {
      drawn[`--pb-${side}`] = run.border;
      drawn[`--pb-${side}-w`] = `${parseFloat(run.border) || 0}pt`;
    }
    drawn["--pb-left-s"] = drawn["--pb-right-s"] = "0pt";
  }
  return { ...pPrCss(pPr), ...run, ...drawn };
}

/** Generate the document stylesheet, scoped under `scope` (e.g. `.essman-doc-3`). */
export function documentCss(ctx: DocumentContext, scope: string): string {
  const { styles, theme } = ctx;
  let css = "";

  // Theme fonts as CSS variables.
  const vars: CssDecls = {};
  const major = theme.majorFont ? fontStack(theme.majorFont).replace(/, (sans-serif|serif|monospace)$/, `, ${FALLBACK_FONTS}`) : FALLBACK_FONTS;
  const minor = theme.minorFont ? fontStack(theme.minorFont).replace(/, (sans-serif|serif|monospace)$/, `, ${FALLBACK_FONTS}`) : FALLBACK_FONTS;
  for (const k of THEME_FONTS) vars[`--essman-font-${k}`] = k.startsWith("major") ? major : minor;
  vars["tab-size"] = `${ctx.defaultTabStopPt}pt`;
  css += rule(scope, vars);

  // Document defaults on the editing surface.
  const rootRun = rPrCss(styles.defaultRPr);
  if (!rootRun["font-family"]) rootRun["font-family"] = minor;
  if (!rootRun["font-size"]) rootRun["font-size"] = "10pt"; // OOXML default when unspecified
  css += rule(`${scope} .ProseMirror,${scope} .essman-hf`, rootRun);

  // Paragraph styles: each rule is complete (defaults + resolved chain).
  const paraRule = (id: string | undefined): CssDecls => {
    const r = resolveStyle(styles, id);
    return paragraphCss(mergeProps(styles.defaultPPr, r.pPr, PPR_ORDER), mergeProps(styles.defaultRPr, r.rPr, RPR_ORDER));
  };
  const def = styles.defaultParagraphStyle;
  css += rule(`${scope} p:not([data-pstyle])${def ? `,${scope} p[data-pstyle=${cssString(def)}]` : ""}`, paraRule(def));
  for (const s of styles.styles.values()) {
    if (s.type !== "paragraph" || s.id === def) continue;
    css += rule(`${scope} p[data-pstyle=${cssString(s.id)}]`, paraRule(s.id));
  }

  // Character styles.
  for (const s of styles.styles.values()) {
    if (s.type !== "character" || s.isDefault) continue;
    css += rule(`${scope} span[data-cstyle=${cssString(s.id)}]`, rPrCss(resolveStyle(styles, s.id).rPr));
  }

  // Table styles: borders and cell margins as variables, plus paragraph
  // formatting for default-styled paragraphs inside the table.
  const tableRule = (id: string | undefined, selector: string) => {
    const r = resolveStyle(styles, id);
    css += rule(selector, { ...tableBorderVars(getProp(r.tblPr, "w:tblBorders")), ...cellMarginVars(getProp(r.tblPr, "w:tblCellMar")) });
    const inner = paragraphCss(r.pPr, r.rPr);
    const plain = `:where(${selector}) p:not([data-pstyle])${def ? `,:where(${selector}) p[data-pstyle=${cssString(def)}]` : ""}`;
    css += rule(plain, inner);
  };
  tableRule(styles.defaultTableStyle, `${scope} table.essman-table:not([data-tstyle])`);
  for (const s of styles.styles.values()) {
    if (s.type === "table") tableRule(s.id, `${scope} table.essman-table[data-tstyle=${cssString(s.id)}]`);
  }
  return css;
}

export interface PageGeometry {
  widthPt: number;
  heightPt: number;
  marginTopPt: number;
  marginRightPt: number;
  marginBottomPt: number;
  marginLeftPt: number;
}

export function pageGeometry(ctx: DocumentContext): PageGeometry {
  return sectionGeometry(ctx.sectPr);
}

/**
 * Word's documented UI minimum for a page side is 0.5 in (36 pt / 720 twips).
 * Word's exact runtime fallback for invalid w:pgSz values (zero, negative,
 * non-numeric, or below 0.5 in) could not be confirmed without desktop Word,
 * so missing-attribute defaults (Letter: 612 x 792 pt) are used instead.
 */
const MIN_PAGE_SIDE_PT = 36;
/** Minimum body width and height kept after clamping oversized margins (pt). */
const MIN_USABLE_PT = 36;
/** Valid twips or universal measure string accepted by twipsToPt. */
const MEASURE_RE = /^\s*-?\d+(?:\.\d+)?(?:mm|cm|in|pt|pc|pi)?\s*$/;

/** Page size and margins of a section (w:sectPr), in points. */
export function sectionGeometry(sect: XElement | undefined): PageGeometry {
  const sz = getProp(elements(sect), "w:pgSz");
  const mar = getProp(elements(sect), "w:pgMar");
  const readDim = (v: string | undefined, dflt: number) => {
    if (v === undefined || !MEASURE_RE.test(v)) return dflt;
    const n = twipsToPt(v);
    return !Number.isFinite(n) || n < MIN_PAGE_SIDE_PT ? dflt : n;
  };
  const readMargin = (v: string | undefined, dflt: number) => {
    if (v === undefined || !MEASURE_RE.test(v)) return dflt;
    const n = twipsToPt(v);
    return Number.isFinite(n) ? n : dflt;
  };
  const landscape = attr(sz, "w:orient") === "landscape";
  let w = readDim(attr(sz, "w:w"), 612);
  let h = readDim(attr(sz, "w:h"), 792);
  if (landscape && w < h) [w, h] = [h, w];
  // Negative top/bottom means "exact" distance in Word; horizontal/gutter clamp to 0.
  let marginTopPt = Math.abs(readMargin(attr(mar, "w:top"), 72));
  let marginRightPt = Math.max(0, readMargin(attr(mar, "w:right"), 72));
  let marginBottomPt = Math.abs(readMargin(attr(mar, "w:bottom"), 72));
  let marginLeftPt = Math.max(0, readMargin(attr(mar, "w:left"), 72)) + Math.max(0, readMargin(attr(mar, "w:gutter"), 0));
  // Proportionally shrink margins that leave less than MIN_USABLE_PT for text.
  const maxV = Math.max(0, h - MIN_USABLE_PT);
  if (marginTopPt + marginBottomPt > maxV) {
    const scale = maxV / (marginTopPt + marginBottomPt);
    marginTopPt *= scale;
    marginBottomPt *= scale;
  }
  const maxH = Math.max(0, w - MIN_USABLE_PT);
  if (marginLeftPt + marginRightPt > maxH) {
    const scale = maxH / (marginLeftPt + marginRightPt);
    marginLeftPt *= scale;
    marginRightPt *= scale;
  }
  return { widthPt: w, heightPt: h, marginTopPt, marginRightPt, marginBottomPt, marginLeftPt };
}

/** Static CSS for the editor chrome and essman node types. Injected once. */
export const BASE_CSS = `
.essman-root{background:#eceef1;padding:32px 16px;box-sizing:border-box;overflow:auto;height:100%}
.essman-page{background:#fff;margin:0 auto;box-shadow:0 1px 3px rgba(0,0,0,.12),0 4px 16px rgba(0,0,0,.08);box-sizing:border-box;color:#000}
.essman-page .ProseMirror{outline:none;white-space:pre-wrap;word-wrap:break-word;font-variant-ligatures:none;min-height:100%;position:relative}
.essman-page .ProseMirror p{margin:0;min-height:1lh}
.essman-page .ProseMirror a.essman-link{color:inherit;text-decoration:inherit}
.essman-page .ProseMirror a.essman-link:hover{cursor:text}
.essman-paged .essman-page{background:transparent;box-shadow:none;position:relative}
.essman-paged .essman-page>.ProseMirror{position:relative;z-index:1}
.essman-frames{position:absolute;inset:0;z-index:0;pointer-events:none}
.essman-frame{position:absolute;left:0;right:0;background:#fff;isolation:isolate;box-shadow:0 1px 3px rgba(0,0,0,.12),0 4px 16px rgba(0,0,0,.08)}
.essman-hf{position:absolute;overflow:visible;white-space:pre-wrap;word-wrap:break-word}
.essman-hf p{margin:0}
.essman-root:not(.essman-printing) .essman-hf{opacity:.6}
.essman-root:not(.essman-printing) .essman-hf.essman-notes{opacity:1}
.essman-root .essman-note-sep{display:inline-block;width:144pt;max-width:100%;border-top:.5pt solid currentColor;vertical-align:middle}
.essman-root .essman-note-sep-cont{width:100%}
.essman-spacer{display:block;pointer-events:none;user-select:none}
.essman-spacer-inline{display:inline-block;width:100%;vertical-align:top;line-height:0}
span.essman-spacer-tail{display:block;text-indent:0}
tr.essman-repeat-header{pointer-events:none;user-select:none}
.essman-root .essman-page>.ProseMirror>*,.essman-root .ProseMirror .essman-sdt>*{margin-left:var(--es-l,0pt);margin-right:var(--es-r,0pt)}
.essman-root .ProseMirror td{--es-l:0pt;--es-r:0pt}
.essman-story-layer{position:absolute;inset:0;z-index:2;pointer-events:none}
.essman-hf.essman-hf-editing{pointer-events:auto;opacity:1!important;outline:1px dashed #5b8def;outline-offset:4px}
.essman-hf-editing::after{content:attr(data-label);position:absolute;right:100%;margin-right:10px;font:11px/18px system-ui,sans-serif;background:#e8f0fe;color:#1a4fb5;padding:0 6px;border-radius:2px;pointer-events:none;white-space:nowrap}
.essman-header.essman-hf-editing::after{bottom:-4px}
.essman-footer.essman-hf-editing::after{top:-4px}
.essman-hf-editing>.ProseMirror{outline:none;min-height:1lh}
.essman-root.essman-story-mode .essman-page>.ProseMirror{opacity:.5}
.essman-table-covers{display:none;position:relative;height:0;pointer-events:none}
.essman-table-covers>div{position:absolute;left:-48px;right:-48px;background:#fff}
.essman-split-headers{position:relative;height:0;z-index:1;pointer-events:none;user-select:none}
.essman-root .essman-split-headers>table.essman-split-header-table{position:absolute;margin:0!important}
@media print{.essman-root table{clip-path:none!important}.essman-table-covers{display:block}}
tr.essman-spacer-row>td{border:none!important;padding:0!important;background:transparent!important}
.essman-root.essman-paged .essman-page-break{display:inline;border:0;margin:0;height:auto}
.essman-root.essman-paged .essman-page-break::after{display:none}
.essman-root .essman-tab{display:inline-block;white-space:pre}
.essman-root ins.essman-ins{text-decoration:underline;color:#1a7f37;text-decoration-color:#1a7f37}
.essman-root del.essman-del{text-decoration:line-through;color:#c62828}
.essman-root .essman-fmt-change{box-shadow:inset 0 -1.5px 0 rgba(26,115,232,.55)}
.essman-root .essman-para-rev{display:inline-block;width:0;overflow:visible;pointer-events:none;user-select:none;font-weight:normal;font-style:normal;opacity:.8}
.essman-root .essman-para-rev-ins{color:#1a7f37;text-decoration:underline}
.essman-root .essman-para-rev-del{color:#c62828;text-decoration:line-through}
.essman-root p.essman-has-change::before{content:"";position:absolute;left:calc(min(0pt,var(--pb-l,0pt) - var(--pb-left-w,0pt)) - 10px);top:0;bottom:0;width:2px;background:#c62828;pointer-events:none}
.essman-root .essman-num{display:inline-block;text-indent:0;white-space:pre;user-select:none}
.essman-root .essman-page-break,.essman-root .essman-column-break{display:block;border-top:1px dashed #9aa3ad;margin:6pt 0;height:0;position:relative}
.essman-root .essman-page-break::after{content:"Page break";position:absolute;left:50%;transform:translate(-50%,-55%);background:#fff;color:#6b7480;font:9px/1 system-ui,sans-serif;padding:0 6px}
.essman-root .essman-column-break::after{content:"Column break"}
.essman-root p.essman-pbb{border-top:1px dashed #9aa3ad}
.essman-root .ProseMirror p.essman-fit-flat{padding-top:0!important;padding-bottom:0!important;border-top:0!important;border-bottom:0!important;font-size:0!important;line-height:0!important}
.essman-root .ProseMirror p.essman-no-before{padding-top:0!important}
.essman-root .ProseMirror p.essman-no-after{padding-bottom:0!important}
.essman-root .essman-opaque[data-kind="footnoteReference"]::after,.essman-root .essman-opaque[data-kind="endnoteReference"]::after,.essman-root .essman-note-ref::after{content:attr(data-note)}
.essman-root .essman-opaque[data-kind="commentReference"]{position:relative}
.essman-root .essman-opaque[data-kind="commentReference"]::after{content:"";position:absolute;top:0;left:1px;width:.55em;height:.55em;background:#f2b600;border-radius:2px}
.essman-root .essman-comment-range{background-color:rgba(251,188,4,.18);border-radius:2px}
.essman-root .essman-comment-range.essman-comment-resolved{background-color:transparent}
.essman-root .essman-comment-range.essman-comment-active{background-color:rgba(251,188,4,.42)}
.essman-root .essman-broken-ref{text-decoration:underline wavy #c62828;text-decoration-skip-ink:none}
.essman-root.essman-printing .essman-comment-range,.essman-root.essman-printing .essman-comment-range.essman-comment-active{background-color:transparent!important}
.essman-root.essman-printing .essman-broken-ref{text-decoration:none!important}
@media print{.essman-root .essman-comment-range,.essman-root .essman-comment-range.essman-comment-active{background-color:transparent!important}.essman-root .essman-broken-ref{text-decoration:none!important}}
.essman-root .essman-opaque[data-kind="sdt"]{background:rgba(66,133,244,.10);border-bottom:1px solid rgba(66,133,244,.5)}
.essman-root .essman-opaque[data-kind="customXml"],.essman-root .essman-opaque[data-kind="smartTag"]{border-bottom:1px dotted #9aa3ad}
.essman-root .essman-opaque img{vertical-align:baseline;max-width:100%}
.essman-page .ProseMirror{isolation:isolate}
.essman-root .ProseMirror p,.essman-root .essman-hf p{position:relative}
.essman-root .ProseMirror p,.essman-root .essman-hf p{border-left-width:0!important;border-right-width:0!important;border-color:transparent!important;background-color:transparent!important}
.essman-root .ProseMirror p.essman-pbb,.essman-root .essman-hf p.essman-pbb{border-top-color:var(--pb-top-c,#9aa3ad)!important}
.essman-root :where(.ProseMirror p,.essman-hf p){--pb-l:calc(var(--pb-on,0)*(var(--pi-left,0pt) - var(--pi-hang,0pt) - var(--pb-left-s,0pt)));--pb-r:calc(var(--pb-on,0)*(var(--pi-right,0pt) - var(--pb-right-s,0pt)));background-image:linear-gradient(var(--ps),var(--ps));background-repeat:no-repeat;background-origin:border-box;background-position:max(0pt,var(--pb-l)) 0;background-size:calc(100% - max(0pt,var(--pb-l)) - max(0pt,var(--pb-r))) 100%;box-shadow:min(0pt,var(--pb-l)) 0 var(--ps),max(0pt,-1*var(--pb-r)) 0 var(--ps)}
.essman-root :where(.ProseMirror p,.essman-hf p)::after{content:var(--pb,none);position:absolute;box-sizing:border-box;pointer-events:none;top:calc(-1*var(--pb-top-w,0pt));bottom:calc(-1*var(--pb-bottom-w,0pt));left:calc(var(--pb-l) - var(--pb-left-w,0pt));right:calc(var(--pb-r) - var(--pb-right-w,0pt));border-top:var(--pb-top,none);border-bottom:var(--pb-bottom,none);border-left:var(--pb-left,none);border-right:var(--pb-right,none)}
.essman-root .ProseMirror p.essman-fit-flat::after{display:none}
.essman-root .essman-anchor img{display:block;width:100%;height:100%;max-width:none}
.essman-root .essman-anchor-float{display:block;text-indent:0}
.essman-root .essman-anchor-block{display:block;text-indent:0}
.essman-root .essman-anchor-abs{display:block;position:absolute;text-indent:0}
.essman-root .ProseMirror-selectednode{outline:2px solid #4c8bf5}
.essman-root .essman-opaque-block{background:rgba(66,133,244,.06);border-left:2px solid rgba(66,133,244,.5);padding:2pt 4pt;white-space:pre-wrap}
.essman-root .essman-opaque-block.essman-invisible{height:0;padding:0;border:0;overflow:hidden}
.essman-root .essman-sdt:hover:not(:has(.essman-sdt:hover)),.essman-root .essman-sdt.essman-sdt-active{outline:1px solid rgba(66,133,244,.55);outline-offset:1px}
.essman-root.essman-printing .essman-sdt{outline:none!important}
@media print{.essman-root .essman-sdt{outline:none!important}}
table.essman-table{border-collapse:collapse;--tb-top:none;--tb-left:none;--tb-bottom:none;--tb-right:none;--tb-insideH:none;--tb-insideV:none;--tc-pad-top:0pt;--tc-pad-bottom:0pt;--tc-pad-left:5.4pt;--tc-pad-right:5.4pt;text-indent:0}
table.essman-table>tbody>tr>td{vertical-align:top;padding:var(--tc-pad-top) var(--tc-pad-right) var(--tc-pad-bottom) var(--tc-pad-left);border-top:var(--tb-insideH);border-bottom:var(--tb-insideH);border-left:var(--tb-insideV);border-right:var(--tb-insideV)}
table.essman-table>tbody>tr:first-child>td{border-top:var(--tb-top)}
table.essman-table>tbody>tr:last-child>td{border-bottom:var(--tb-bottom)}
table.essman-table>tbody>tr>td:first-child{border-left:var(--tb-left)}
table.essman-table>tbody>tr>td:last-child{border-right:var(--tb-right)}
table.essman-table td.essman-vmerge-cont{display:none}
table.essman-table.essman-split-header-table>tbody>tr:last-child>td{border-bottom:var(--tb-insideH)}
.essman-root .ProseMirror-gapcursor{display:none;pointer-events:none;position:absolute}
.essman-root .ProseMirror-gapcursor:after{content:"";display:block;position:absolute;top:-2px;width:20px;border-top:1px solid black;animation:ProseMirror-cursor-blink 1.1s steps(2,start) infinite}
@keyframes ProseMirror-cursor-blink{to{visibility:hidden}}
.essman-root .ProseMirror-focused .ProseMirror-gapcursor{display:block}
.essman-root .ProseMirror .ProseMirror-yjs-cursor{position:relative;margin-left:-1px;margin-right:-1px;border-left:1px solid;border-right:1px solid;word-break:normal;pointer-events:none}
.essman-root .ProseMirror .ProseMirror-yjs-cursor>div{position:absolute;top:-1.05em;left:-1px;font:600 10px/normal system-ui,sans-serif;user-select:none;color:#fff;padding:0 3px;white-space:nowrap;border-radius:3px 3px 3px 0}
`;

export function fontSizePt(rPr: PropList | null | undefined): number | undefined {
  const v = attr(getProp(rPr, "w:sz"), "w:val");
  return v === undefined ? undefined : halfPtToPt(v);
}
