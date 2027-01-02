/**
 * Pagination: Word's print layout on top of a single contenteditable.
 *
 * After the browser lays out the document, we measure it and insert spacer
 * widgets where pages break: between blocks, inside paragraphs at the start
 * of a line, and between table rows. A spacer's height covers the rest of
 * the page, the bottom margin, the gap between pages, and the next page's top
 * margin. Page frames, headers and footers are drawn behind the text by the
 * editor (see `pages.ts`).
 *
 * When the document or a layout input changes (REFRESH_LAYOUT, fonts, a
 * picture's size), the pass first removes the old spacers and measures in the
 * same frame, before the browser paints. It thus starts from the same
 * unspaced DOM as a freshly opened document, so the layout does not depend on
 * earlier passes. The passes that verify the result leave the spacers in place
 * and convert measurements to "natural" coordinates (as if no spacers
 * existed) by subtracting them.
 *
 * Rules implemented: widow/orphan control (2 lines), keep with next, keep
 * lines together, page break before, page breaks (w:br type=page), section
 * breaks (nextPage/oddPage/evenPage), table rows kept whole (vertically
 * merged rows move together). An empty section-break paragraph after a page
 * break stays on the break's page, clipped to the room left in its body.
 */
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { getProp, getPropVal, attr, onOff, elements, type PropList, type XElement } from "@essman/ooxml";
import type { DocumentContext } from "@essman/docx";
import { noteReference, pPrCss } from "@essman/model";
import { effectivePPr } from "./format.js";
import { REFRESH_LAYOUT, fitLabels } from "./layout.js";
import { fitTabs } from "./tabs.js";
import { bodyBlocks, endsSectionOnly, isUnshown } from "./sections.js";
import type { PageGeometry } from "./stylesheet.js";

export interface PageMetrics {
  /** Gap between pages, in CSS pixels at zoom 1. */
  gap: number;
  /** Page size and margins of a section (points). */
  geometry(sectPr: XElement | undefined): PageGeometry;
}

export interface Spacer {
  pos: number;
  /**
   * "fit" adds no space: it limits the paragraph at `pos` (an empty
   * section-break paragraph carried over a page break) to `height`.
   */
  kind: "block" | "inline" | "row" | "clip" | "fit";
  height: number;
  /**
   * Inline and row spacers are split in two: `height` ends just before the
   * physical page edge, `tail` (a block, or a second row) covers the rest.
   * A line box or table row cannot be split across printed pages, so a single
   * spacer straddling the edge would be pushed to the next page when printing.
   */
  tail?: number;
  cols?: number;
  /**
   * Row spacers where a table continues on a new page: positions of the
   * table's header rows (w:tblHeader), repeated after the spacer.
   */
  repeat?: number[];
  /**
   * "clip" (pos = a table): where a row split across pages crosses a page
   * edge, in CSS px from the table's top, four values per edge: body end
   * (above the notes), next body start, body end below the notes, paper edge.
   * On screen the table is clipped between the first two so cell borders do
   * not run through the margins and the gap. Chromium applies a clip afresh
   * on each printed fragment, so print uses white covers over the margins
   * instead (from the third value to the second, split at the paper edge).
   */
  zones?: number[];
  /**
   * "clip": the header rows (positions) repeated above each continuation of a
   * split row, and where each copy starts (CSS px from the table's top). A row
   * cannot hold them, so they are drawn as tables of their own over the room
   * left above the continued lines.
   */
  headers?: SplitHeader[];
  /** "fit": its spacing, borders and line do not fit, so they are dropped. */
  flat?: boolean;
}

export interface SplitHeader {
  top: number;
  rows: number[];
}

export interface PageInfo {
  /** Index of the section (0-based, in document order) the page belongs to. */
  section: number;
  /** True if this is the first page of its section. */
  sectionStart: boolean;
  /** Top of the paper, in CSS px from the top of the first page (pages of a section share a size). */
  top: number;
  /** The page's size and margins (its section's). */
  geometry: PageGeometry;
}

export interface LayoutResult {
  pages: PageInfo[];
  /** Footnotes, or parts of them, at the bottom of each page, in reference order. */
  footnotes: NoteSlice[][];
  /** Endnotes, or parts of them, drawn on each page below the body text. */
  endnotes: EndnoteBlock[][];
  /** Section properties in document order (the last is the body's final sectPr). */
  sections: (XElement | undefined)[];
  spacers: Spacer[];
}

export interface PaginationHost {
  context(): DocumentContext;
  metrics(): PageMetrics | null;
  finalSectPr(): XElement | undefined;
  onLayout(result: LayoutResult): void;
  /** Stylesheet that receives measured tab widths. */
  tabSheet(): CSSStyleSheet;
  /** Extra px by which page k's header and footer push its body (see PageFrames.extents). */
  pageExtents?: PageExtents;
  /** Heights (px) of footnotes, for reserving room at the bottom of pages. */
  notes?: NoteMetrics;
  /** The same for endnotes, drawn after the last text of the document or section. */
  endnotes?: NoteMetrics;
}

/** Endnotes on one page, under their separator, `top` CSS px below the paper's top. */
export interface EndnoteBlock {
  top: number;
  notes: NoteSlice[];
}

/** Footnotes or endnotes, as measured on a page. */
export interface NoteMetrics {
  /** Height of a note's content on a page of geometry `g`. */
  height(id: string, g: PageGeometry): number;
  /** Height of the separator above the notes of a page of geometry `g`. */
  separator(g: PageGeometry): number;
  /** Height of the separator above a continued note. */
  continuationSeparator(g: PageGeometry): number;
  /**
   * As many lines and blocks of note `id` from `from` as fit in `maxPx` on
   * geometry `g`: their height, and where the rest starts (null: none is left).
   * With `atLeastOne`, the first line is taken even if it does not fit;
   * without it, nothing fitting is a height of 0.
   */
  fit(id: string, g: PageGeometry, from: NoteCursor | undefined, maxPx: number, atLeastOne: boolean): { height: number; next: NoteCursor | null };
}

/** A place in a note: a block (0-based) and a UTF-16 text offset in it. */
export interface NoteCursor {
  block: number;
  offset: number;
}

/** The part of a note drawn on one page: [from, to), by default all of it. */
export interface NoteSlice {
  id: string;
  from?: NoteCursor;
  to?: NoteCursor;
  /** The note started on an earlier page. */
  continued: boolean;
}

export type PageExtents = (pages: PageInfo[], k: number, sections: (XElement | undefined)[]) => { top: number; bottom: number };

interface PluginState {
  spacers: Spacer[];
  deco: DecorationSet;
  /** Counts REFRESH_LAYOUT transactions: the layout's inputs changed, the document maybe not. */
  refreshes: number;
}

export const paginationKey = new PluginKey<PluginState>("essman-pagination");
const SET_SPACERS = "essman-set-spacers";

export function paginationPlugin(host: PaginationHost): Plugin<PluginState> {
  return new Plugin<PluginState>({
    key: paginationKey,
    state: {
      init: () => ({ spacers: [], deco: DecorationSet.empty, refreshes: 0 }),
      apply(tr: Transaction, old: PluginState, _o: EditorState, state: EditorState): PluginState {
        const next = tr.getMeta(SET_SPACERS) as Spacer[] | undefined;
        if (next) return { spacers: next, deco: spacerDecorations(state.doc, next), refreshes: old.refreshes };
        const refreshes = old.refreshes + (tr.getMeta(REFRESH_LAYOUT) ? 1 : 0);
        if (!tr.docChanged) return refreshes === old.refreshes ? old : { ...old, refreshes };
        // Keep spacers in place until the next layout pass, to avoid flicker.
        const spacers = old.spacers
          // A "fit" belongs to the node after `pos`, so it moves with what is inserted before it.
          .map((s) => ({
            ...s,
            pos: tr.mapping.map(s.pos, s.kind === "fit" ? 1 : -1),
            repeat: s.repeat?.map((r) => tr.mapping.map(r, 1)),
            headers: s.headers?.map((h) => ({ ...h, rows: h.rows.map((r) => tr.mapping.map(r, 1)) })),
          }))
          .filter((s) => s.pos > 0 && s.pos < state.doc.content.size && (s.kind !== "fit" || carriable(state.doc.nodeAt(s.pos))));
        return { spacers, deco: spacerDecorations(state.doc, spacers), refreshes };
      },
    },
    props: {
      decorations: (state) => paginationKey.getState(state)?.deco,
    },
    view: (view) => new PaginationView(view, host),
  });
}

function spacerDecorations(doc: PMNode, spacers: Spacer[]): DecorationSet {
  const decos: Decoration[] = [];
  const row = (h: string, cols: number, extra = "") => {
    const tr = document.createElement("tr");
    tr.className = `essman-spacer essman-spacer-row${extra}`;
    tr.setAttribute("contenteditable", "false");
    const td = document.createElement("td");
    td.colSpan = cols;
    td.style.height = `${h}px`;
    tr.appendChild(td);
    return tr;
  };
  const box = (tag: string, cls: string, h: string) => {
    const el = document.createElement(tag);
    el.className = `essman-spacer ${cls}`;
    el.setAttribute("contenteditable", "false");
    el.style.height = `${h}px`;
    return el;
  };
  const clips = clipsByTable(spacers);
  for (const s of spacers) {
    if (s.pos > doc.content.size || s.kind === "clip") continue;
    const h = s.height.toFixed(2);
    if (s.kind === "fit") {
      const node = doc.nodeAt(s.pos);
      if (!carriable(node)) continue;
      // ProseMirror removes a changed decoration's style properties from the
      // element by name, so none here may be one the paragraph sets itself
      // (its spacing, borders, line or font). "flat" overrides those by class.
      const style = `box-sizing:border-box;min-height:0;max-height:${h}px;overflow:hidden`;
      decos.push(Decoration.node(s.pos, s.pos + node!.nodeSize, { style, ...(s.flat && { class: "essman-fit-flat" }) }));
      continue;
    }
    const tail = s.tail ? s.tail.toFixed(2) : "";
    const cols = s.cols ?? 1;
    const opts = (side: number, part: string) => ({ side, key: `sp:${s.kind}:${part}:${h}:${tail}:${cols}`, ignoreSelection: true, marks: [] });
    if (s.kind === "block") {
      decos.push(Decoration.widget(s.pos, () => box("div", "essman-spacer-block", h), opts(-1, "b")));
      continue;
    }
    const head = () => (s.kind === "row" ? row(h, cols) : box("span", "essman-spacer-inline", h));
    decos.push(Decoration.widget(s.pos, head, opts(-3, "h")));
    if (tail) {
      const rest = () => (s.kind === "row" ? row(tail, cols, " essman-spacer-tail") : box("span", "essman-spacer-tail", tail));
      decos.push(Decoration.widget(s.pos, rest, opts(-2, "t")));
    }
    if (s.repeat) {
      // Copies of the header rows, keyed on their content so edits refresh them.
      s.repeat.forEach((rowPos, i) => {
        const node = rowPos < doc.content.size ? doc.nodeAt(rowPos) : null;
        if (node?.type.name !== "table_row") return;
        const key = `sp:rep:${s.pos}:${i}:${hashString(JSON.stringify(node.toJSON()))}`;
        decos.push(Decoration.widget(s.pos, (view) => repeatedRow(view, rowPos), { side: -1, key, ignoreSelection: true, marks: [] }));
      });
    }
  }
  for (const [pos, { zones, headers }] of clips) {
    if (pos > doc.content.size) continue;
    const node = doc.nodeAt(pos);
    if (node?.type.name !== "table" || !zones.length) continue;
    // The parts to show, joined along their left edge. What stands beside the
    // table, such as a paragraph's border or a picture, belongs to them.
    const [left, right] = ["-3000px", "calc(100% + 3000px)"];
    const shape: string[] = [];
    const show = (from: string, to: string) => shape.push(`${left} ${from}`, `${right} ${from}`, `${right} ${to}`, `${left} ${to}`);
    let from = "-3000px";
    const covers: [number, number][] = [];
    for (let i = 0; i + 3 < zones.length; i += 4) {
      show(from, `${zones[i].toFixed(1)}px`);
      from = `${zones[i + 1].toFixed(1)}px`;
      covers.push([zones[i + 2], zones[i + 3]], [zones[i + 3], zones[i + 1]]);
    }
    show(from, "calc(100% + 3000px)");
    decos.push(Decoration.node(pos, pos + node.nodeSize, { style: `clip-path:polygon(${shape.join(",")})` }));
    const key = `clip:${covers.map(([a, b]) => `${a.toFixed(1)}-${b.toFixed(1)}`).join(",")}`;
    decos.push(Decoration.widget(pos, () => {
      const box = document.createElement("div");
      box.className = "essman-table-covers";
      box.setAttribute("contenteditable", "false");
      for (const [a, b] of covers) {
        if (b <= a) continue;
        const c = document.createElement("div");
        c.style.top = `${a.toFixed(2)}px`;
        c.style.height = `${(b - a).toFixed(2)}px`;
        box.appendChild(c);
      }
      return box;
      // After a block spacer before the table (side -1): zones count from the table's top.
    }, { side: -0.6, key, ignoreSelection: true, marks: [] }));
    if (!headers.length) continue;
    // Keyed on the header rows' content, so edits refresh the copies; they are
    // filled in once the table is drawn (see fillSplitHeaders).
    const content = headers.map((h) => `${h.top.toFixed(1)}:${rowsHash(doc, h.rows)}`).join(",");
    decos.push(Decoration.widget(pos, () => {
      const box = document.createElement("div");
      box.className = "essman-split-headers";
      box.setAttribute("contenteditable", "false");
      box.setAttribute("aria-hidden", "true");
      return box;
    }, { side: -0.5, key: `split:${content}`, ignoreSelection: true, marks: [] }));
  }
  return DecorationSet.create(doc, decos);
}

/** The clip zones and split-row headers of each table (by position) with a split row. */
function clipsByTable(spacers: Spacer[]): Map<number, { zones: number[]; headers: SplitHeader[] }> {
  const out = new Map<number, { zones: number[]; headers: SplitHeader[] }>();
  for (const s of spacers) {
    if (s.kind !== "clip") continue;
    const c = out.get(s.pos) ?? { zones: [], headers: [] };
    c.zones.push(...(s.zones ?? []));
    c.headers.push(...(s.headers ?? []));
    out.set(s.pos, c);
  }
  return out;
}

/**
 * The positions in `rows` that still hold a table row: until the next pass, an
 * edit can leave a mapped position on something else.
 */
function rowPositions(doc: PMNode, rows: number[]): number[] {
  return rows.filter((r) => r < doc.content.size && doc.nodeAt(r)?.type.name === "table_row");
}

function rowsHash(doc: PMNode, rows: number[]): string {
  return hashString(rowPositions(doc, rows).map((r) => JSON.stringify(doc.nodeAt(r))).join());
}

/**
 * Draw the header copies above split rows. Their columns are those the real
 * header rows have on screen (body rows can widen a column of an auto-width
 * table), so this runs after the table is drawn, and again after each pass.
 * A copy is rebuilt only when something changed: a new picture element loads
 * again, which schedules another pass.
 */
function fillSplitHeaders(view: EditorView, spacers: Spacer[]) {
  const doc = view.state.doc;
  for (const [pos, { headers }] of clipsByTable(spacers)) {
    if (!headers.length || pos >= doc.content.size) continue;
    const table = view.nodeDOM(pos) as HTMLElement | null;
    if (!table || table.nodeName !== "TABLE") continue;
    let box = table.previousElementSibling as HTMLElement | null;
    // Only among the table's own widgets: further back is an earlier table's box.
    while (box && box.classList.contains("ProseMirror-widget") && !box.classList.contains("essman-split-headers")) box = box.previousElementSibling as HTMLElement | null;
    if (!box?.classList.contains("essman-split-headers")) continue;
    // Moves with the table when print shifts blocks into their pages (see stampRuns).
    if (!box.hasAttribute("data-essman-run")) {
      for (const name of ["--es-l", "--es-r"]) {
        const v = table.style.getPropertyValue(name);
        if (v) box.style.setProperty(name, v);
        else box.style.removeProperty(name);
      }
    }
    const scale = screenScale(view.dom as HTMLElement, view.dom.getBoundingClientRect());
    const tableRect = table.getBoundingClientRect();
    const boxRect = box.getBoundingClientRect();
    const shown = headers.map((h) => ({ ...h, rows: rowPositions(doc, h.rows) })).filter((h) => h.rows.length);
    const copies = shown.map((h) => {
      const cells = h.rows.map((r) => [...((view.nodeDOM(r) as HTMLElement | null)?.children ?? [])].map((td) => td.getBoundingClientRect()));
      // The column edges: every edge of a header cell.
      const edges: number[] = [];
      for (const x of cells.flat().filter((r) => r.width > 0).flatMap((r) => [r.left, r.right]).sort((a, b) => a - b)) {
        if (!edges.length || x - edges[edges.length - 1] > 1) edges.push(x);
      }
      const column = (x: number) => edges.reduce((best, e, i) => (Math.abs(e - x) < Math.abs(edges[best] - x) ? i : best), 0);
      return {
        rows: h.rows,
        top: ((tableRect.top - boxRect.top) / scale + h.top).toFixed(2),
        left: ((tableRect.left - boxRect.left) / scale).toFixed(2),
        width: (tableRect.width / scale).toFixed(2),
        cols: edges.slice(1).map((e, i) => ((e - edges[i]) / scale).toFixed(2)),
        spans: cells.map((row) => row.map((r) => Math.max(1, column(r.right) - column(r.left)))),
      };
    });
    const signature = JSON.stringify([copies, rowsHash(doc, headers.flatMap((h) => h.rows)), table.getAttribute("data-tstyle"), table.getAttribute("style")?.replace(/clip-path:[^;]*;?/g, "")]);
    if (box.dataset.signature === signature) continue;
    box.dataset.signature = signature;
    box.replaceChildren(...copies.map((c) => splitHeaderTable(view, table, c)));
  }
}

function splitHeaderTable(view: EditorView, src: HTMLElement, c: { rows: number[]; top: string; left: string; width: string; cols: string[]; spans: number[][] }): HTMLElement {
  const table = document.createElement("table");
  table.className = "essman-table essman-split-header-table";
  const style = src.getAttribute("data-tstyle");
  if (style !== null) table.setAttribute("data-tstyle", style);
  // Borders and cell margins (see documentCss).
  for (const name of Array.from(src.style)) {
    if (name.startsWith("--tb-") || name.startsWith("--tc-")) table.style.setProperty(name, src.style.getPropertyValue(name));
  }
  Object.assign(table.style, { top: `${c.top}px`, left: `${c.left}px`, width: `${c.width}px`, tableLayout: "fixed" });
  const colgroup = table.appendChild(document.createElement("colgroup"));
  for (const w of c.cols) colgroup.appendChild(document.createElement("col")).style.width = `${w}px`;
  const body = table.appendChild(document.createElement("tbody"));
  c.rows.forEach((pos, i) => {
    const tr = repeatedRow(view, pos);
    [...tr.children].forEach((td, j) => ((td as HTMLTableCellElement).colSpan = c.spans[i][j] ?? 1));
    for (const el of tr.querySelectorAll(".essman-spacer")) el.remove();
    body.appendChild(tr);
  });
  return table;
}

/** Whether `node` is a paragraph that can be carried over a page break (see paginate). */
function carriable(node: PMNode | null): boolean {
  return node?.type.name === "paragraph" && endsSectionOnly(node);
}

/** Height (pt) of a paragraph's vertical spacing and borders, as its CSS sets them. */
function spacingAndBordersPt(pPr: PropList): number {
  const css = pPrCss(pPr);
  return ["padding-top", "padding-bottom", "border-top", "border-bottom"].reduce((h, name) => h + (parseFloat(css[name] ?? "") || 0), 0);
}

/** A non-editable copy of the table row at `pos`, as rendered. */
function repeatedRow(view: EditorView, pos: number): HTMLElement {
  const src = view.nodeDOM(pos) as HTMLElement | null;
  const tr = src?.nodeName === "TR" ? (src.cloneNode(true) as HTMLElement) : document.createElement("tr");
  tr.classList.add("essman-repeat-header");
  tr.setAttribute("contenteditable", "false");
  tr.setAttribute("aria-hidden", "true");
  for (const el of tr.querySelectorAll("[contenteditable]")) el.removeAttribute("contenteditable");
  return tr;
}

/**
 * CSS px on screen per CSS px of layout (not 1 under a CSS transform). Computed
 * widths ignore transforms and, unlike offsetWidth and offsetHeight, are not
 * rounded to whole pixels.
 */
function screenScale(el: HTMLElement, rect: DOMRect): number {
  const cs = getComputedStyle(el);
  const px = (v: string) => parseFloat(v) || 0;
  let width = px(cs.width);
  if (width && cs.boxSizing !== "border-box") width += px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth);
  return width > 0 && rect.width > 0 ? rect.width / width : 1;
}

/** Where `el`'s scrolled ancestors are; the returned function puts them back. */
function keepScroll(el: Element): () => void {
  const scrolled: [Element, number, number][] = [];
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p.scrollTop || p.scrollLeft) scrolled.push([p, p.scrollTop, p.scrollLeft]);
  }
  return () => {
    for (const [p, top, left] of scrolled) {
      p.scrollTop = top;
      p.scrollLeft = left;
    }
  };
}

function hashString(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

class PaginationView {
  private frame = 0;
  private selfRuns = 0;
  private destroyed = false;
  private waiters: (() => void)[] = [];
  /** The next pass must measure without the current spacers. */
  private dirty = false;
  /** Set while the pass removes the spacers itself. */
  private clearing = false;
  private loadedImages = new Set<string>();
  private onCompositionEnd = () => this.schedule();

  constructor(private view: EditorView, private host: PaginationHost) {
    viewsByEditor.set(view, this);
    this.schedule();
    const fonts = (view.dom.ownerDocument as Document & { fonts?: FontFaceSet }).fonts;
    fonts?.ready.then(() => this.invalidate());
    // Images change heights when they load.
    view.dom.addEventListener("load", this.onLoad, true);
    view.dom.addEventListener("compositionend", this.onCompositionEnd);
  }

  private invalidate() {
    this.dirty = true;
    this.selfRuns = 0;
    this.schedule();
  }

  private onLoad = (e: Event) => {
    // Removing and adding spacers can create an image's element anew (a copy of
    // a header row, a mark split by a spacer), which loads again. Only a picture
    // not seen before counts as a change, or the passes would never end.
    const img = e.target as Partial<HTMLImageElement>;
    const src = img.currentSrc || img.src;
    if (!src || this.loadedImages.has(src)) return this.schedule();
    this.loadedImages.add(src);
    this.invalidate();
  };

  update(view: EditorView, prev: EditorState) {
    this.view = view;
    const state = paginationKey.getState(view.state);
    const before = paginationKey.getState(prev);
    // Redrawn header copies are empty until filled; do it before the next paint.
    if (state && state.deco !== before?.deco) fillSplitHeaders(view, state.spacers);
    const changed = view.state.doc !== prev.doc || state?.refreshes !== before?.refreshes;
    if (changed) this.dirty = true;
    // Our own removal of the spacers, inside a pass.
    else if (this.clearing) return;
    if (state !== before && !changed) {
      // Our own spacer update: verify once more, but never loop.
      if (++this.selfRuns > 3) return this.settle();
    } else this.selfRuns = 0;
    this.schedule();
  }

  /** Resolves after the next layout pass that changes nothing. */
  whenSettled(): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.schedule();
    });
  }

  schedule() {
    if (this.frame || this.destroyed) return;
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16) as unknown as number;
    this.frame = raf(() => {
      this.frame = 0;
      if (!this.destroyed) this.run();
    });
  }

  private settle() {
    const w = this.waiters;
    this.waiters = [];
    w.forEach((f) => f());
  }

  private run() {
    const dom = this.view.dom as HTMLElement;
    if (!dom.isConnected || typeof dom.getBoundingClientRect !== "function") return this.settle();
    // Not displayed (e.g. hidden while print copies stand in for it): keep the last layout.
    // (jsdom, used in tests, never lays anything out.)
    if (dom.getClientRects().length === 0 && !/jsdom/i.test(dom.ownerDocument.defaultView?.navigator.userAgent ?? "")) return this.settle();
    // Redrawing under an input method would break its composition; wait for its end.
    if (this.view.composing) return;
    const metrics = this.host.metrics();
    if (!metrics) {
      // Web layout: no pages, so no spacers.
      fitLabels(dom);
      fitTabs(dom, this.host.tabSheet());
      return this.settle();
    }
    const spaced = (paginationKey.getState(this.view.state)?.spacers.length ?? 0) > 0;
    const clear = this.dirty && spaced;
    // The document is shorter without its spacers, which can move scroll positions.
    const restoreScroll = clear ? keepScroll(dom) : undefined;
    let result: LayoutResult;
    let changed: boolean;
    try {
      this.dirty = false;
      if (clear) {
        this.clearing = true;
        try {
          this.setSpacers([]);
        } finally {
          this.clearing = false;
        }
      }
      fitLabels(dom);
      fitTabs(dom, this.host.tabSheet());
      result = paginate(this.view, this.host.context(), metrics, this.host.finalSectPr(), this.host.pageExtents, this.host.notes, this.host.endnotes);
      changed = !sameSpacers(paginationKey.getState(this.view.state)?.spacers ?? [], result.spacers);
      // Before the scroll is restored and before onLayout, which measures the spaced document.
      if (changed) this.setSpacers(result.spacers);
      // Unchanged spacers: the columns may still have changed.
      else fillSplitHeaders(this.view, result.spacers);
    } finally {
      restoreScroll?.();
    }
    this.host.onLayout(result);
    // A change has already scheduled the pass that verifies it (see update), and
    // onLayout may have asked for another one (it closes a removed page's header).
    if (!changed && !this.dirty && !this.frame) this.settle();
  }

  private setSpacers(spacers: Spacer[]) {
    this.view.dispatch(this.view.state.tr.setMeta(SET_SPACERS, spacers).setMeta("addToHistory", false));
  }

  destroy() {
    this.destroyed = true;
    this.view.dom.removeEventListener("load", this.onLoad, true);
    this.view.dom.removeEventListener("compositionend", this.onCompositionEnd);
    this.settle();
  }
}

const viewsByEditor = new WeakMap<EditorView, PaginationView>();

/** Resolves once pagination has run and found nothing to change. */
export function whenLayoutSettled(view: EditorView): Promise<void> {
  return viewsByEditor.get(view)?.whenSettled() ?? Promise.resolve();
}

function sameZones(a: number[] | undefined, b: number[] | undefined): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 0.5);
}

function sameHeaders(a: SplitHeader[] | undefined, b: SplitHeader[] | undefined): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((h, i) => Math.abs(h.top - b[i].top) <= 0.5 && String(h.rows) === String(b[i].rows));
}

function sameSpacers(a: Spacer[], b: Spacer[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].pos !== b[i].pos || a[i].kind !== b[i].kind || Math.abs(a[i].height - b[i].height) > 0.5 || Math.abs((a[i].tail ?? 0) - (b[i].tail ?? 0)) > 0.5 || a[i].cols !== b[i].cols || a[i].flat !== b[i].flat || String(a[i].repeat ?? "") !== String(b[i].repeat ?? "") || !sameZones(a[i].zones, b[i].zones) || !sameHeaders(a[i].headers, b[i].headers)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// The layout pass
// ---------------------------------------------------------------------------

interface Unit {
  kind: "p" | "rows" | "block";
  pos: number;
  /** Position after the unit (after the last row of a row group). */
  end: number;
  node: PMNode;
  doms: HTMLElement[];
  pPr?: PropList;
  cols?: number;
  /** For rows after a table's header rows: those header rows' units. */
  header?: Unit[];
  /** For rows: the table's position and element. */
  table?: { pos: number; dom: HTMLElement };
  /** Section properties ending after this unit (paragraph-level sectPr). */
  sectPr?: XElement;
  // Filled during layout:
  /** Nothing of its section was placed before this unit. */
  startsSection?: boolean;
  top?: number;
  page?: number;
}

const EPS = 0.5;

export function paginate(view: EditorView, ctx: DocumentContext, m: PageMetrics, finalSectPr: XElement | undefined, extents?: PageExtents, notes?: NoteMetrics, endnotes?: NoteMetrics): LayoutResult {
  const pm = view.dom as HTMLElement;
  const pmRect = pm.getBoundingClientRect();
  const scale = screenScale(pm, pmRect);
  const PX = 96 / 72;

  // Existing spacers, to convert measurements to natural coordinates.
  const existing = [...pm.querySelectorAll<HTMLElement>(".essman-spacer, .essman-repeat-header")]
    // Header copies above split rows are drawn out of flow: they push nothing down.
    .filter((el) => !el.closest(".essman-split-headers"))
    .map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top - pmRect.top, h: r.height };
    })
    .sort((a, b) => a.top - b.top);
  const natural = (measured: number) => {
    let y = measured;
    for (const s of existing) {
      if (s.top < measured - EPS) y -= s.h;
      else break;
    }
    return y;
  };
  const rel = (v: number) => natural(v - pmRect.top);

  const units = collectUnits(view, ctx);
  const sections: (XElement | undefined)[] = [];
  for (const u of units) if (u.sectPr) sections.push(u.sectPr);
  sections.push(finalSectPr);

  const spacers: Spacer[] = [];
  // Each section's page size and margins; pages take their section's.
  const geos = new Map<number, PageGeometry>();
  const geoOf = (section: number) => {
    let g = geos.get(section);
    if (!g) geos.set(section, (g = m.geometry(sections[Math.min(section, sections.length - 1)])));
    return g;
  };
  /** Where natural coordinates start: the top of the body's first line box area, from the first paper's top. */
  const origin = (pm.offsetTop || geoOf(0).marginTopPt * PX) * scale;
  const pages: PageInfo[] = [{ section: 0, sectionStart: true, top: 0, geometry: geoOf(0) }];
  /** Paper top of page k (screen px from the first paper's top). */
  const paperTop = (k: number) => pages[k].top * scale;
  /** Top of page k's body before any header push (natural coordinates). */
  const pageBase = (k: number) => paperTop(k) + pages[k].geometry.marginTopPt * PX * scale - origin;
  /** Bottom edge of page k's paper (natural coordinates). */
  const paperEnd = (k: number) => paperTop(k) + pages[k].geometry.heightPt * PX * scale - origin;
  /** Height of page k's body between its margins (always strictly positive). */
  const bodyHeight = (k: number) => Math.max(EPS, (pages[k].geometry.heightPt - pages[k].geometry.marginTopPt - pages[k].geometry.marginBottomPt) * PX * scale);
  /** Where the page after k would start its body, if it were of k's section. */
  const nextBase = (k: number) => paperEnd(k) + m.gap * scale + pages[k].geometry.marginTopPt * PX * scale;
  // Small positive room (9 pt) left between clamped header and footer pushes.
  const MIN_BODY_PX = 12;
  // Header/footer pushes per page, fetched when the page is created and clamped
  // so they can never collapse the body height to zero or below.
  const ext: { top: number; bottom: number }[] = [];
  const extentOf = (k: number) => {
    if (ext[k]) return ext[k];
    const raw = extents && pages[k] ? extents(pages, k, sections) : { top: 0, bottom: 0 };
    const top = Math.max(0, Number.isFinite(raw.top) ? raw.top : 0);
    const bottom = Math.max(0, Number.isFinite(raw.bottom) ? raw.bottom : 0);
    const body = bodyHeight(k) / scale;
    const avail = Math.max(0, body - Math.min(body, MIN_BODY_PX));
    const sum = top + bottom;
    if (sum > avail && sum > 0) {
      const f = avail / sum;
      return (ext[k] = { top: top * f, bottom: bottom * f });
    }
    return (ext[k] = { top, bottom });
  };
  /** Top of page k's body. */
  const pageStart = (k: number) => pageBase(k) + extentOf(k).top * scale;
  /** Bottom of page k's body, before footnotes. */
  const bodyEnd = (k: number) => pageBase(k) + bodyHeight(k) - extentOf(k).bottom * scale;

  // Footnotes: each is placed on the page its reference's line lands on, and
  // that page's body ends above its notes. One too long for that is split, and
  // the rest is carried to the following pages.
  const doc = view.state.doc;
  const refs: { pos: number; id: string }[] = [];
  /** The endnotes each unit references. */
  const unitEndnotes: string[][] = [];
  const unitRefs = units.map((u) => {
    const list: number[] = [];
    const ends: string[] = [];
    unitEndnotes.push(ends);
    if (notes || endnotes) {
      doc.nodesBetween(u.pos, u.end, (n, pos) => {
        if (n.type.name !== "opaque_inline") return true;
        const ref = noteReference(n.attrs.x as XElement);
        if (ref?.kind === "footnote" && notes) list.push(refs.push({ pos, id: ref.id }) - 1);
        else if (ref?.kind === "endnote" && endnotes) ends.push(ref.id);
        return false;
      });
    }
    return list;
  });
  const indexOf = new Map(units.map((u, i) => [u, i]));
  /** Refs of a unit whose position is in [a, b). */
  const refsIn = (u: Unit, a: number, b: number) => unitRefs[indexOf.get(u)!].filter((r) => refs[r].pos >= a && refs[r].pos < b);
  /** The notes on each page, with their heights (unscaled px). */
  let pageNotes: (NoteSlice & { h: number })[][] = [];
  /** Notes, or their rest, waiting for the next page. */
  let carry: { id: string; from?: NoteCursor }[] = [];
  /** Notes already placed or waiting: each is shown once. */
  let placed = new Set<string>();
  /** Where the body of a page ends once a note of it continues: at that note's line. */
  let cap: number[] = [];
  const hasNotes = (k: number) => !!pageNotes[k]?.length;
  const noteHeight = (k: number, id: string) => notes!.height(id, pages[k].geometry) * scale;
  const separatorHeight = (k: number) => {
    const g = pages[k].geometry;
    return (pageNotes[k]?.[0]?.continued ? notes!.continuationSeparator(g) : notes!.separator(g)) * scale;
  };
  /** Height of page k's notes and their separator, 0 without notes. */
  const notesHeight = (k: number) => (hasNotes(k) ? pageNotes[k].reduce((h, n) => h + n.h * scale, separatorHeight(k)) : 0);
  /** The refs of `rs` whose notes are not placed yet, one for each note. */
  const unplaced = (rs: number[]) => rs.filter((r, i) => !placed.has(refs[r].id) && rs.findIndex((x) => refs[x].id === refs[r].id) === i);
  /** Bottom of page k's body when it also holds the whole notes of `extra` refs. */
  const limitWith = (k: number, extra: number[] = []) => {
    if (!notes) return bodyEnd(k);
    const list = unplaced(extra);
    const used = notesHeight(k) || (list.length ? separatorHeight(k) : 0);
    const h = list.reduce((sum, r) => sum + noteHeight(k, refs[r].id), used);
    return Math.min(bodyEnd(k) - h, cap[k] ?? Infinity);
  };
  /** Whether content ending at `bottom` fits on page k with the whole notes of `rs`. */
  const fitsWhole = (bottom: number, rs: number[]) => !(carry.length && unplaced(rs).length) && bottom <= limitWith(k, rs) + EPS;
  /**
   * Whether the line (or unit) at [lineTop, bottom], with the refs `rs` up to
   * its end, stays on page k: with their notes whole, or else with the start of
   * a note that is too long to move to the next page with its line. `ahead`:
   * the line is not yet where [lineTop, bottom] says, so `rs` are all its own.
   */
  const fitsAt = (lineTop: number, bottom: number, rs: number[], ahead = false): boolean => {
    if (fitsWhole(bottom, rs)) return true;
    const list = unplaced(rs);
    if (!list.length || carry.length) return false;
    let used = notesHeight(k) || separatorHeight(k);
    let long = 0;
    while (long < list.length && bottom + used + noteHeight(k, refs[list[long]].id) <= bodyEnd(k) + EPS) used += noteHeight(k, refs[list[long++]].id);
    // Only the last line of a page's body can carry a note over.
    if (long === list.length || (!ahead && caret(refs[list[long]].pos, 1).bottom <= lineTop + EPS)) return false;
    const movable = lineTop > pageStart(k) + EPS || hasNotes(k);
    // Notes that fit a page with their line move there with it, whole.
    const line = ahead ? list : list.filter((r) => caret(refs[r].pos, 1).bottom > lineTop + EPS);
    const whole = line.reduce((sum, r) => sum + noteHeight(k, refs[r].id), notes!.separator(pages[k].geometry) * scale);
    if (movable && bottom - lineTop + whole <= bodyEnd(k) - pageStart(k) + EPS) return false;
    const room = bodyEnd(k) - bottom - used;
    if (room > 0 && notes!.fit(refs[list[long]].id, pages[k].geometry, undefined, room / scale, false).height > 0) return true;
    // At the top of a page, content stays with none of the note below it, but
    // what is taller than the page itself does not fit: a row is then split.
    return !movable && bottom <= bodyEnd(k) + EPS;
  };
  /** Place note `id` on page p, below content that ends at `bottom`. */
  const place = (id: string, p: number, bottom: number) => {
    if (placed.has(id)) return;
    placed.add(id);
    const list = (pageNotes[p] ??= []);
    if (!carry.length) {
      const g = pages[p].geometry;
      const used = notesHeight(p) || separatorHeight(p);
      const h = noteHeight(p, id);
      const room = bodyEnd(p) - bottom - used;
      // Content that already overflows its page keeps a note that fits a page.
      if (h <= room + EPS || (bottom > bodyEnd(p) + EPS && h <= bodyEnd(p) - pageStart(p) - used)) {
        list.push({ id, continued: false, h: h / scale });
        return;
      }
      const part = room > 0 ? notes!.fit(id, g, undefined, room / scale, false) : { height: 0, next: null };
      if (part.height > 0) {
        list.push({ id, continued: false, h: part.height, ...(part.next && { to: part.next }) });
        if (!part.next) return;
        carry.push({ id, from: part.next });
      } else carry.push({ id });
    } else carry.push({ id });
    cap[p] ??= bottom;
  };
  /** Place the notes of the refs in [a, b) of a unit on page k, below content that ends at `bottom`. */
  const commit = (u: Unit, a: number, b: number, bottom: number) => {
    for (const r of refsIn(u, a, b)) place(refs[r].id, k, bottom);
  };
  /** Put what was carried over at the bottom of page p, as far as it fits. */
  const drain = (p: number) => {
    while (carry.length) {
      const { id, from } = carry[0];
      const list = (pageNotes[p] ??= []);
      const g = pages[p].geometry;
      const used = notesHeight(p) || (from ? notes!.continuationSeparator(g) : notes!.separator(g)) * scale;
      const room = bodyEnd(p) - pageStart(p) - used;
      const part = notes!.fit(id, g, from, Math.max(0, room) / scale, !list.length);
      if (list.length && (part.height <= 0 || part.height * scale > room + EPS)) return;
      list.push({ id, continued: !!from, h: part.height, ...(from && { from }), ...(part.next && { to: part.next }) });
      if (part.next) {
        carry[0] = { id, from: part.next };
        return;
      }
      carry.shift();
    }
  };
  let k = 0;
  let offset = 0;
  /** Actual top of each table (by position), for its clip zones. */
  const tableTops = new Map<number, number>();
  /** Rows whose footnote references were assigned page by page. */
  const splitRefs = new Set<Unit>();
  let section = 0;
  /** What makes the next unit start a page: a page break ending a paragraph, or a section break. */
  let forceNext = null as "page" | "section" | null;
  /** Nothing of the current section is placed yet: a page started now is its first. */
  let newSection = false;

  /** The next page, with what notes were carried to it. */
  const rawPage = (of: number, sectionStart: boolean) => {
    k++;
    const prev = pages[k - 1];
    pages[k] = { section: of, sectionStart, top: prev.top + prev.geometry.heightPt * PX + m.gap, geometry: geoOf(of) };
    drain(k);
  };
  /** Pages for the notes still carried, holding nothing else. */
  const notePages = () => {
    while (carry.length) rawPage(pages[k].section, false);
  };
  /**
   * `inside`: the page starts within a unit, so it is never its section's
   * first. `sectionBreak`: notes of the section that ends go before the break.
   */
  const newPage = (inside = false, sectionBreak = false) => {
    if (sectionBreak) notePages();
    const start = newSection && !inside;
    newSection = false;
    rawPage(section, start);
    // A page filled by carried notes holds no body text.
    notePages();
  };
  /** The state a page adds to, to take back a page that is not used. */
  const snapshot = () => {
    const at = { k, newSection, carry: [...carry], pageNotes: pageNotes.map((n) => [...n]), placed: new Set(placed), cap: [...cap] };
    return () => {
      ({ k, newSection, carry, pageNotes, placed, cap } = at);
      pages.length = k + 1;
      ext.length = Math.min(ext.length, k + 1);
    };
  };
  /** A line's height and the refs on it: what must fit on the page it moves to. */
  interface Lead {
    height: number;
    refs: number[];
  }
  const lineLead = (u: Unit, pos: number, max: number): Lead => {
    const next = nextLineStart(pos, max);
    const line = lineBox(pos, next);
    return { height: line.bottom - line.top, refs: refsIn(u, pos, next) };
  };
  const unitLead = (u: Unit): Lead => {
    const end = u.pos + u.node.nodeSize - 1;
    const { top, bottom } = measure(u);
    if (u.kind === "p" && end > u.pos + 1) {
      // From the paragraph's top: its space before and border come with it.
      const next = nextLineStart(u.pos + 1, end);
      return { height: lineBox(u.pos + 1, next).bottom - top, refs: refsIn(u, u.pos + 1, next) };
    }
    return { height: Math.min(bottom - top, bodyHeight(k)), refs: refsIn(u, u.pos, u.end) };
  };
  /** Header rows to repeat above unit u when it starts page k, and their height. */
  const headerFor = (u?: Unit) => {
    const hs = u?.header;
    if (!hs?.length || (hs[hs.length - 1].page ?? k) >= k) return null;
    const first = hs[0].doms[0].getBoundingClientRect();
    const last = hs[hs.length - 1].doms.at(-1)!.getBoundingClientRect();
    const rows: number[] = [];
    for (const h of hs) for (let p = h.pos; p < h.end; p += doc.nodeAt(p)!.nodeSize) rows.push(p);
    return { rows, height: last.bottom - first.top };
  };
  const addSpacer = (pos: number, kind: Spacer["kind"], actualTop: number, lead: () => Lead, u?: Unit, sectionBreak = false) => {
    const edge = paperEnd(k);
    newPage(kind === "inline", sectionBreak); // first: the new page's header decides where its body starts
    // Carried notes can leave no room for the line that moves here.
    while (hasNotes(k)) {
      const { height, refs: own } = lead();
      const repH = kind === "row" ? (headerFor(u)?.height ?? 0) : 0;
      if (fitsAt(pageStart(k), pageStart(k) + repH + height, own, true)) break;
      newPage(kind === "inline");
    }
    const h = pageStart(k) - actualTop;
    const rep = kind === "row" ? headerFor(u) : null;
    if (h <= 0 && !rep) return;
    if (kind === "block") spacers.push({ pos, kind, height: h / scale });
    else {
      // Leave a pixel of slack before the paper edge (see Spacer.tail).
      const head = Math.min(h, Math.max(0, edge - actualTop - scale));
      spacers.push({ pos, kind, height: Math.max(0, head) / scale, tail: Math.max(0, h - head) / scale, cols: u?.cols, ...(rep && { repeat: rep.rows }) });
    }
    offset += Math.max(0, h) + (rep?.height ?? 0);
  };
  /** Push a unit at the top of a page down below a tall header (and below repeated table headers). */
  const pushToBody = (u: Unit, actualTop: number) => {
    const h = pageStart(k) - actualTop;
    const rep = u.kind === "rows" && actualTop < pageStart(k) + EPS && !spacers.some((s) => s.pos === u.pos) ? headerFor(u) : null;
    if (h <= EPS && !rep) return false;
    if (u.kind === "rows") spacers.push({ pos: u.pos, kind: "row", height: Math.max(0, h) / scale, tail: 0, cols: u.cols, ...(rep && { repeat: rep.rows }) });
    else spacers.push({ pos: u.pos, kind: "block", height: h / scale });
    offset += Math.max(0, h) + (rep?.height ?? 0);
    return true;
  };
  // A unit that starts in the gap or below the body (after an oversized unit) belongs to a later page.
  const settle = (actualTop: number) => {
    while (actualTop >= bodyEnd(k) - EPS && actualTop >= nextBase(k) - EPS) newPage();
  };

  const measure = (u: Unit) => {
    const first = u.doms[0].getBoundingClientRect();
    const last = u.doms[u.doms.length - 1].getBoundingClientRect();
    return { top: rel(first.top) + offset, bottom: rel(last.bottom) + offset };
  };
  const caret = (pos: number, side: number) => {
    const c = view.coordsAtPos(pos, side);
    return { top: rel(c.top) + offset, bottom: rel(c.bottom) + offset };
  };

  // Endnotes: after the last text of the document, or of each section whose
  // w:pos asks for that. They are drawn over the page frames, like footnotes,
  // so only text that follows on the same page needs a spacer.
  const pageEndnotes: EndnoteBlock[][] = [];
  /** Endnotes already drawn: each is shown once. */
  const endnotesShown = new Set<string>();
  /** The first unit whose endnotes are still to be drawn. */
  let endnotesFrom = 0;
  /**
   * Draw the endnotes referenced up to unit `upto`, below content that ends at
   * `bottom`, on as many pages as they need. Returns where they end, or null
   * when there is none.
   */
  function flushEndnotes(upto: number, bottom: number, afterBreak: boolean): number | null {
    const ids = unitEndnotes.slice(endnotesFrom, upto + 1).flat();
    const queue: { id: string; from?: NoteCursor }[] = [...new Set(ids)].filter((id) => !endnotesShown.has(id)).map((id) => ({ id }));
    endnotesFrom = upto + 1;
    if (!queue.length) return null;
    for (const { id } of queue) endnotesShown.add(id);
    let y = bottom;
    // A footnote still waiting comes first; a page break ending the text does too.
    if (carry.length || afterBreak) {
      newPage();
      y = pageStart(k);
    } else {
      settle(y);
      y = Math.max(y, pageStart(k));
    }
    while (queue.length) {
      const g = pages[k].geometry;
      let used = (queue[0].from ? endnotes!.continuationSeparator(g) : endnotes!.separator(g)) * scale;
      const limit = limitWith(k);
      const atPageTop = y <= pageStart(k) + EPS && !hasNotes(k);
      const list: NoteSlice[] = [];
      while (queue.length) {
        const { id, from } = queue[0];
        const room = limit - y - used;
        const force = atPageTop && !list.length;
        const part = endnotes!.fit(id, g, from, Math.max(0, room) / scale, force);
        if (!force && ((part.height <= 0 && part.next) || part.height * scale > room + EPS)) break;
        list.push({ id, continued: !!from, ...(from && { from }), ...(part.next && { to: part.next }) });
        used += part.height * scale;
        if (part.next) {
          queue[0] = { id, from: part.next };
          break;
        }
        queue.shift();
      }
      if (list.length) {
        (pageEndnotes[k] ??= []).push({ top: (y + origin - paperTop(k)) / scale, notes: list });
        y += used;
      }
      if (queue.length) {
        newPage();
        y = pageStart(k);
      }
    }
    return y;
  }
  /** Whether a section ends with its own endnotes (w:pos="sectEnd", unless suppressed). */
  const endsWithEndnotes = (sectPr: XElement) => {
    const list = elements(sectPr);
    const pos = attr(elements(getProp(list, "w:endnotePr")).find((e) => e.n === "w:pos"), "w:val") ?? ctx.endnotePr.pos ?? "docEnd";
    return pos === "sectEnd" && onOff(list, "w:noEndnote") !== true;
  };

  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    u.startsSection = newSection;
    let { top, bottom } = measure(u);
    const pPr = u.pPr ?? [];
    const breakBefore = u.kind === "p" && onOff(pPr, "w:pageBreakBefore") === true;
    // An empty section-break paragraph after a page break takes no page: it
    // stays on the break's page (even past its last line) and the break
    // applies to what follows.
    const carried = forceNext === "page" && !breakBefore && u.kind === "p" && endsSectionOnly(u.node);
    const forced = !carried && (forceNext !== null || breakBefore);
    const sectionBreak = forceNext === "section";
    if (!carried) forceNext = null;
    const firstRow = u.table && u.pos === u.table.pos + 1;
    // (Endnotes on the page end it too, though they leave the flow above it.)
    if (forced && (top > pageStart(k) + EPS || pageEndnotes[k])) {
      // Before a table, the spacer goes before the table (not inside it).
      addSpacer(firstRow ? u.table!.pos : u.pos, "block", firstRow ? rel(u.table!.dom.getBoundingClientRect().top) + offset : top, () => unitLead(u), undefined, sectionBreak);
      ({ top, bottom } = measure(u));
    }
    // Spacers inside a table (before its first row) do not move the table itself.
    if (u.table && !tableTops.has(u.table.pos)) tableTops.set(u.table.pos, rel(u.table.dom.getBoundingClientRect().top) + offset);
    settle(top);
    if (pushToBody(u, top)) ({ top, bottom } = measure(u));
    u.top = top;
    u.page = k;
    if (carried) fitCarried(u, top, bottom);

    if (u.kind === "p") {
      if (!carried && layoutParagraph(u, top, bottom) === "move") moveWhole(i, top);
    } else {
      const own = refsIn(u, u.pos, u.end);
      if (!fitsAt(top, bottom, own)) {
        if (splitRow(u, top, bottom)) {
          // split in place
        } else if (top > pageStart(k) + EPS || hasNotes(k)) {
          moveWhole(i, top);
          // Taller than the page it moved to: split it there.
          const m2 = measure(u);
          if (!fitsAt(m2.top, m2.bottom, own)) splitRow(u, m2.top, m2.bottom, true);
        } else {
          splitRow(u, top, bottom, true);
        }
      }
      // (Taller than a page and unsplittable: it overflows; following content starts after it.)
      if (!splitRefs.has(u)) commit(u, u.pos, u.end, measure(u).bottom);
    }

    // An invisible block (a bookmark directly in the body) takes no space, so it
    // is not the section's content: the page after it can still be the first.
    if (u.kind !== "block" || bottom - top > EPS) newSection = false;
    if (u.sectPr) {
      // In OOXML, w:type says how its own section starts, and a paragraph's
      // w:sectPr describes the section that ends here, so a break takes its
      // type from the section that starts after it: sections[section + 1]. The
      // last section is the body's final w:sectPr (which some documents lack),
      // and a missing section or w:type means nextPage.
      const type = attr(elements(sections[section + 1]).find((e) => e.n === "w:type"), "w:val") ?? "nextPage";
      // A continuous break to a different page size or orientation starts a new page (as in Word).
      const a = geoOf(section);
      const b = geoOf(section + 1);
      const resized = Math.abs(a.widthPt - b.widthPt) > 0.5 || Math.abs(a.heightPt - b.heightPt) > 0.5;
      const afterBreak = forceNext === "page";
      if ((type !== "continuous" && type !== "nextColumn") || resized) forceNext = "section";
      // The section's endnotes go on its own pages, before the next one starts.
      const end = endsWithEndnotes(u.sectPr) ? flushEndnotes(i, measure(u).bottom, afterBreak) : null;
      const next = units[i + 1];
      // Text that goes on below them on the same page moves down past them.
      if (end !== null && forceNext === null && next && !(next.kind === "p" && onOff(next.pPr, "w:pageBreakBefore") === true)) {
        const firstRow = next.table && next.pos === next.table.pos + 1;
        const nextTop = firstRow ? rel(next.table!.dom.getBoundingClientRect().top) + offset : measure(next).top;
        if (end > nextTop) {
          spacers.push({ pos: firstRow ? next.table!.pos : next.pos, kind: "block", height: (end - nextTop) / scale });
          offset += end - nextTop;
        }
      }
      section++;
      newSection = true;
    }
  }

  /**
   * Keep a carried paragraph inside page k's body (above its footnotes): a box
   * that crosses the paper edge prints on the next sheet and shifts every later
   * line. The limit depends only on the paragraph's top and the page, never on
   * its own height, so a second pass computes the same one.
   */
  function fitCarried(u: Unit, top: number, bottom: number) {
    const room = Math.max(0, Math.min(limitWith(k), paperEnd(k) - scale) - top);
    const flat = room < scale || spacingAndBordersPt(u.pPr ?? []) * PX * scale > room;
    spacers.push({ pos: u.pos, kind: "fit", height: room / scale, ...(flat && { flat }) });
    // What follows was measured below the paragraph at its current height.
    offset += Math.min(0, (flat ? 0 : room) - (bottom - top));
  }

  /**
   * Split a table row across pages (unless w:cantSplit): in each cell, the
   * first line below the page's body moves to the next page's body, and so on
   * for rows taller than a page. Returns false (and changes nothing) when no
   * cell keeps a line on the current page. The table's header rows are
   * repeated above each continuation, unless they would fill the page.
   */
  function splitRow(u: Unit, top: number, bottom: number, atPageTop = false): boolean {
    if (u.doms.length !== 1 || onOff(u.node.attrs.trPr as PropList | null, "w:cantSplit") === true) return false;
    interface Piece { pos: number; end: number; para: boolean; dom: HTMLElement }
    interface CellState { pieces: Piece[]; at: number; from: number; shift: number; cuts: { pos: number; page: number }[] }
    const cells: CellState[] = [];
    /** A cell's blocks in flow: a control inside one is transparent, so its own blocks are cut. */
    const piecesOf = (parent: PMNode, parentPos: number, pieces: Piece[]) => {
      parent.forEach((child, childOffset) => {
        const pos = parentPos + 1 + childOffset;
        if (child.type.name === "sdt_block") return piecesOf(child, pos, pieces);
        const dom = view.nodeDOM(pos) as HTMLElement | null;
        if (dom?.nodeType === 1) pieces.push({ pos, end: pos + child.nodeSize, para: child.type.name === "paragraph", dom });
      });
    };
    u.node.forEach((cell, cellOffset) => {
      const pieces: Piece[] = [];
      piecesOf(cell, u.pos + 1 + cellOffset, pieces);
      cells.push({ pieces, at: 0, from: pieces[0]?.pos ?? 0, shift: 0, cuts: [] });
    });
    const start = spacers.length;
    const k0 = k;
    const contentBottom = (c: CellState) => {
      const last = c.pieces[c.pieces.length - 1];
      return last ? rel(last.dom.getBoundingClientRect().bottom) + offset : top;
    };
    const pad = bottom - Math.max(top, ...cells.map(contentBottom));
    const zones: number[] = [];
    /** Cut cell c at the page edge: content below `limit` starts at `next`. */
    const cut = (c: CellState, limit: number, next: number, edge: number, prevStart: number) => {
      for (; c.at < c.pieces.length; c.at++, c.from = c.pieces[c.at]?.pos ?? 0) {
        const pc = c.pieces[c.at];
        if (!pc.para) {
          const t = rel(pc.dom.getBoundingClientRect().top) + offset + c.shift;
          const b = rel(pc.dom.getBoundingClientRect().bottom) + offset + c.shift;
          if (b <= limit + EPS) continue;
          if (t >= next - EPS) return false;
          // Taller than the room on a continuation page: it overflows there.
          if (c.cuts.length && t <= prevStart + EPS) continue;
          const h = next - t;
          spacers.push({ pos: pc.pos, kind: "block", height: h / scale });
          c.cuts.push({ pos: pc.pos, page: k });
          c.shift += h;
          c.at++;
          c.from = c.pieces[c.at]?.pos ?? 0;
          return true;
        }
        const from = Math.max(c.from, pc.pos + 1);
        const end = pc.end - 1;
        if (caret(end, -1).bottom + c.shift <= limit + EPS) continue;
        let lo = from;
        let hi = end;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (caret(mid, 1).bottom + c.shift > limit + EPS) hi = mid;
          else lo = mid + 1;
        }
        let split = lineStart(lo, from);
        // A line taller than the whole page body, at the top of the page: keep it and cut after it.
        if (split === from && caret(split, 1).top + c.shift <= prevStart + EPS) {
          split = nextLineStart(from, end);
          if (split >= end) continue;
        }
        const lineTop = caret(split, 1).top + c.shift;
        const h = next - lineTop;
        if (h <= 0) return false;
        const head = Math.min(h, Math.max(0, edge - lineTop - scale));
        spacers.push({ pos: split, kind: "inline", height: head / scale, tail: (h - head) / scale });
        c.cuts.push({ pos: split, page: k });
        c.shift += h;
        c.from = split;
        return true;
      }
      return false;
    };
    const splitHeaders: SplitHeader[] = [];
    /** Where the row's content starts on page k. */
    let curStart = atPageTop ? top : pageStart(k);
    for (let guard = 0; guard < 100; guard++) {
      const limit = limitWith(k);
      if (!cells.some((c) => contentBottom(c) + c.shift > limit + EPS)) break;
      const edge = paperEnd(k);
      const prevStart = curStart;
      const prev = k;
      const undo = snapshot();
      newPage(true);
      let rep = headerFor(u);
      if (rep && bodyEnd(k) - pageStart(k) - rep.height <= EPS) rep = null;
      const next = pageStart(k) + (rep?.height ?? 0);
      curStart = next;
      let any = false;
      for (const c of cells) any = cut(c, limit, next, edge, prevStart) || any;
      /** Whether some of cell c's content stays on the first page. */
      const stays = (c: CellState) => {
        const first = c.pieces[0];
        if (!first) return false;
        if (!c.cuts.length) return true;
        return c.cuts[0].pos > (first.para ? first.pos + 1 : first.pos);
      };
      if (guard === 0 && !atPageTop && (top > prevStart + EPS || hasNotes(k0)) && !cells.some(stays)) {
        // Nothing would stay on this page: move the row instead.
        spacers.length = start;
        undo();
        return false;
      }
      if (!any) {
        undo();
        if (guard === 0) return true;
        break;
      }
      // One zone for each paper edge crossed (pages of notes only can intervene).
      for (let q = prev; q < k; q++) {
        zones.push(q === prev ? limit : pageStart(q), q === k - 1 ? next : pageStart(q + 1), bodyEnd(q), q === prev ? edge : paperEnd(q));
      }
      if (rep) splitHeaders.push({ top: pageStart(k), rows: rep.rows });
    }
    if (k === k0) return false;
    // The row grows by the cells' spacers; what follows moves down by as much.
    const grown = Math.max(top, ...cells.map((c) => contentBottom(c) + c.shift)) + pad;
    offset += Math.max(0, grown - bottom);
    // Footnote references follow their cell's cuts.
    // A note too long for its page starts below the end of the row.
    let deferred = false;
    for (const r of refsIn(u, u.pos, u.end)) {
      const c = cells.find((x) => x.pieces.length && refs[r].pos >= x.pieces[0].pos && refs[r].pos < x.pieces[x.pieces.length - 1].end);
      const page = c?.cuts.filter((x) => x.pos <= refs[r].pos).at(-1)?.page ?? k0;
      const { id } = refs[r];
      deferred ||= carry.length > 0 || noteHeight(page, id) > bodyEnd(page) - pageStart(page) - (notesHeight(page) || separatorHeight(page)) + EPS;
      // With no room below the row for a line of it, it starts on the next page.
      if (deferred) place(id, k, grown);
      else place(id, page, pageStart(page));
    }
    splitRefs.add(u);
    const tableTop = u.table ? tableTops.get(u.table.pos) : undefined;
    if (u.table && tableTop !== undefined) {
      const headers = splitHeaders.map((h) => ({ top: (h.top - tableTop) / scale, rows: h.rows }));
      spacers.push({ pos: u.table.pos, kind: "clip", height: 0, zones: zones.map((z) => (z - tableTop) / scale), ...(headers.length && { headers }) });
    }
    return true;
  }

  /** Move unit i (and a keep-with-next chain before it) to the next page. */
  function moveWhole(i: number, top: number) {
    let j = i;
    // A note split or waiting: it could never share a page with what follows it.
    const unfinished = new Set([...carry, ...(pageNotes[k] ?? []).filter((n) => n.to)].map((n) => n.id));
    const keeps = (x: number) => !units[x].sectPr && units[x].page === k && units[x].kind === "p" && onOff(units[x].pPr, "w:keepNext") === true && !unitRefs[x].some((r) => unfinished.has(refs[r].id));
    // Word keeps nothing with the next across a section break, not even a continuous one.
    while (j > 0 && keeps(j - 1)) j--;
    // The chain's notes leave this page with it, except those referenced before it too.
    const before = j < i ? new Set(unitRefs.slice(0, j).flat().map((r) => refs[r].id)) : undefined;
    const moving = before ? new Set(unitRefs.slice(j, i).flat().map((r) => refs[r].id).filter((id) => !before.has(id))) : undefined;
    const leaves = (n: NoteSlice) => !n.continued && !!moving?.has(n.id);
    const otherNotes = (pageNotes[k] ?? []).some((n) => !leaves(n));
    if (j < i && ((units[j].top ?? 0) > pageStart(k) + EPS || otherNotes)) {
      // A chain from the section's first unit takes the section's start with it.
      if (j === 0 || units[j].startsSection) newSection = true;
      for (const n of (pageNotes[k] ?? []).filter(leaves)) placed.delete(n.id);
      if (pageNotes[k]) pageNotes[k] = pageNotes[k].filter((n) => !leaves(n));
      addSpacer(units[j].pos, "block", units[j].top!, () => unitLead(units[j]));
      // Re-run the chain on the new page.
      for (let x = j; x < i; x++) {
        units[x].top = (units[x].top ?? 0) + (spacers[spacers.length - 1].height * scale);
        units[x].page = k;
        commit(units[x], units[x].pos, units[x].end, measure(units[x]).bottom);
      }
      const { top: t2, bottom: b2 } = measure(units[i]);
      units[i].top = t2;
      units[i].page = k;
      // Where a note of the chain continues or sits on the page, nothing more may be forced on.
      if (units[i].kind === "p" && layoutParagraph(units[i], t2, b2, !carry.length && !hasNotes(k)) === "move") moveWhole(i, t2);
      return;
    }
    const u = units[i];
    addSpacer(u.pos, u.kind === "rows" ? "row" : "block", top, () => unitLead(u), u);
    u.page = k;
    u.top = measure(u).top;
    if (u.kind === "p") {
      let { top: t2, bottom: b2 } = measure(u);
      while (layoutParagraph(u, t2, b2, !hasNotes(k)) === "move") {
        const prev = spacers.at(-1);
        const before = spacers.length;
        addSpacer(u.pos, "block", t2, () => unitLead(u), u);
        if (prev && prev.pos === u.pos && prev.kind === "block" && spacers.length > before) {
          prev.height += spacers.pop()!.height;
        }
        u.page = k;
        ({ top: t2, bottom: b2 } = measure(u));
        u.top = t2;
      }
    }
  }

  /**
   * Lay out a paragraph that starts on page k. Returns "move" when the whole
   * paragraph should go to the next page instead.
   */
  function layoutParagraph(u: Unit, top: number, bottom: number, atPageTop = false): "ok" | "move" {
    const pPr = u.pPr ?? [];
    const start = u.pos + 1;
    const end = u.pos + u.node.nodeSize - 1;
    const breaks = pageBreakPositions(u.node, start);
    const widowControl = onOff(pPr, "w:widowControl") !== false;
    const keepLines = onOff(pPr, "w:keepLines") === true;
    if (!breaks.length && fitsWhole(bottom, refsIn(u, start, end))) {
      commit(u, start, end, bottom);
      return "ok";
    }
    const canMove = !atPageTop && (top > pageStart(k) + EPS || hasNotes(k));
    if (start === end) return canMove ? "move" : "ok";

    // Where the visible content ends: a page break there ends the paragraph.
    let shownEnd = end;
    for (let i = u.node.childCount - 1; i >= 0 && isUnshown(u.node.child(i)); i--) shownEnd -= u.node.child(i).nodeSize;

    let from = start;
    for (let guard = 0; guard < 500; guard++) {
      const forcedAt = breaks.find((b) => b > from);
      const segEnd = forcedAt ?? end;
      const last = lineBox(from, segEnd);
      if (fitsAt(last.top, last.bottom, refsIn(u, from, segEnd))) {
        commit(u, from, segEnd, last.bottom);
        if (forcedAt === undefined) return "ok";
        // Forced page break: what follows starts the next page.
        if (forcedAt >= shownEnd) {
          forceNext = "page";
          return "ok";
        }
        addSpacer(forcedAt, "inline", caret(forcedAt, 1).top, () => lineLead(u, forcedAt, end));
        from = forcedAt;
        continue;
      }
      if (keepLines && from === start && canMove) return "move";

      // First position whose line overflows the page (with the notes referenced up to it).
      let lo = from;
      let hi = segEnd;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const c = caret(mid, 1);
        if (!fitsAt(c.top, c.bottom, refsIn(u, from, mid + 1))) hi = mid;
        else lo = mid + 1;
      }
      let split = lineStart(lo, from);
      const firstTop = caret(from, 1).top;
      const splitTop = caret(split, 1).top;
      if (split <= from || splitTop <= firstTop + EPS) {
        // Not even one line fits.
        if (from === start && canMove) return "move";
        // At the top of a page, the line is taller than the page: keep it (it overflows) and go on after it.
        const next = nextLineStart(from, segEnd);
        if (next >= segEnd) {
          commit(u, from, end, lineBox(from, end).bottom);
          return "ok";
        }
        split = next;
      }
      if (widowControl && from === start) {
        const linesBefore = countLines(from, split);
        const linesAfter = countLines(split, segEnd);
        if (linesBefore < 2 && canMove) return "move";
        if (linesAfter < 2 && linesBefore >= 3) {
          // Pull one more line to the next page so it is not a widow.
          const prevTop = caret(split, -1).top;
          let a = from;
          let b = split - 1;
          while (a < b) {
            const mid = (a + b) >> 1;
            if (caret(mid, 1).top >= prevTop - EPS) b = mid;
            else a = mid + 1;
          }
          if (a > from) split = a;
        } else if (linesAfter < 2 && canMove) {
          return "move";
        }
      }
      commit(u, from, split, lineBox(from, split).bottom);
      addSpacer(split, "inline", caret(split, 1).top, () => lineLead(u, split, segEnd));
      from = split;
    }
    return "ok";
  }

  /**
   * The line that ends at `end` (not before `from`). Its last thing can be a
   * reference mark, raised above the text: the text reaches further down.
   */
  function lineBox(from: number, end: number): { top: number; bottom: number } {
    const last = caret(end, -1);
    if (end <= from) return last;
    const first = caret(lineStart(end - 1, from), 1);
    return { top: Math.min(first.top, last.top), bottom: Math.max(first.bottom, last.bottom) };
  }

  /** The first position after `from`'s line (up to `max`). */
  function nextLineStart(from: number, max: number): number {
    const top = caret(from, 1).top;
    let a = from + 1;
    let b = max;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (caret(mid, 1).top > top + EPS) b = mid;
      else a = mid + 1;
    }
    return a;
  }

  /** The first position (not before `min`) on the same line as `pos`. */
  function lineStart(pos: number, min: number): number {
    const top = caret(pos, 1).top;
    let a = min;
    let b = pos;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (caret(mid, 1).top >= top - EPS) b = mid;
      else a = mid + 1;
    }
    return a;
  }

  /** Number of lines from the line of `a` to the line ending at `b`. */
  function countLines(a: number, b: number): number {
    if (b <= a) return 0;
    const t1 = caret(a, 1);
    const t2 = caret(b, -1);
    const lh = Math.max(1, t1.bottom - t1.top);
    return Math.round((t2.top - t1.top) / lh) + 1;
  }

  if (!pages.length) pages.push({ section: 0, sectionStart: true, top: 0, geometry: geoOf(0) });
  // All endnotes not drawn yet, those of a suppressed last section included.
  if (units.length) flushEndnotes(units.length - 1, measure(units[units.length - 1]).bottom, forceNext === "page");
  notePages(); // what is left of the last notes
  const footnotes: NoteSlice[][] = pages.map((_, i) => (pageNotes[i] ?? []).map(({ h: _h, ...slice }) => slice));
  return { pages, footnotes, endnotes: pages.map((_, i) => pageEndnotes[i] ?? []), sections, spacers: spacers.sort((a, b) => a.pos - b.pos) };
}

/** Positions just after each page-break atom in a paragraph. */
function pageBreakPositions(p: PMNode, contentStart: number): number[] {
  const out: number[] = [];
  p.forEach((child, offset) => {
    const a = child.attrs.a;
    if (child.type.name === "break" && a && typeof a === "object" && !Array.isArray(a) && Object.hasOwn(a, "w:type") && (a as Record<string, unknown>)["w:type"] === "page") {
      out.push(contentStart + offset + child.nodeSize);
    }
  });
  return out;
}

function collectUnits(view: EditorView, ctx: DocumentContext): Unit[] {
  const units: Unit[] = [];
  // The body's blocks, including those inside content controls (sections.ts).
  for (const { node, pos } of bodyBlocks(view.state.doc)) {
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    if (!dom || dom.nodeType !== 1) continue;
    if (node.type.name === "paragraph") {
      const pPr = effectivePPr(ctx, node);
      units.push({ kind: "p", pos, end: pos + node.nodeSize, node, doms: [dom], pPr, sectPr: getProp(node.attrs.pPr as PropList | null, "w:sectPr") });
    } else if (node.type.name === "table") {
      const cols = gridCols(node);
      // Leading rows marked as header rows repeat on each page the table
      // continues to (not for floating tables, or a table of only header rows).
      let headerRows = 0;
      while (headerRows < node.childCount && onOff(node.child(headerRows).attrs.trPr as PropList | null, "w:tblHeader") === true) headerRows++;
      if (headerRows === node.childCount || getProp(node.attrs.tblPr as PropList, "w:tblpPr")) headerRows = 0;
      const header: Unit[] = [];
      // Rows joined by vertical merges move together.
      let group: Unit | null = null;
      let index = 0;
      node.forEach((row, rowOffset) => {
        const isHeader = index++ < headerRows;
        const rowPos = pos + 1 + rowOffset;
        const rowDom = view.nodeDOM(rowPos) as HTMLElement | null;
        if (!rowDom) return;
        const continues = rowContinuesMerge(row);
        if (group && continues) {
          group.doms.push(rowDom);
          group.end = rowPos + row.nodeSize;
        } else {
          group = { kind: "rows", pos: rowPos, end: rowPos + row.nodeSize, node: row, doms: [rowDom], cols, table: { pos, dom } };
          if (isHeader) header.push(group);
          else if (header.length) group.header = header;
          units.push(group);
        }
      });
    } else {
      units.push({ kind: "block", pos, end: pos + node.nodeSize, node, doms: [dom] });
    }
  }
  return units;
}

function rowContinuesMerge(row: PMNode): boolean {
  let cont = false;
  row.forEach((cell) => {
    const vm = getProp(cell.attrs.tcPr as PropList | null, "w:vMerge");
    if (vm && (attr(vm, "w:val") ?? "continue") === "continue") cont = true;
  });
  return cont;
}

function gridCols(table: PMNode): number {
  const grid = elements(table.attrs.tblGrid as XElement | null).length;
  if (grid) return grid;
  let n = 0;
  table.firstChild?.forEach((cell) => (n += parseInt(getPropVal(cell.attrs.tcPr as PropList | null, "w:gridSpan") ?? "1", 10) || 1));
  return Math.max(1, n);
}
