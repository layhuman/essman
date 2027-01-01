/**
 * Editing commands. All formatting is expressed as edits to OOXML property
 * lists, so what the user sees is exactly what is written to the .docx.
 */
import type { Command, EditorState, Transaction } from "prosemirror-state";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { Node as PMNode, Mark } from "prosemirror-model";
import {
  type PropList, type XElement, type ListKind,
  PPR_ORDER, RPR_ORDER, setProp, removeProp, getProp, getPropVal, onOff, el, attr, ptToTwips, ptToEmu, xmlEqual,
  NumberingTracker,
} from "@essman/ooxml";
import { schema, atom, safeLinkTarget, withPictureLayout, type AnchorFrame, type PictureLayoutChange } from "@essman/model";
import type { DocumentContext } from "@essman/docx";
import { effectiveRPr, effectivePPr, paragraphNumPr, runRPr, paragraphPPr, numIdOfStyle } from "./format.js";
import { isContentLockedAt } from "./sdt.js";

/** What commands need from the editor: rendering context and package access. */
export interface CommandHost {
  context(): DocumentContext;
  /** Create a new list definition in numbering.xml and return its numId. */
  addList(kind: ListKind): string;
  /** Store an image in the package and return its relationship id. */
  addImage(bytes: Uint8Array, ext: string): string;
  /** Usable width between the page margins, in points. */
  contentWidthPt(): number;
}

// ---------------------------------------------------------------------------
// Run formatting
// ---------------------------------------------------------------------------

type RunUpdate = (rPr: PropList, node: PMNode, paragraph: PMNode | null) => PropList;

function runMarkFor(rPr: PropList): Mark | null {
  return rPr.length ? schema.marks.run.create({ rPr }) : null;
}

function withRun(marks: readonly Mark[], rPr: PropList): readonly Mark[] {
  const m = runMarkFor(rPr);
  const rest = schema.marks.run.removeFromSet(marks);
  return m ? m.addToSet(rest) : rest;
}

/** Apply `update` to the run properties of inline content between from and to. */
export function applyRunUpdate(tr: Transaction, from: number, to: number, update: RunUpdate): Transaction {
  tr.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isInline) return true;
    const para = parent && parent.type.name === "paragraph" ? parent : null;
    const m = runMarkFor(update(runRPr(node.marks), node, para));
    if (node.isText) {
      const start = Math.max(pos, from);
      const end = Math.min(pos + node.nodeSize, to);
      if (m) tr.addMark(start, end, m);
      else tr.removeMark(start, end, schema.marks.run);
    } else if (m) tr.addNodeMark(pos, m);
    else tr.removeNodeMark(pos, schema.marks.run);
    return false;
  });
  return tr;
}

/** Apply `update` to the run properties of everything in the selection. */
export function updateRunProps(update: RunUpdate): Command {
  return (state, dispatch) => {
    const { selection } = state;
    if (selection.empty) {
      const $from = selection.$from;
      const marks = state.storedMarks ?? $from.marks();
      const probe = schema.text(" ", marks);
      const next = update(runRPr(marks), probe, $from.parent.type.name === "paragraph" ? $from.parent : null);
      dispatch?.(state.tr.setStoredMarks(withRun(marks, next)));
      return true;
    }
    if (!dispatch) return true;
    const tr = state.tr;
    for (const range of selection.ranges) applyRunUpdate(tr, range.$from.pos, range.$to.pos, update);
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** Inline nodes in the selection with their paragraphs (or the cursor position). */
function selectedRuns(state: EditorState): { node: PMNode; marks: readonly Mark[]; para: PMNode | null }[] {
  const { selection } = state;
  if (selection.empty) {
    const $from = selection.$from;
    const para = $from.parent.type.name === "paragraph" ? $from.parent : null;
    const marks = state.storedMarks ?? $from.marks();
    return [{ node: schema.text(" ", marks), marks, para }];
  }
  const out: { node: PMNode; marks: readonly Mark[]; para: PMNode | null }[] = [];
  state.doc.nodesBetween(selection.from, selection.to, (node, _pos, parent) => {
    if (!node.isInline) return true;
    if (node.isText && /^\s*$/.test(node.text!)) return false;
    out.push({ node, marks: node.marks, para: parent?.type.name === "paragraph" ? parent : null });
    return false;
  });
  return out;
}

const COMPLEX_SCRIPT_TWIN: Record<string, string> = { "w:b": "w:bCs", "w:i": "w:iCs" };

/**
 * Toggle an on/off run property (bold, italic, strike, caps...). Turning it
 * off where a style turns it on writes `w:val="0"`, as Word does.
 */
export function toggleRunFlag(host: CommandHost, name: string): Command {
  return (state, dispatch) => {
    const ctx = host.context();
    const runs = selectedRuns(state);
    const active = runs.length > 0 && runs.every((r) => onOff(effectiveRPr(ctx, r.para, r.marks), name) === true);
    return updateRunProps((rPr, node, para) => {
      let next = rPr;
      for (const n of [name, COMPLEX_SCRIPT_TWIN[name]].filter(Boolean) as string[]) {
        next = removeProp(next, n);
        const inherited = onOff(effectiveRPr(ctx, para, withRun(node.marks, next)), n) === true;
        if (active && inherited) next = setProp(next, el(n, { "w:val": "0" }), RPR_ORDER);
        else if (!active && !inherited) next = setProp(next, el(n), RPR_ORDER);
      }
      return next;
    })(state, dispatch);
  };
}

export function toggleUnderline(host: CommandHost): Command {
  return (state, dispatch) => {
    const ctx = host.context();
    const runs = selectedRuns(state);
    const isOn = (rPr: PropList) => {
      const u = getProp(rPr, "w:u");
      return !!u && attr(u, "w:val") !== "none";
    };
    const active = runs.length > 0 && runs.every((r) => isOn(effectiveRPr(ctx, r.para, r.marks)));
    return updateRunProps((rPr) =>
      active ? setProp(removeProp(rPr, "w:u"), el("w:u", { "w:val": "none" }), RPR_ORDER) : setProp(rPr, el("w:u", { "w:val": "single" }), RPR_ORDER),
    )(state, dispatch);
  };
}

export function toggleVertAlign(host: CommandHost, value: "superscript" | "subscript"): Command {
  return (state, dispatch) => {
    const ctx = host.context();
    const runs = selectedRuns(state);
    const active = runs.length > 0 && runs.every((r) => getPropVal(effectiveRPr(ctx, r.para, r.marks), "w:vertAlign") === value);
    return updateRunProps((rPr) =>
      active ? removeProp(rPr, "w:vertAlign") : setProp(rPr, el("w:vertAlign", { "w:val": value }), RPR_ORDER),
    )(state, dispatch);
  };
}

export const setFontFamily = (font: string | null): Command =>
  updateRunProps((rPr) =>
    font
      ? setProp(rPr, el("w:rFonts", { "w:ascii": font, "w:hAnsi": font, "w:eastAsia": font, "w:cs": font }), RPR_ORDER)
      : removeProp(rPr, "w:rFonts"),
  );

export const setFontSize = (pt: number | null): Command =>
  updateRunProps((rPr) => {
    if (pt === null) return removeProp(removeProp(rPr, "w:sz"), "w:szCs");
    const v = String(Math.round(pt * 2));
    return setProp(setProp(rPr, el("w:sz", { "w:val": v }), RPR_ORDER), el("w:szCs", { "w:val": v }), RPR_ORDER);
  });

/** Text color as RRGGBB hex (no #), or null for automatic. */
export const setColor = (hex: string | null): Command =>
  updateRunProps((rPr) => (hex ? setProp(rPr, el("w:color", { "w:val": hex.replace("#", "").toUpperCase() }), RPR_ORDER) : removeProp(rPr, "w:color")));

/** Highlight using Word's named highlight colors (yellow, green, cyan...), or null. */
export const setHighlight = (name: string | null): Command =>
  updateRunProps((rPr) => (name ? setProp(rPr, el("w:highlight", { "w:val": name }), RPR_ORDER) : removeProp(rPr, "w:highlight")));

/** Remove direct character formatting but keep the character style. */
export const clearRunFormatting: Command = updateRunProps((rPr) => rPr.filter((p) => p.n === "w:rStyle"));

// ---------------------------------------------------------------------------
// Paragraph formatting
// ---------------------------------------------------------------------------

type ParaUpdate = (pPr: PropList, node: PMNode) => PropList;

function selectedParagraphs(state: EditorState): { node: PMNode; pos: number }[] {
  const out: { node: PMNode; pos: number }[] = [];
  const { from, to } = state.selection;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "paragraph") {
      out.push({ node, pos });
      return false;
    }
    return true;
  });
  return out;
}

export function updateParagraphProps(update: ParaUpdate): Command {
  return (state, dispatch) => {
    const paras = selectedParagraphs(state);
    if (!paras.length) return false;
    if (dispatch) {
      const tr = state.tr;
      for (const { node, pos } of paras) {
        const before = node.attrs.pPr as PropList | null;
        const next = update(before ?? [], node);
        tr.setNodeMarkup(pos, null, { ...node.attrs, pPr: next.length || before ? next : null });
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export const setAlignment = (jc: "left" | "center" | "right" | "both"): Command =>
  updateParagraphProps((pPr) => setProp(pPr, el("w:jc", { "w:val": jc }), PPR_ORDER));

export function setParagraphStyle(host: CommandHost, styleId: string): Command {
  return updateParagraphProps((pPr) => {
    const def = host.context().styles.defaultParagraphStyle;
    return styleId === def ? removeProp(pPr, "w:pStyle") : setProp(pPr, el("w:pStyle", { "w:val": styleId }), PPR_ORDER);
  });
}

/** Line spacing as a multiple of single spacing (1, 1.15, 1.5, 2...). */
export const setLineSpacing = (multiple: number): Command =>
  updateParagraphProps((pPr) => {
    const prev = getProp(pPr, "w:spacing");
    return setProp(pPr, el("w:spacing", { ...prev?.a, "w:line": String(Math.round(multiple * 240)), "w:lineRule": "auto" }), PPR_ORDER);
  });

/** Indent / outdent a non-list paragraph by half an inch. */
export function shiftIndent(host: CommandHost, direction: 1 | -1): Command {
  return updateParagraphProps((pPr, node) => {
    const ctx = host.context();
    const ind = getProp(effectivePPr(ctx, node), "w:ind");
    const left = parseInt(attr(ind, "w:left") ?? attr(ind, "w:start") ?? "0", 10) || 0;
    const nextLeft = Math.max(0, left + direction * 720);
    const prev = getProp(pPr, "w:ind");
    const a: Record<string, string> = { ...prev?.a, "w:left": String(nextLeft) };
    delete a["w:start"];
    return setProp(pPr, el("w:ind", a), PPR_ORDER);
  });
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

function numPrEl(numId: string, ilvl: number): XElement {
  return el("w:numPr", null, [el("w:ilvl", { "w:val": String(ilvl) }), el("w:numId", { "w:val": numId })]);
}

function listKindOf(ctx: DocumentContext, numId: string, ilvl: number): "bullet" | "number" {
  const t = new NumberingTracker(ctx.numbering, (s) => numIdOfStyle(ctx, s));
  return t.levelDef(numId, ilvl)?.numFmt === "bullet" ? "bullet" : "number";
}

/** Which kind of list the selection is in, if any. */
export function activeList(state: EditorState, ctx: DocumentContext): "bullet" | "number" | null {
  const paras = selectedParagraphs(state);
  if (!paras.length) return null;
  let kind: "bullet" | "number" | null = null;
  for (const { node } of paras) {
    const np = paragraphNumPr(ctx, node);
    if (!np) return null;
    const k = listKindOf(ctx, np.numId, np.ilvl);
    if (kind && k !== kind) return null;
    kind = k;
  }
  return kind;
}

export function toggleList(host: CommandHost, kind: ListKind): Command {
  return (state, dispatch) => {
    const ctx = host.context();
    const paras = selectedParagraphs(state);
    if (!paras.length) return false;
    const want = kind === "bullet" ? "bullet" : "number";
    if (activeList(state, ctx) === want) {
      return updateParagraphProps((pPr) => {
        let next = removeProp(pPr, "w:numPr");
        if (getPropVal(next, "w:pStyle") === "ListParagraph") next = removeProp(next, "w:pStyle");
        return next;
      })(state, dispatch);
    }
    if (!dispatch) return true;
    // Continue the list just above when it is the same kind.
    const $start = state.doc.resolve(paras[0].pos);
    const prevPara = $start.index() > 0 ? $start.parent.child($start.index() - 1) : null;
    const prevNum = prevPara?.type.name === "paragraph" ? paragraphNumPr(ctx, prevPara) : null;
    const numId = prevNum && listKindOf(ctx, prevNum.numId, prevNum.ilvl) === want ? prevNum.numId : host.addList(kind);
    const hasListStyle = ctx.styles.styles.has("ListParagraph");
    const def = ctx.styles.defaultParagraphStyle;
    return updateParagraphProps((pPr) => {
      let next = setProp(removeProp(pPr, "w:ind"), numPrEl(numId, 0), PPR_ORDER);
      const style = getPropVal(next, "w:pStyle");
      if (hasListStyle && (!style || style === def)) next = setProp(next, el("w:pStyle", { "w:val": "ListParagraph" }), PPR_ORDER);
      return next;
    })(state, dispatch);
  };
}

/** Change the list level of list paragraphs. Returns false outside lists. */
export function changeListLevel(host: CommandHost, delta: 1 | -1): Command {
  return (state, dispatch) => {
    const ctx = host.context();
    const paras = selectedParagraphs(state);
    if (!paras.length || !paras.every(({ node }) => paragraphNumPr(ctx, node))) return false;
    return updateParagraphProps((pPr, node) => {
      const np = paragraphNumPr(ctx, node)!;
      return setProp(pPr, numPrEl(np.numId, Math.min(8, Math.max(0, np.ilvl + delta))), PPR_ORDER);
    })(state, dispatch);
  };
}

// ---------------------------------------------------------------------------
// Structure: Enter, Backspace, breaks
// ---------------------------------------------------------------------------

/**
 * Enter. Splits the paragraph like Word: the new paragraph keeps the
 * formatting, switches to the style's "next" style at the end of a paragraph,
 * and Enter on an empty list item ends the list.
 */
export function splitParagraph(host: CommandHost): Command {
  return (state, dispatch) => {
    const { $from } = state.selection;
    const para = $from.parent;
    if (para.type.name !== "paragraph") return false;
    const pPr = paragraphPPr(para);
    if (para.content.size === 0 && getProp(pPr, "w:numPr") && state.selection.empty) {
      return updateParagraphProps((p) => endList(p))(state, dispatch);
    }
    if (!dispatch) return true;
    const ctx = host.context();
    const tr = state.tr;
    if (!state.selection.empty) tr.deleteSelection();
    const $pos = tr.selection.$from;
    const p = $pos.parent;
    let nextPPr = removeProp(paragraphPPr(p), "w:sectPr");
    if ($pos.parentOffset === p.content.size) {
      const styleId = getPropVal(nextPPr, "w:pStyle") ?? ctx.styles.defaultParagraphStyle;
      const style = styleId ? ctx.styles.styles.get(styleId) : undefined;
      if (style?.next && style.next !== style.id) {
        nextPPr = style.next === ctx.styles.defaultParagraphStyle
          ? removeProp(nextPPr, "w:pStyle")
          : setProp(nextPPr, el("w:pStyle", { "w:val": style.next }), PPR_ORDER);
      }
    }
    const marks = state.storedMarks ?? ($pos.parentOffset ? $pos.marks() : null);
    tr.split($pos.pos, 1, [{ type: schema.nodes.paragraph, attrs: { pPr: p.attrs.pPr === null && !nextPPr.length ? null : nextPPr, xa: null } }]);
    if (marks) tr.ensureMarks(marks.filter((m) => m.type.name === "run"));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** Remove numbering; a paragraph that was only "List Paragraph" goes back to the default style. */
function endList(pPr: PropList): PropList {
  const next = removeProp(pPr, "w:numPr");
  return getPropVal(next, "w:pStyle") === "ListParagraph" ? removeProp(next, "w:pStyle") : next;
}

/** Backspace at the start of a list item removes the numbering first, like Word. */
export const backspaceList: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0 || $from.parent.type.name !== "paragraph") return false;
  if (!getProp(paragraphPPr($from.parent), "w:numPr")) return false;
  return updateParagraphProps((p) => removeProp(p, "w:numPr"))(state, dispatch);
};

/** Shift+Enter: a line break inside the paragraph. */
export const insertLineBreak: Command = (state, dispatch) => {
  const marks = state.storedMarks ?? state.selection.$from.marks();
  dispatch?.(state.tr.replaceSelectionWith(schema.text("\n", marks), true).scrollIntoView());
  return true;
};

export const insertTab: Command = (state, dispatch) => {
  const marks = state.storedMarks ?? state.selection.$from.marks();
  dispatch?.(state.tr.replaceSelectionWith(schema.text("\t", marks), true).scrollIntoView());
  return true;
};

export const insertPageBreak: Command = (state, dispatch) => {
  const marks = state.storedMarks ?? state.selection.$from.marks();
  dispatch?.(state.tr.replaceSelectionWith(atom("break", { a: { "w:type": "page" } }, marks), false).scrollIntoView());
  return true;
};

/**
 * Insert a field (w:fldSimple) such as "PAGE" or "NUMPAGES", showing
 * `result` until it is updated (headers and footers fill page numbers in).
 */
export function insertField(instr: string, result = "1"): Command {
  return (state, dispatch) => {
    if (!result) return false;
    const marks = state.storedMarks ?? state.selection.$from.marks();
    const field = state.schema.marks.field.create({ a: { "w:instr": ` ${instr.trim()} ` } });
    dispatch?.(state.tr.replaceSelectionWith(state.schema.text(result, field.addToSet(marks)), false).scrollIntoView());
    return true;
  };
}

// ---------------------------------------------------------------------------
// Tables, images, links
// ---------------------------------------------------------------------------

export function insertTable(host: CommandHost, rows: number, cols: number): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const ctx = host.context();
    const colTw = Math.floor(ptToTwips(host.contentWidthPt()) / cols);
    const tblPr: PropList = [
      ...(ctx.styles.styles.has("TableGrid") ? [el("w:tblStyle", { "w:val": "TableGrid" })] : []),
      el("w:tblW", { "w:w": "0", "w:type": "auto" }),
      ...(ctx.styles.styles.has("TableGrid") ? [] : [
        el("w:tblBorders", null, ["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => el(`w:${s}`, { "w:val": "single", "w:sz": "4", "w:space": "0", "w:color": "auto" }))),
      ]),
      el("w:tblLook", { "w:val": "04A0", "w:firstRow": "1", "w:lastRow": "0", "w:firstColumn": "1", "w:lastColumn": "0", "w:noHBand": "0", "w:noVBand": "1" }),
    ];
    const grid = el("w:tblGrid", null, Array.from({ length: cols }, () => el("w:gridCol", { "w:w": String(colTw) })));
    const cell = () => schema.nodes.table_cell.create({ tcPr: [el("w:tcW", { "w:w": String(colTw), "w:type": "dxa" })] }, schema.nodes.paragraph.create());
    const table = schema.nodes.table.create(
      { tblPr, tblGrid: grid },
      Array.from({ length: rows }, () => schema.nodes.table_row.create(null, Array.from({ length: cols }, cell))),
    );
    const tr = state.tr.replaceSelectionWith(table);
    // Place the cursor in the first cell.
    const inserted = tr.mapping.map(state.selection.from, -1);
    const $p = tr.doc.resolve(Math.min(inserted + 4, tr.doc.content.size));
    tr.setSelection(TextSelection.near($p));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

let drawingId = Math.floor(Math.random() * 1e6) + 1000;

/** Insert an inline picture. Size defaults to the image's pixels at 96 dpi, fitted to the page. */
export function insertImage(host: CommandHost, bytes: Uint8Array, ext: string, widthPx: number, heightPx: number, description = ""): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const rId = host.addImage(bytes, ext);
    let w = widthPx * 0.75;
    let h = heightPx * 0.75;
    const max = host.contentWidthPt();
    if (w > max) {
      h = (h * max) / w;
      w = max;
    }
    const cx = String(ptToEmu(w));
    const cy = String(ptToEmu(h));
    const id = String(drawingId++);
    const x = el("w:drawing", null, [
      el("wp:inline", { distT: "0", distB: "0", distL: "0", distR: "0" }, [
        el("wp:extent", { cx, cy }),
        el("wp:effectExtent", { l: "0", t: "0", r: "0", b: "0" }),
        el("wp:docPr", { id, name: `Picture ${id}`, descr: description || undefined }),
        el("wp:cNvGraphicFramePr", null, [el("a:graphicFrameLocks", { "xmlns:a": "http://schemas.openxmlformats.org/drawingml/2006/main", noChangeAspect: "1" })]),
        el("a:graphic", { "xmlns:a": "http://schemas.openxmlformats.org/drawingml/2006/main" }, [
          el("a:graphicData", { uri: "http://schemas.openxmlformats.org/drawingml/2006/picture" }, [
            el("pic:pic", { "xmlns:pic": "http://schemas.openxmlformats.org/drawingml/2006/picture" }, [
              el("pic:nvPicPr", null, [el("pic:cNvPr", { id: "0", name: `image.${ext}` }), el("pic:cNvPicPr")]),
              el("pic:blipFill", null, [el("a:blip", { "r:embed": rId }), el("a:stretch", null, [el("a:fillRect")])]),
              el("pic:spPr", null, [
                el("a:xfrm", null, [el("a:off", { x: "0", y: "0" }), el("a:ext", { cx, cy })]),
                el("a:prstGeom", { prst: "rect" }, [el("a:avLst")]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);
    const marks = state.storedMarks ?? state.selection.$from.marks();
    dispatch(state.tr.replaceSelectionWith(atom("opaque_inline", { x, para: false }, marks), false).scrollIntoView());
    return true;
  };
}

/**
 * Change how the selected picture is placed (in line, behind or in front of
 * text), its alignment, or whether it fills the page width. Refuses anything
 * other than a plain picture drawing, or a locked content control.
 */
export function setPictureLayout(change: PictureLayoutChange, frame: AnchorFrame): Command {
  return (state, dispatch) => {
    const sel = state.selection;
    if (!(sel instanceof NodeSelection) || sel.node.type.name !== "opaque_inline" || sel.node.attrs.para !== false) {
      return false;
    }
    if (isContentLockedAt(state.doc, sel.from)) return false;
    const prev = sel.node.attrs.x as XElement;
    const next = withPictureLayout(prev, change, frame);
    if (!next) return false;
    if (xmlEqual(prev, next)) return true;
    dispatch?.(state.tr.setNodeAttribute(sel.from, "x", next).scrollIntoView());
    return true;
  };
}

/**
 * Add, change or (with null) remove a hyperlink on the selection. A target
 * that may not be live (`safeLinkTarget`) is refused: `false`, nothing changed.
 */
export function setLink(host: CommandHost, href: string | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    const linkType = schema.marks.link;
    if (href === null) {
      if (!dispatch) return true;
      let start = from;
      let end = to;
      if (empty) {
        // Remove the whole link around the cursor.
        const $p = state.selection.$from;
        const m = $p.marks().find((x) => x.type === linkType) ?? $p.nodeAfter?.marks.find((x) => x.type === linkType);
        if (!m) return false;
        const parentStart = $p.start();
        let s = $p.parentOffset;
        let e = $p.parentOffset;
        const para = $p.parent;
        para.forEach((n, off) => {
          if (m.isInSet(n.marks) && off <= $p.parentOffset && off + n.nodeSize >= $p.parentOffset) {
            s = Math.min(s, off);
            e = Math.max(e, off + n.nodeSize);
          }
        });
        start = parentStart + s;
        end = parentStart + e;
      }
      const tr = state.tr.removeMark(start, end, linkType);
      dispatch(tr);
      return true;
    }
    if (safeLinkTarget(href) === undefined) return false;
    if (!dispatch) return true;
    const ctx = host.context();
    const mark = linkType.create({ href, a: { "w:history": "1" } });
    const tr = state.tr;
    if (empty) {
      const marks = state.storedMarks ?? state.selection.$from.marks();
      let rMarks = marks;
      if (ctx.styles.styles.has("Hyperlink")) rMarks = withRun(marks, setProp(runRPr(marks), el("w:rStyle", { "w:val": "Hyperlink" }), RPR_ORDER));
      tr.insert(from, schema.text(href, mark.addToSet(rMarks)));
    } else {
      tr.addMark(from, to, mark);
      if (ctx.styles.styles.has("Hyperlink")) {
        applyRunUpdate(tr, from, to, (rPr) => setProp(rPr, el("w:rStyle", { "w:val": "Hyperlink" }), RPR_ORDER));
      }
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}

