/**
 * The essman schema: a ProseMirror schema that mirrors WordprocessingML.
 *
 * Design rules
 *  - Every attribute is plain JSON (Yjs / collaboration safe).
 *  - Formatting is stored as the original OOXML property lists (`pPr`, `rPr`,
 *    `tcPr`...) so nothing is lost in translation; CSS is derived from them.
 *  - Content we cannot edit yet is kept verbatim in `opaque_inline` /
 *    `opaque_block` nodes and written back unchanged.
 */
import { Schema, Fragment, type NodeSpec, type MarkSpec, type DOMOutputSpec, type Node as PMNode, type Mark } from "prosemirror-model";
import { type XElement, type PropList, getPropVal, getProp, attr, textContent, findDeep, emuToPt, child, elements, isElement, twipsToPt, tableWidth, symbolToUnicode } from "@essman/ooxml";
import { cssText, pPrCss, rPrCss, tcPrCss, tableBorderVars, cellMarginVars, type CssDecls } from "./css.js";
import { safeLinkTarget } from "./links.js";

/** When true, toDOM embeds the raw OOXML attributes as JSON so copy/paste is lossless. */
let clipboardMode = false;
export function withClipboardData<T>(fn: () => T): T {
  const prev = clipboardMode;
  clipboardMode = true;
  try {
    return fn();
  } finally {
    clipboardMode = prev;
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? "{}";
  } catch {
    return "{}";
  }
}

function dataAttrs(attrs: Record<string, unknown>): Record<string, string> {
  return clipboardMode ? { "data-essman": safeJson(attrs) } : {};
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function strAttr(obj: unknown, key: string): string | undefined {
  if (!isObject(obj) || !Object.hasOwn(obj, key)) return undefined;
  const v = obj[key];
  return typeof v === "string" ? v : undefined;
}

/** The `data-essman` object. Pasted HTML is untrusted, so any other JSON is ignored. */
function readData(dom: HTMLElement | string): Record<string, unknown> | null {
  if (typeof dom === "string") return null;
  const raw = dom.getAttribute("data-essman");
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** `data-essman` of kept-verbatim content: only data that has the element itself. */
function readOpaque(dom: HTMLElement | string): Record<string, unknown> | false {
  const d = readData(dom);
  const x = d?.x;
  return d && isObject(x) && typeof x.n === "string" ? d : false;
}

const style = (d: CssDecls): Record<string, string> => {
  const s = cssText(d);
  return s ? { style: s } : {};
};

const HEADING_TAGS = ["h1", "h2", "h3", "h4", "h5", "h6"];

/** Short description of opaque content for display. */
export function opaqueLabel(x: XElement): string {
  if (!isElement(x)) return "";
  const name = x.n.replace(/^\w+:/, "");
  return name;
}

/** Find an image relationship id (a:blip r:embed or v:imagedata r:id) inside a drawing. */
export function findImageRef(x: XElement): { rId: string; widthPt?: number; heightPt?: number } | null {
  if (!isElement(x)) return null;
  const blip = findDeep(x, "a:blip");
  const rId = attr(blip, "r:embed") ?? attr(findDeep(x, "v:imagedata"), "r:id");
  if (!rId) return null;
  const extent = findDeep(x, "wp:extent");
  return {
    rId,
    widthPt: extent ? emuToPt(attr(extent, "cx")) : undefined,
    heightPt: extent ? emuToPt(attr(extent, "cy")) : undefined,
  };
}

/**
 * The font size (pt) for a paragraph's own box, when every text run in it
 * sets its size directly: the smallest of those and the paragraph mark's.
 *
 * Word sizes each line by the fonts on it. A CSS line box is at least as tall
 * as its paragraph's own font ("strut"), so a paragraph left at the style's
 * 12pt makes every line of 10pt text 12pt tall. When all text sizes itself,
 * nothing inherits the paragraph's size, so lowering it is safe; otherwise
 * (some text takes its size from styles) the paragraph is left alone.
 * Applied by the editor as a decoration, so it follows edits to the text.
 */
export function strutSizePt(node: PMNode): number | undefined {
  const pPr = node.attrs.pPr as PropList | null;
  let min = Infinity;
  let sizedText = true;
  let anyText = false;
  node.forEach((child) => {
    if (!child.isText) return;
    anyText = true;
    const run = child.marks.find((m) => m.type.name === "run");
    const sz = parseFloat(getPropVal(run?.attrs.rPr as PropList | undefined, "w:sz") ?? "");
    if (Number.isFinite(sz) && sz > 0) min = Math.min(min, sz / 2);
    else sizedText = false;
  });
  if (!anyText || !sizedText) return undefined;
  const mark = parseFloat(getPropVal(elements(getProp(pPr, "w:rPr")), "w:sz") ?? "");
  if (Number.isFinite(mark) && mark > 0) min = Math.min(min, mark / 2);
  return Number.isFinite(min) ? min : undefined;
}

const nodes: Record<string, NodeSpec> = {
  doc: { content: "block+" },

  paragraph: {
    content: "inline*",
    group: "block",
    attrs: {
      /** Children of w:pPr, or null when the paragraph has no w:pPr. */
      pPr: { default: null },
      /** Raw attributes of the w:p element (w14:paraId, w:rsidR, ...). */
      xa: { default: null },
    },
    parseDOM: [
      {
        tag: "p",
        getAttrs: (dom) => readData(dom) ?? {},
      },
      ...HEADING_TAGS.map((tag, i) => ({
        tag,
        getAttrs: (dom: HTMLElement | string) =>
          readData(dom) ?? { pPr: [{ n: "w:pStyle", a: { "w:val": `Heading${i + 1}` } }] },
      })),
      { tag: "li", getAttrs: () => ({ pPr: [{ n: "w:pStyle", a: { "w:val": "ListParagraph" } }] }) },
    ],
    toDOM(node): DOMOutputSpec {
      const pPr = node.attrs.pPr as PropList | null;
      const d = pPrCss(pPr);
      if (node.childCount === 0) {
        // An empty paragraph takes its height from the paragraph mark's run properties.
        const markRPr = elements(getProp(pPr, "w:rPr"));
        const sz = rPrCss(markRPr)["font-size"];
        if (sz) d["font-size"] = sz;
      }
      const pStyle = getPropVal(pPr, "w:pStyle");
      const out: Record<string, string> = { ...style(d), ...dataAttrs(node.attrs) };
      if (pStyle) out["data-pstyle"] = pStyle;
      if (getProp(pPr, "w:pageBreakBefore")) out.class = "essman-pbb";
      return ["p", out, 0];
    },
  },

  table: {
    content: "table_row+",
    group: "block",
    isolating: true,
    attrs: { tblPr: { default: [] }, tblGrid: { default: null }, xa: { default: null } },
    parseDOM: [{ tag: "table", getAttrs: (dom) => readData(dom) ?? {} }],
    toDOM(node): DOMOutputSpec {
      const tblPr = node.attrs.tblPr as PropList;
      const d: CssDecls = { ...tableBorderVars(getProp(tblPr, "w:tblBorders")), ...cellMarginVars(getProp(tblPr, "w:tblCellMar")) };
      const w = getProp(tblPr, "w:tblW");
      const width = tableWidth(attr(w, "w:w"), attr(w, "w:type"));
      if (width?.pt) d.width = `${width.pt}pt`;
      else if (width?.pct) d.width = `${width.pct}%`;
      const ind = getProp(tblPr, "w:tblInd");
      // --es-l / --es-r: the section's inset from the body column (see the editor's sections.ts).
      if (ind && (attr(ind, "w:type") ?? "dxa") === "dxa") d["margin-left"] = `calc(var(--es-l, 0pt) + ${twipsToPt(attr(ind, "w:w"))}pt)`;
      const jc = getPropVal(tblPr, "w:jc");
      if (jc === "center") { d["margin-left"] = "auto"; d["margin-right"] = "auto"; }
      else if (jc === "right" || jc === "end") { d["margin-left"] = "auto"; d["margin-right"] = "var(--es-r, 0pt)"; }
      if (getPropVal(tblPr, "w:tblLayout") === "fixed") d["table-layout"] = "fixed";
      const out: Record<string, string> = { class: "essman-table", ...style(d), ...dataAttrs(node.attrs) };
      const tStyle = getPropVal(tblPr, "w:tblStyle");
      if (tStyle) out["data-tstyle"] = tStyle;
      const grid = node.attrs.tblGrid as XElement | null;
      const cols = elements(grid, "w:gridCol").map((c) => ["col", { style: `width:${twipsToPt(attr(c, "w:w"))}pt` }] as DOMOutputSpec);
      return ["table", out, ["colgroup", ...cols], ["tbody", 0]];
    },
  },

  table_row: {
    content: "table_cell+",
    attrs: { trPr: { default: null }, tblPrEx: { default: null }, xa: { default: null } },
    parseDOM: [{ tag: "tr", getAttrs: (dom) => readData(dom) ?? {} }],
    toDOM(node): DOMOutputSpec {
      const trPr = node.attrs.trPr as PropList | null;
      const h = getProp(trPr, "w:trHeight");
      const d: CssDecls = {};
      if (h) d.height = `${twipsToPt(attr(h, "w:val"))}pt`;
      return ["tr", { ...style(d), ...dataAttrs(node.attrs) }, 0];
    },
  },

  table_cell: {
    content: "block+",
    isolating: true,
    attrs: { tcPr: { default: null }, xa: { default: null } },
    parseDOM: [{ tag: "td", getAttrs: (dom) => readData(dom) ?? {} }, { tag: "th", getAttrs: (dom) => readData(dom) ?? {} }],
    toDOM(node): DOMOutputSpec {
      const tcPr = node.attrs.tcPr as PropList | null;
      const d = tcPrCss(tcPr);
      const w = getProp(tcPr, "w:tcW");
      const width = tableWidth(attr(w, "w:w"), attr(w, "w:type"));
      if (width?.pt) d.width = `${width.pt}pt`;
      const out: Record<string, string> = { ...style(d), ...dataAttrs(node.attrs) };
      const span = getPropVal(tcPr, "w:gridSpan");
      if (span && span !== "1") out.colspan = span;
      return ["td", out, 0];
    },
  },

  /** Block-level content kept verbatim (content controls, body-level bookmarks, ...). */
  /**
   * A block-level content control (w:sdt) whose content is editable blocks.
   * `sdtPr` / `sdtEndPr` are the control's properties, kept verbatim.
   */
  sdt_block: {
    group: "block",
    content: "block+",
    defining: true,
    attrs: { sdtPr: { default: null }, sdtEndPr: { default: null }, xa: { default: null } },
    parseDOM: [{ tag: "div.essman-sdt", getAttrs: (dom) => readData(dom) ?? {} }],
    toDOM(node): DOMOutputSpec {
      return ["div", { class: "essman-sdt", ...dataAttrs(node.attrs) }, 0];
    },
  },

  opaque_block: {
    group: "block",
    atom: true,
    selectable: true,
    attrs: { x: {} },
    parseDOM: [{ tag: "div[data-essman]", getAttrs: (dom) => readOpaque(dom) }],
    toDOM(node): DOMOutputSpec {
      const x = node.attrs.x as XElement;
      const text = textContent(x).trim();
      return ["div", { class: `essman-opaque-block${text ? "" : " essman-invisible"}`, "data-kind": opaqueLabel(x), contenteditable: "false", ...dataAttrs(node.attrs) }, text];
    },
  },

  text: { group: "inline" },

  /**
   * w:br with attributes (page, column or clearing break). A plain line break
   * is a "\n" character and a w:tab is a "\t" character in text.
   */
  break: {
    group: "inline",
    inline: true,
    atom: true,
    attrs: { a: { default: null }, m: { default: null } },
    parseDOM: [{ tag: "br", getAttrs: (dom) => readData(dom) ?? {} }],
    toDOM(node): DOMOutputSpec {
      const type = strAttr(node.attrs.a, "w:type");
      if (type === "page" || type === "column") {
        return ["span", { class: `essman-${type}-break`, contenteditable: "false", ...dataAttrs(node.attrs) }];
      }
      return ["br", dataAttrs(node.attrs)];
    },
  },

  /**
   * Inline content kept verbatim. `para` is true for paragraph-level elements
   * (bookmarks, comment ranges, inline content controls) and false for
   * run-level ones (drawings, field characters, footnote references, symbols),
   * which are written back inside a w:r carrying the node's run formatting.
   */
  opaque_inline: {
    group: "inline",
    inline: true,
    atom: true,
    attrs: { x: {}, para: { default: false }, m: { default: null } },
    parseDOM: [{ tag: "span.essman-opaque", getAttrs: (dom) => readOpaque(dom) }],
    toDOM(node): DOMOutputSpec {
      const x = node.attrs.x as XElement;
      return ["span", { class: "essman-opaque", "data-kind": opaqueLabel(x), contenteditable: "false", ...dataAttrs(node.attrs) }, opaqueInlineText(x)];
    },
  },
};

/** Visible text for opaque inline content (best effort, editor NodeViews refine this). */
export function opaqueInlineText(x: XElement): string {
  if (!isElement(x)) return "";
  switch (x.n) {
    case "w:sym": {
      const code = parseInt(attr(x, "w:char") ?? "", 16);
      if (!Number.isFinite(code)) return "";
      // Symbol-font characters live in the F000 private-use range.
      return symbolToUnicode(attr(x, "w:font"), code) ?? String.fromCharCode(code >= 0xf000 ? code - 0xf000 : code);
    }
    case "w:noBreakHyphen": return "\u2011";
    case "w:softHyphen": return "";
    case "w:cr": return "\n";
    case "w:sdt": return textContent(child(x, "w:sdtContent") ?? x);
    case "w:smartTag":
    case "w:customXml":
    case "w:ruby":
      return elements(x)
        .filter((e) => e.n === "w:r")
        .map((r) => textContent(r))
        .join("");
    default: return "";
  }
}

const marks: Record<string, MarkSpec> = {
  /** w:fldSimple container. */
  field: {
    attrs: { a: { default: null } },
    inclusive: false,
    parseDOM: [{ tag: "span.essman-field", getAttrs: (dom) => readData(dom) ?? {} }],
    toDOM: (mark) => ["span", { class: "essman-field", title: strAttr(mark.attrs.a, "w:instr") ?? "", ...dataAttrs(mark.attrs) }, 0],
  },
  /**
   * w:hyperlink container. `href` is the resolved external target. It is
   * rendered as a live `href` only when `safeLinkTarget` allows it; a link
   * without one keeps its class and title, and is read back by `data-essman`.
   */
  link: {
    attrs: { a: { default: null }, href: { default: null } },
    inclusive: false,
    parseDOM: [
      { tag: "a[data-essman]", getAttrs: (dom) => readData(dom) ?? false },
      { tag: "a[href]", getAttrs: (dom) => readData(dom) ?? { href: (dom as HTMLElement).getAttribute("href") } },
    ],
    toDOM(mark): DOMOutputSpec {
      const anchor = strAttr(mark.attrs.a, "w:anchor");
      const rawHref = typeof mark.attrs.href === "string" ? mark.attrs.href : undefined;
      const target = rawHref ?? (anchor ? `#${anchor}` : undefined);
      const href = safeLinkTarget(target);
      // `data-essman` stays on the page, not just in the clipboard (B2): when
      // something outside the view changes an attribute on the `a` (an
      // extension, a host script), the view re-reads the element with the
      // parse rules below, and only `data-essman` still carries the `w:`
      // attributes — `href` alone does not.
      return ["a", { ...(href === undefined ? {} : { href }), title: strAttr(mark.attrs.a, "w:tooltip") ?? target ?? "", class: "essman-link", "data-essman": safeJson(mark.attrs) }, 0];
    },
  },
  /** Tracked insertion (w:ins / w:moveTo). */
  insertion: {
    attrs: { n: { default: "w:ins" }, a: { default: null } },
    inclusive: false,
    parseDOM: [{ tag: "ins", getAttrs: (dom) => readData(dom) ?? {} }],
    toDOM: (mark) => ["ins", { class: "essman-ins", title: changeTitle(mark, "Inserted"), ...dataAttrs(mark.attrs) }, 0],
  },
  /** Tracked deletion (w:del / w:moveFrom). */
  deletion: {
    attrs: { n: { default: "w:del" }, a: { default: null } },
    inclusive: false,
    parseDOM: [{ tag: "del", getAttrs: (dom) => readData(dom) ?? {} }],
    toDOM: (mark) => ["del", { class: "essman-del", title: changeTitle(mark, "Deleted"), ...dataAttrs(mark.attrs) }, 0],
  },
  /** A run's formatting: the children of w:rPr. */
  run: {
    attrs: { rPr: {} },
    parseDOM: [
      // Mark rules are tried before node rules, and atoms are spans with
      // `data-essman` too: take run data only.
      {
        tag: "span[data-essman]",
        getAttrs: (dom) => {
          const d = readData(dom);
          return d && Array.isArray(d.rPr) ? d : false;
        },
      },
      { tag: "strong", getAttrs: () => ({ rPr: [{ n: "w:b" }] }) },
      { tag: "b", getAttrs: () => ({ rPr: [{ n: "w:b" }] }) },
      { tag: "em", getAttrs: () => ({ rPr: [{ n: "w:i" }] }) },
      { tag: "i", getAttrs: () => ({ rPr: [{ n: "w:i" }] }) },
      { tag: "u", getAttrs: () => ({ rPr: [{ n: "w:u", a: { "w:val": "single" } }] }) },
      { tag: "s", getAttrs: () => ({ rPr: [{ n: "w:strike" }] }) },
      { tag: "sup", getAttrs: () => ({ rPr: [{ n: "w:vertAlign", a: { "w:val": "superscript" } }] }) },
      { tag: "sub", getAttrs: () => ({ rPr: [{ n: "w:vertAlign", a: { "w:val": "subscript" } }] }) },
    ],
    toDOM(mark): DOMOutputSpec {
      const rPr = mark.attrs.rPr as PropList;
      const out: Record<string, string> = { ...style(rPrCss(rPr)), ...dataAttrs(mark.attrs) };
      const rStyle = getPropVal(rPr, "w:rStyle");
      if (rStyle) out["data-cstyle"] = rStyle;
      return ["span", out, 0];
    },
  },
};

function changeTitle(mark: Mark, verb: string): string {
  const author = strAttr(mark.attrs.a, "w:author");
  const date = strAttr(mark.attrs.a, "w:date");
  const who = author ? ` by ${author}` : "";
  const when = date ? ` on ${date.slice(0, 10)}` : "";
  return `${verb}${who}${when}`;
}

export const schema = new Schema({ nodes, marks });

// ---------------------------------------------------------------------------
// Marks on inline atoms
//
// Collaboration (y-prosemirror) does not persist marks on non-text nodes, so
// inline atoms mirror their marks as JSON in the `m` attribute. Create atoms
// with `atom()` and use `restoreAtomMarks` / the editor's atom-marks plugin to
// re-apply them after remote changes.
// ---------------------------------------------------------------------------

export const ATOM_MARKS_ATTR = "m";

export function marksToJSON(marks: readonly Mark[]): unknown[] | null {
  return marks.length ? marks.map((m) => m.toJSON()) : null;
}

/** Create an inline atom whose marks are mirrored in its `m` attribute. */
export function atom(type: string, attrs: Record<string, unknown>, marks: readonly Mark[]): PMNode {
  return schema.nodes[type].create({ ...attrs, [ATOM_MARKS_ATTR]: marksToJSON(marks) }, null, marks);
}

export function hasAtomMarks(node: PMNode): boolean {
  return node.isInline && !node.isText && ATOM_MARKS_ATTR in node.attrs;
}

const isStrRecord = (v: unknown): v is Record<string, string> =>
  isObject(v) && Object.values(v).every((x) => typeof x === "string");

function isValidXElement(v: unknown): boolean {
  if (!isObject(v) || typeof v.n !== "string") return false;
  if ("a" in v && v.a !== undefined && !isStrRecord(v.a)) return false;
  if ("c" in v && v.c !== undefined) {
    if (!Array.isArray(v.c)) return false;
    for (const c of v.c) {
      if (typeof c !== "string" && !isValidXElement(c)) return false;
    }
  }
  return true;
}

function isValidMarkJSON(j: unknown): boolean {
  if (!isObject(j) || typeof j.type !== "string") return false;
  for (const k of Object.keys(j)) if (k !== "type" && k !== "attrs") return false;
  if (!Object.hasOwn(schema.marks, j.type)) return false;
  const specAttrs = schema.marks[j.type].spec.attrs ?? {};
  if ("attrs" in j && j.attrs !== undefined) {
    if (!isObject(j.attrs)) return false;
    for (const k of Object.keys(j.attrs)) {
      if (!Object.hasOwn(specAttrs, k)) return false;
      const v = j.attrs[k];
      if (k === "rPr" && !(Array.isArray(v) && v.every(isValidXElement))) return false;
      if (k === "a" && !(v === null || isStrRecord(v))) return false;
      if (k === "href" && !(v === null || typeof v === "string")) return false;
      if (k === "n" && typeof v !== "string") return false;
    }
  }
  try {
    schema.markFromJSON(j);
    return true;
  } catch {
    return false;
  }
}

/** True when an atom's `m` attribute has an unknown form that this version cannot parse cleanly. */
export function hasUnknownAtomMarks(node: PMNode): boolean {
  const json = node.attrs[ATOM_MARKS_ATTR];
  if (json === null || json === undefined) return false;
  if (!Array.isArray(json)) return true;
  for (const j of json) {
    if (!isValidMarkJSON(j)) return true;
  }
  return false;
}

/** The marks recorded in an atom's `m` attribute. */
export function atomMarksFromAttr(node: PMNode): Mark[] {
  const json = node.attrs[ATOM_MARKS_ATTR];
  if (!Array.isArray(json)) return [];
  const out: Mark[] = [];
  for (const j of json) {
    try {
      out.push(schema.markFromJSON(j));
    } catch {
      // Skip unknown or malformed mark entries.
    }
  }
  return out;
}

/** True when an atom's real marks match its `m` attribute. */
export function atomMarksInSync(node: PMNode): boolean {
  return safeJson(node.attrs[ATOM_MARKS_ATTR] ?? null) === safeJson(marksToJSON(node.marks));
}

/** Rebuild a document so every atom carries the marks recorded in its attribute. */
export function restoreAtomMarks(node: PMNode): PMNode {
  if (node.isText) return node;
  if (hasAtomMarks(node)) return node.mark(atomMarksFromAttr(node));
  if (node.childCount === 0) return node;
  const kids: PMNode[] = [];
  node.forEach((c) => kids.push(restoreAtomMarks(c)));
  return node.copy(Fragment.fromArray(kids));
}

export type EssmanSchema = typeof schema;

/** Convenience: the paragraph style id of a paragraph node. */
export function paragraphStyle(node: PMNode): string | undefined {
  return getPropVal(node.attrs.pPr as PropList | null, "w:pStyle");
}
