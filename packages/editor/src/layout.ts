/**
 * Layout decorations computed from the whole document:
 *  - list labels ("1.1", "(a)", "•") from numbering.xml,
 *  - numbering indentation for list paragraphs without direct indents,
 *  - row spans for vertically merged table cells.
 */
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { NumberingTracker, getProp, getPropVal, attr, twipsToPt, elements, onOff, type PropList } from "@essman/ooxml";
import { rPrCss, cssText, indCss, strutSizePt, noteReference, anchorPlacement } from "@essman/model";
import type { XElement } from "@essman/ooxml";
import { noteLabels } from "./notes.js";
import type { DocumentContext } from "@essman/docx";
import { paragraphNumPr, numIdOfStyle, paragraphPPr, effectivePPr, paragraphTabStops } from "./format.js";
import { TAB_DATA_ATTR, type TabData } from "./tabs.js";
import { documentSections, columnFrame, bodyBlocks, endsSectionOnly, anchorFrameOf } from "./sections.js";
import { sectionGeometry } from "./stylesheet.js";

export const layoutKey = new PluginKey<DecorationSet>("essman-layout");

/** Dispatch a transaction with this meta to recompute after styles/numbering change. */
export const REFRESH_LAYOUT = "essman-refresh-layout";

export function layoutPlugin(getContext: () => DocumentContext): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: layoutKey,
    state: {
      init: (_, state) => computeDecorations(state.doc, getContext()),
      apply(tr, old, _oldState, newState) {
        if (!tr.docChanged && !tr.getMeta(REFRESH_LAYOUT)) return old;
        return computeDecorations(newState.doc, getContext());
      },
    },
    props: {
      decorations(state: EditorState) {
        return layoutKey.getState(state);
      },
    },

  });
}

export function computeDecorations(doc: PMNode, ctx: DocumentContext): DecorationSet {
  const decos: Decoration[] = [];
  const tracker = new NumberingTracker(ctx.numbering, (styleId) => numIdOfStyle(ctx, styleId));
  const notes = noteLabels(doc, ctx);
  // The chain of blocks around the paragraph being decorated, for neighbours across a control's edge.
  const ancestors: { node: PMNode; index: number }[] = [];

  doc.descendants((node, pos, parent, index) => {
    while (ancestors.length && ancestors[ancestors.length - 1].node !== parent) ancestors.pop();
    if (node.type.name === "paragraph") {
      numberParagraph(node, pos, ctx, tracker, decos);
      contextualSpacing(node, pos, parent, index, ancestors, doc, ctx, decos);
      tabParagraph(node, pos, ctx, decos);
      // Note references show their number (computed in document order).
      node.forEach((child, offset) => {
        const ref = child.type.name === "opaque_inline" ? noteReference(child.attrs.x as XElement) : null;
        if (!ref) return;
        const label = (ref.kind === "footnote" ? notes.footnotes : notes.endnotes).get(ref.id) ?? "";
        const at = pos + 1 + offset;
        decos.push(Decoration.node(at, at + child.nodeSize, { "data-note": label }));
      });
      // An empty paragraph's size is its mark's, as in the schema's toDOM, which does not run again when
      // only the content changes. State it here: removing a decoration removes the property by name,
      // the one toDOM set too.
      const strut = node.childCount ? strutSizePt(node) : undefined;
      const size = node.childCount ? strut && `${strut}pt` : rPrCss(elements(getProp(paragraphPPr(node), "w:rPr")))["font-size"];
      if (size) decos.push(Decoration.node(pos, pos + node.nodeSize, { style: `font-size:${size}` }));
      ancestors.push({ node, index });
      return false;
    }
    if (node.type.name === "table") {
      mergeCells(node, pos, decos);
    }
    ancestors.push({ node, index });
    return true;
  });
  // Sections of different widths or margins: inset each block to its section's text column.
  // The blocks inside a content control carry the insets; the control itself never
  // (custom properties are inherited, so the same values may be set again deeper).
  const sections = documentSections(doc, ctx.sectPr);
  const frame = columnFrame(sections);
  // Floating pictures are placed against their own section's column and page.
  const anchorFrames = sections.map((s) => anchorFrameOf(sectionGeometry(s)));
  for (const b of bodyBlocks(doc)) {
    const ins = frame.insets[b.section];
    if (frame.varies && ins && (ins.left > 0.01 || ins.right > 0.01)) decos.push(Decoration.node(b.pos, b.pos + b.node.nodeSize, { style: `--es-l:${ins.left.toFixed(2)}pt;--es-r:${ins.right.toFixed(2)}pt` }));
    b.node.descendants((n, rel) => {
      if (n.type.name !== "opaque_inline" || !anchorPlacement(n.attrs.x as XElement)) return;
      const at = b.pos + 1 + rel;
      // The frame's flat numbers are the spec, so an unchanged one redraws nothing.
      decos.push(Decoration.node(at, at + n.nodeSize, {}, { ...anchorFrames[b.section] }));
    });
  }
  return DecorationSet.create(doc, decos);
}

/**
 * w:contextualSpacing ("don't add space between paragraphs of the same
 * style"): a paragraph drops its space before when the previous paragraph has
 * the same style, and its space after when the next one does. At the edge of
 * a content control the neighbour is the paragraph across the edge, as in
 * Word.
 */
function contextualSpacing(p: PMNode, pos: number, parent: PMNode | null, index: number, ancestors: { node: PMNode; index: number }[], doc: PMNode, ctx: DocumentContext, decos: Decoration[]) {
  if (!parent || onOff(effectivePPr(ctx, p), "w:contextualSpacing") !== true) return;
  const styleOf = (n: PMNode) => getPropVal(paragraphPPr(n), "w:pStyle") ?? ctx.styles.defaultParagraphStyle;
  const mine = styleOf(p);
  /** The first (dir 1) or last (dir -1) block in flow, through controls. */
  const edgeBlock = (n: PMNode | null, towards: -1 | 1): PMNode | null => (n && n.type.name === "sdt_block" ? edgeBlock(towards < 0 ? n.lastChild : n.firstChild, towards) : n);
  /** The block beside p in flow, stepping out of controls at their edges. */
  const neighbour = (dir: -1 | 1): PMNode | null => {
    // The stack holds p's strict ancestors in order, the document itself excepted.
    let d = ancestors.length;
    let par = parent;
    let i = index;
    for (;;) {
      const j = i + dir;
      if (j >= 0 && j < par.childCount) {
        const beside = par.child(j);
        // A control between two paragraphs is transparent: its edge block is the neighbour.
        return beside.type.name === "sdt_block" ? edgeBlock(dir < 0 ? beside.lastChild : beside.firstChild, dir) : beside;
      }
      if (par.type.name !== "sdt_block" || d === 0) return null;
      i = ancestors[d - 1].index;
      d--;
      par = d > 0 ? ancestors[d - 1].node : doc;
    }
  };
  const prev = neighbour(-1);
  const next = neighbour(1);
  // Classes, not inline style: ProseMirror would remove the paragraph's own padding with the decoration.
  const classes: string[] = [];
  if (prev?.type.name === "paragraph" && styleOf(prev) === mine) classes.push("essman-no-before");
  if (next?.type.name === "paragraph" && styleOf(next) === mine) classes.push("essman-no-after");
  if (classes.length) decos.push(Decoration.node(pos, pos + p.nodeSize, { class: classes.join(" ") }));
}

/** Wrap each "\t" so fitTabs can size it, and record the paragraph's tab stops. */
function tabParagraph(p: PMNode, pos: number, ctx: DocumentContext, decos: Decoration[]) {
  let hasTab = false;
  p.forEach((child, offset) => {
    if (!child.isText || !child.text!.includes("\t")) return;
    const text = child.text!;
    for (let i = text.indexOf("\t"); i >= 0; i = text.indexOf("\t", i + 1)) {
      const at = pos + 1 + offset + i;
      decos.push(Decoration.inline(at, at + 1, { class: "essman-tab", "data-tab": String(at) }));
      hasTab = true;
    }
  });
  if (!hasTab) return;
  const ind = getProp(effectivePPr(ctx, p), "w:ind");
  const hanging = attr(ind, "w:hanging");
  const data: TabData = {
    stops: paragraphTabStops(ctx, p),
    defaultStop: ctx.defaultTabStopPt,
    hangingStop: hanging && hanging !== "0" ? twipsToPt(attr(ind, "w:left") ?? attr(ind, "w:start") ?? "0") : undefined,
  };
  decos.push(Decoration.node(pos, pos + p.nodeSize, { [TAB_DATA_ATTR]: JSON.stringify(data) }));
}

function numberParagraph(p: PMNode, pos: number, ctx: DocumentContext, tracker: NumberingTracker, decos: Decoration[]) {
  const numPr = paragraphNumPr(ctx, p);
  // An empty section-break paragraph shows no number and does not count (as in Word).
  if (!numPr || endsSectionOnly(p)) return;
  const label = tracker.next(numPr.numId, numPr.ilvl);
  if (!label) return;
  const lvl = label.level;

  // Indentation from the numbering level applies unless the paragraph sets its own.
  const pPr = paragraphPPr(p);
  const lvlInd = getProp(lvl.pPr, "w:ind");
  const directInd = getProp(pPr, "w:ind");
  if (lvlInd && !directInd) {
    const css = cssText(indCss(lvlInd));
    if (css) decos.push(Decoration.node(pos, pos + p.nodeSize, { style: css }));
  }
  const ind = directInd ?? lvlInd ?? getProp(effectivePPr(ctx, p), "w:ind");
  const hanging = twipsToPt(attr(ind, "w:hanging") ?? "0");
  const left = twipsToPt(attr(ind, "w:left") ?? attr(ind, "w:start") ?? "0");
  const tabStops = elements(getProp(effectivePPr(ctx, p), "w:tabs"))
    .filter((t) => attr(t, "w:val") !== "clear")
    .map((t) => twipsToPt(attr(t, "w:pos")));

  const markRPr = (getProp(pPr, "w:rPr")?.c ?? []).filter((c): c is PropList[number] => typeof c !== "string");
  const labelCss: Record<string, string> = { ...rPrCss(markRPr), ...rPrCss(lvl.rPr) };
  // Bullets in Symbol/Wingdings are mapped to Unicode; don't use the symbol font.
  if (lvl.numFmt === "bullet") delete labelCss["font-family"];
  delete labelCss["text-decoration-line"];
  if (lvl.suff === "tab") labelCss["min-width"] = `${hanging > 0 ? hanging : ctx.defaultTabStopPt}pt`;
  if (lvl.lvlJc === "right") labelCss["text-align"] = "right";
  const text = label.text + (lvl.suff === "space" ? " " : "");
  const key = `num:${text}:${cssText(labelCss)}:${left}:${hanging}:${tabStops.join(",")}`;
  decos.push(
    Decoration.widget(
      pos + 1,
      () => {
        const span = document.createElement("span");
        span.className = "essman-num";
        span.setAttribute("contenteditable", "false");
        span.style.cssText = cssText(labelCss);
        span.textContent = text;
        if (lvl.suff === "tab") {
          span.dataset.suff = "tab";
          span.dataset.stops = [hanging > 0 ? left : NaN, ...tabStops].filter((v) => !Number.isNaN(v)).join(",");
          span.dataset.deftab = String(ctx.defaultTabStopPt);
        }
        return span;
      },
      { side: -1, key, ignoreSelection: true },
    ),
  );
}

/** Vertical merges in `table`: row spans for restart cells and hidden continuation cells. */
export function tableVerticalMerges(table: PMNode): { row: number; cell: number; pos: number; node: PMNode; span?: number; cont?: boolean }[] {
  const rows: { col: number; cell: number; pos: number; node: PMNode; vMerge?: string }[][] = [];
  table.forEach((row, rowOffset) => {
    const cells: { col: number; cell: number; pos: number; node: PMNode; vMerge?: string }[] = [];
    let col = 0;
    const rowPos = 1 + rowOffset;
    let idx = 0;
    row.forEach((cell, cellOffset) => {
      const tcPr = cell.attrs.tcPr as PropList | null;
      const vm = getProp(tcPr, "w:vMerge");
      cells.push({ col, cell: idx++, pos: rowPos + 1 + cellOffset, node: cell, vMerge: vm ? attr(vm, "w:val") ?? "continue" : undefined });
      col += parseInt(getPropVal(tcPr, "w:gridSpan") ?? "1", 10) || 1;
    });
    rows.push(cells);
  });
  const out: { row: number; cell: number; pos: number; node: PMNode; span?: number; cont?: boolean }[] = [];
  for (let r = 0; r < rows.length; r++) {
    for (const cell of rows[r]) {
      if (cell.vMerge !== "restart") continue;
      let span = 1;
      for (let k = r + 1; k < rows.length; k++) {
        const below = rows[k].find((c) => c.col === cell.col);
        if (!below || below.vMerge !== "continue") break;
        span++;
        out.push({ row: k, cell: below.cell, pos: below.pos, node: below.node, cont: true });
      }
      if (span > 1) out.push({ row: r, cell: cell.cell, pos: cell.pos, node: cell.node, span });
    }
  }
  return out;
}

/** Translate w:vMerge restart/continue into rowspan + hidden continuation cells. */
function mergeCells(table: PMNode, tablePos: number, decos: Decoration[]) {
  for (const m of tableVerticalMerges(table)) {
    const pos = tablePos + m.pos;
    if (m.cont) decos.push(Decoration.node(pos, pos + m.node.nodeSize, { class: "essman-vmerge-cont" }));
    else if (m.span) decos.push(Decoration.node(pos, pos + m.node.nodeSize, { rowspan: String(m.span) }));
  }
}

/**
 * Widen each list label so the text after it starts at the next tab stop, as
 * Word does: the hanging indent, then custom stops, then default stops.
 * Reads are batched after writes to cause a single reflow.
 */
export function fitLabels(root: HTMLElement) {
  const labels = [...root.querySelectorAll<HTMLElement>('.essman-num[data-suff="tab"]')];
  if (!labels.length || typeof root.getBoundingClientRect !== "function") return;
  for (const l of labels) {
    l.style.minWidth = "0";
    l.style.width = "auto";
  }
  const measured = labels.map((l) => {
    const p = l.parentElement!;
    const pr = p.getBoundingClientRect();
    const lr = l.getBoundingClientRect();
    const scale = p.offsetWidth ? pr.width / p.offsetWidth : 1;
    const pxPerPt = (96 / 72) * scale;
    return { start: (lr.left - pr.left) / pxPerPt, width: lr.width / pxPerPt };
  });
  labels.forEach((l, i) => {
    const { start, width } = measured[i];
    if (!Number.isFinite(start) || (width === 0 && start === 0)) return;
    const end = start + width;
    const stops = (l.dataset.stops ?? "").split(",").filter(Boolean).map(Number);
    const def = Number(l.dataset.deftab) || 36;
    let next = stops.filter((s) => s > end + 0.5).sort((a, b) => a - b)[0];
    if (next === undefined) next = (Math.floor(end / def) + 1) * def;
    l.style.width = `${Math.max(width, next - start)}pt`;
  });
}
