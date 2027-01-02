/**
 * Page frames behind the text: white pages, headers and footers.
 *
 * Headers/footers are renders of their parts (header1.xml, ...) with PAGE /
 * NUMPAGES fields filled in per page. The one being edited (see story.ts) is
 * left empty here: its editor sits above the body at the same place.
 */
import { DOMSerializer, type Node as PMNode, Fragment } from "prosemirror-model";
import { formatNumber, type XElement, attr, isElement, textContent, getProp, twipsToPt } from "@essman/ooxml";
import { schema, findImageRef, strutSizePt } from "@essman/model";
import { type EssmanDocument, type DocumentContext, type HeaderFooterType, type SectionInfo, sectionInfo, readStory, convertNoteBlocks } from "@essman/docx";
import type { LayoutResult, NoteCursor, NoteSlice } from "./pagination.js";
import type { PageGeometry } from "./stylesheet.js";
import { paragraphTabStops, effectivePPr } from "./format.js";
import { TAB_DATA_ATTR, fitTabs, type TabData } from "./tabs.js";
import { applyAnchor, placePageAnchors } from "./nodeviews.js";
import { displayableMedia, pictureUrl, revokePictureUrl } from "./picture-url.js";
import type { PageInfo } from "./pagination.js";
import { anchorFrameOf } from "./sections.js";
import { tableVerticalMerges } from "./layout.js";

export interface FramesHost {
  document(): EssmanDocument;
  context(): DocumentContext;
  geometry(): PageGeometry;
  gapPx(): number;
  tabSheet(): CSSStyleSheet;
  tabScope: string;
  /** The number shown for a footnote (see notes.ts). */
  footnoteLabel(id: string): string;
  endnoteLabel(id: string): string;
}

export type NoteKind = "footnote" | "endnote";

const PX = 96 / 72;

export class PageFrames {
  readonly el: HTMLElement;
  private frames: HTMLElement[] = [];
  private partCache = new Map<string, PMNode[]>();
  private mediaUrls = new Map<string, string>();
  /** Measured height (px) of each header/footer part, excluding floating pictures. */
  private partHeights = new Map<string, number>();
  /** Measured height (px) of each note (and "#separator" / "#continuationSeparator"), by kind, id and page geometry. */
  private noteHeights = new Map<string, number>();
  private noteCache = new Map<string, PMNode[]>();
  /** What fitNote measured, by page geometry, kind, note and start. */
  private noteCuts = new Map<string, { height: number; cuts?: NoteCursor[]; at: number[] }>();
  private infoCache = new WeakMap<object, SectionInfo[]>();
  private lastKey = "";
  /** The header/footer being edited elsewhere: its box is left empty. */
  private held?: { page: number; kind: "header" | "footer" };

  constructor(private surface: HTMLElement, private host: FramesHost) {
    this.el = surface.ownerDocument.createElement("div");
    this.el.className = "essman-frames";
    this.el.dataset.tabScope = host.tabScope;
    this.el.setAttribute("aria-hidden", "true");
    surface.prepend(this.el);
  }

  /** Redraw on the next render (geometry or gap changed). Keeps image URLs alive. */
  refresh() {
    this.lastKey = "";
    this.partHeights.clear();
    this.noteHeights.clear();
    this.noteCuts.clear();
  }

  /** Forget one header/footer part's content (after it was edited). */
  invalidatePart(part: string) {
    this.partCache.delete(part);
    for (const k of [...this.partHeights.keys()]) if (k.startsWith(`${part}@`)) this.partHeights.delete(k);
    this.lastKey = "";
  }

  /** Leave page `page`'s header or footer box empty (it is being edited), or stop. */
  hold(target: { page: number; kind: "header" | "footer" } | undefined) {
    this.held = target;
    this.lastKey = "";
  }

  /**
   * Which header/footer page k shows: the part (if any, after inheritance
   * from earlier sections), and the reference type and section that would
   * declare one.
   */
  slotAt(layout: LayoutResult, k: number, kind: "header" | "footer"): { part?: string; type: HeaderFooterType; section: number; number: string } | undefined {
    const page = layout.pages[k];
    if (!page) return undefined;
    const d = this.host.document();
    const infos = layout.sections.map((s) => sectionInfo(d, s));
    const numbers = pageNumbers(layout, infos);
    const { value, text } = numbers[k];
    const evenOdd = this.host.context().evenAndOddHeaders;
    return {
      part: pickPart(infos, page.section, kind, page.sectionStart, evenOdd, value),
      type: slotType(infos[page.section], page.sectionStart, evenOdd, value),
      section: page.section,
      number: text,
    };
  }

  /** Header/footer distance from the paper edge of page k's section, in points. */
  distanceAt(layout: LayoutResult, k: number, kind: "header" | "footer"): number {
    const page = layout.pages[k];
    return distance(page ? layout.sections[page.section] : undefined, kind);
  }

  /** Forget cached header/footer content and pictures (after the package changes). */
  invalidate() {
    this.partCache.clear();
    this.partHeights.clear();
    this.noteCache.clear();
    this.noteHeights.clear();
    this.noteCuts.clear();
    for (const u of this.mediaUrls.values()) revokePictureUrl(u);
    this.mediaUrls.clear();
    this.lastKey = "";
  }

  render(layout: LayoutResult) {
    const gap = this.host.gapPx();
    const n = layout.pages.length;
    const last = layout.pages[n - 1];
    this.surface.style.minHeight = `${last.top + last.geometry.heightPt * PX}px`;

    const d = this.host.document();
    const ctx = this.host.context();
    const infos = layout.sections.map((s) => sectionInfo(d, s));
    const numbers = pageNumbers(layout, infos);
    const noteLabels = [
      layout.footnotes.map((slices) => slices.map((s) => this.host.footnoteLabel(s.id))),
      layout.endnotes.map((blocks) => blocks.flatMap((b) => b.notes.map((s) => this.host.endnoteLabel(s.id)))),
    ];
    // Which headers each section shows: a collaborator can change that in the body alone.
    const slots = infos.map((s) => [s.titlePg, s.headers, s.footers]);
    const key = JSON.stringify([n, gap, layout.pages, numbers, slots, layout.footnotes, layout.endnotes, noteLabels, this.held]);
    if (key === this.lastKey) return;
    this.lastKey = key;

    while (this.frames.length < n) {
      const f = this.surface.ownerDocument.createElement("div");
      f.className = "essman-frame";
      this.el.appendChild(f);
      this.frames.push(f);
    }
    while (this.frames.length > n) this.frames.pop()!.remove();

    this.frames.forEach((f, i) => {
      const page = layout.pages[i];
      const g = page.geometry;
      // Pages of different widths are centred over the page element.
      Object.assign(f.style, { top: `${page.top}px`, height: `${g.heightPt * PX}px`, width: `${g.widthPt}pt`, left: `calc(50% - ${g.widthPt / 2}pt)`, right: "auto" });
      f.replaceChildren();
      const fields = { page: numbers[i].text, numPages: String(n) };
      for (const kind of ["header", "footer"] as const) {
        const part = pickPart(infos, page.section, kind, page.sectionStart, ctx.evenAndOddHeaders, numbers[i].value);
        if (!part) continue;
        const box = this.surface.ownerDocument.createElement("div");
        box.className = `essman-hf essman-${kind}`;
        const dist = distance(infos[page.section]?.sectPr, kind);
        Object.assign(box.style, {
          left: `${g.marginLeftPt}pt`,
          right: `${g.marginRightPt}pt`,
          [kind === "header" ? "top" : "bottom"]: `${dist}pt`,
        });
        f.appendChild(box);
        if (this.held?.page === i && this.held.kind === kind) {
          box.classList.add("essman-hf-held");
          continue;
        }
        box.appendChild(this.renderPart(part, fields, ctx, g));
        // The frame's height is set above, so the scale needs no rounded measurement.
        const paper = f.getBoundingClientRect();
        placePageAnchors(box, () => ({ page: g, paperTop: paper.top, scale: paper.height / (g.heightPt * PX) || 1 }));
      }
      const notes = layout.footnotes[i] ?? [];
      if (notes.length) {
        // Footnotes sit at the bottom of the body, above the bottom margin (and a tall footer).
        const box = this.noteBox(g);
        box.style.bottom = `calc(${g.marginBottomPt}pt + ${this.extents(layout.pages, i, layout.sections).bottom}px)`;
        f.appendChild(box);
        this.fillNotes(box, "footnote", notes, ctx, g);
      }
      // Endnotes follow the text, where pagination found room for them.
      for (const block of layout.endnotes[i] ?? []) {
        const box = this.noteBox(g);
        box.classList.add("essman-endnotes");
        box.style.top = `${block.top}px`;
        f.appendChild(box);
        this.fillNotes(box, "endnote", block.notes, ctx, g);
      }
    });
    fitTabs(this.el, this.host.tabSheet());
  }

  /** The separator and the notes of one page, in `box`. */
  private fillNotes(box: HTMLElement, kind: NoteKind, notes: NoteSlice[], ctx: DocumentContext, g: PageGeometry) {
    box.appendChild(this.renderNote(kind, { type: notes[0]?.continued ? this.continuationType(kind) : "separator" }, ctx, g));
    for (const slice of notes) {
      const note = this.renderNote(kind, { id: slice.id }, ctx, g);
      if (slice.continued) note.dataset.continued = "true";
      // Attached first: slicing reads computed styles.
      box.appendChild(note);
      sliceNoteDom(note, slice.from, slice.to);
    }
  }

  /** Height (px) of a note's content on a page of geometry `g`. */
  noteHeight(id: string, g = this.host.geometry(), kind: NoteKind = "footnote"): number {
    return this.measureNote(kind, { id }, g);
  }

  /** Height (px) of the separator above the notes of a page of geometry `g`. */
  separatorHeight(g = this.host.geometry(), kind: NoteKind = "footnote"): number {
    return this.measureNote(kind, { type: "separator" }, g);
  }

  /** Height (px) of the separator above a continued note. */
  continuationSeparatorHeight(g = this.host.geometry(), kind: NoteKind = "footnote"): number {
    return this.measureNote(kind, { type: this.continuationType(kind) }, g);
  }

  private continuationType(kind: NoteKind): string {
    return this.noteBlocks(kind, { type: "continuationSeparator" }).length ? "continuationSeparator" : "separator";
  }

  /**
   * The most of note `id` from `from` that fits in `maxPx` on geometry `g`,
   * cut between lines or blocks (see NoteMetrics.fit). Each cut is measured as
   * render() draws it.
   */
  fitNote(id: string, g: PageGeometry, from: NoteCursor | undefined, maxPx: number, atLeastOne: boolean, kind: NoteKind = "footnote"): { height: number; next: NoteCursor | null } {
    const key = `${frameKey(g)}|${kind}|${id}|${from?.block ?? 0}:${from?.offset ?? 0}`;
    let known = this.noteCuts.get(key);
    if (known && known.height <= maxPx + 0.5) return { height: known.height, next: null };
    let whole: HTMLElement | undefined;
    /** Lay out [from, to) in `box` and hand it to `read`. */
    const slice = <T>(box: HTMLElement, to: NoteCursor | undefined, read: (note: HTMLElement) => T): T => {
      whole ??= this.renderNote(kind, { id }, this.host.context(), g);
      const note = whole.cloneNode(true) as HTMLElement;
      box.replaceChildren(note);
      sliceNoteDom(note, from, to);
      fitTabs(box, this.host.tabSheet());
      return read(note);
    };
    const heightOf = (note: HTMLElement) => note.offsetHeight + lastMarginBottom(note);
    return this.measuring(g, (box) => {
      if (!known) this.noteCuts.set(key, (known = { height: slice(box, undefined, heightOf), at: [] }));
      if (known.height <= maxPx + 0.5) return { height: known.height, next: null };
      const cuts = (known.cuts ??= slice(box, undefined, (note) => {
        const out: NoteCursor[] = [];
        [...note.children].forEach((el, i) => {
          const block = (from?.block ?? 0) + i;
          if (i) out.push({ block, offset: 0 });
          if (el.tagName !== "P") return;
          for (const offset of lineStarts(el as HTMLElement)) out.push({ block, offset: offset + (i ? 0 : (from?.offset ?? 0)) });
        });
        return out;
      }));
      const at = (i: number) => (known!.at[i] ??= slice(box, cuts[i], heightOf));
      // The last cut that fits.
      let lo = 0;
      let hi = cuts.length;
      let best: number | undefined;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (at(mid) <= maxPx + 0.5) {
          best = mid;
          lo = mid + 1;
        } else hi = mid;
      }
      if (best !== undefined) return { height: at(best), next: cuts[best] };
      if (!atLeastOne) return { height: 0, next: from ?? { block: 0, offset: 0 } };
      return cuts.length ? { height: at(0), next: cuts[0] } : { height: known.height, next: null };
    });
  }

  /** Measure in a hidden notes box of a page of geometry `g`, with its own tab widths. */
  private measuring<T>(g: PageGeometry, read: (box: HTMLElement) => T): T {
    const box = this.measureBox(g);
    this.el.appendChild(box);
    try {
      return read(box);
    } finally {
      box.replaceChildren();
      fitTabs(box, this.host.tabSheet()); // no tabs left: drops the box's rules
      box.remove();
    }
  }

  /** A hidden notes box with the width it has on a page of geometry `g`. */
  private measureBox(g: PageGeometry): HTMLElement {
    const box = this.noteBox(g);
    // Its own scope: the frames' rules collapse tabs not sized under it.
    box.dataset.tabScope = `${this.host.tabScope}-measure`;
    // The frames element is as wide as the widest page, so set the width the
    // box has on its own page rather than leaving it to the right margin.
    Object.assign(box.style, { width: `${anchorFrameOf(g).contentWidthPt}pt`, right: "auto", top: "0", visibility: "hidden" });
    return box;
  }

  private noteBox(g = this.host.geometry()): HTMLElement {
    const box = this.surface.ownerDocument.createElement("div");
    box.className = "essman-hf essman-notes";
    Object.assign(box.style, { left: `${g.marginLeftPt}pt`, right: `${g.marginRightPt}pt` });
    return box;
  }

  private notePart(kind: NoteKind, ctx: DocumentContext): string | undefined {
    return kind === "footnote" ? ctx.footnotesPart : ctx.endnotesPart;
  }

  private noteBlocks(kind: NoteKind, which: { id: string } | { type: string }): PMNode[] {
    const key = `${kind}:${"id" in which ? which.id : `#${which.type}`}`;
    let blocks = this.noteCache.get(key);
    if (!blocks) {
      const part = this.notePart(kind, this.host.context());
      blocks = (part && convertNoteBlocks(this.host.document().pkg, part, which)) || [];
      this.noteCache.set(key, blocks);
    }
    return blocks;
  }

  private renderNote(kind: NoteKind, which: { id: string } | { type: string }, ctx: DocumentContext, g = this.host.geometry()): HTMLElement {
    const wrap = this.surface.ownerDocument.createElement("div");
    wrap.className = "id" in which ? "essman-note" : "essman-note-separator";
    if ("id" in which) wrap.dataset[kind === "footnote" ? "note" : "endnote"] = which.id;
    const part = this.notePart(kind, ctx) ?? "";
    const label = !("id" in which) ? "" : kind === "footnote" ? this.host.footnoteLabel(which.id) : this.host.endnoteLabel(which.id);
    wrap.appendChild(this.renderBlocks(this.noteBlocks(kind, which), part, { page: "", numPages: "" }, ctx, g, label));
    return wrap;
  }

  private measureNote(kind: NoteKind, which: { id: string } | { type: string }, g: PageGeometry): number {
    // As in partHeight: text wraps differently in sections of other widths, and
    // floating pictures move with the page's width and margins.
    const key = `${kind}:${"id" in which ? which.id : `#${which.type}`}@${frameKey(g)}`;
    const cached = this.noteHeights.get(key);
    if (cached !== undefined) return cached;
    const h = this.measuring(g, (box) => {
      const note = this.renderNote(kind, which, this.host.context(), g);
      box.appendChild(note);
      fitTabs(box, this.host.tabSheet());
      return note.offsetHeight + lastMarginBottom(note);
    });
    this.noteHeights.set(key, h);
    return h;
  }

  /**
   * How far page k's header and footer push its body beyond the margins, in
   * px: Word starts the body below the header when the header is taller than
   * the space above the top margin (and likewise for the footer), unless the
   * margin is negative ("exactly"). Floating pictures do not count.
   */
  extents(pages: PageInfo[], k: number, sections: (XElement | undefined)[]): { top: number; bottom: number } {
    const d = this.host.document();
    const ctx = this.host.context();
    let infos = this.infoCache.get(sections);
    if (!infos) {
      infos = sections.map((s) => sectionInfo(d, s));
      this.infoCache.set(sections, infos);
    }
    const page = pages[k];
    const g = page.geometry;
    const numbers = pageNumbers({ pages: pages.slice(0, k + 1), footnotes: [], endnotes: [], sections, spacers: [] }, infos);
    const pageNumber = numbers[k].value;
    const sectPr = infos[page.section]?.sectPr;
    const mar = (sectPr?.c ?? []).find((c): c is XElement => typeof c !== "string" && c.n === "w:pgMar");
    const out = { top: 0, bottom: 0 };
    for (const kind of ["header", "footer"] as const) {
      const exact = (attr(mar, kind === "header" ? "w:top" : "w:bottom") ?? "").startsWith("-");
      const part = exact ? undefined : pickPart(infos, page.section, kind, page.sectionStart, ctx.evenAndOddHeaders, pageNumber);
      if (!part) continue;
      const reach = distance(sectPr, kind) * PX + this.partHeight(part, kind, ctx, g);
      const margin = (kind === "header" ? g.marginTopPt : g.marginBottomPt) * PX;
      out[kind === "header" ? "top" : "bottom"] = Math.max(0, reach - margin);
    }
    return out;
  }

  private partHeight(part: string, kind: "header" | "footer", ctx: DocumentContext, g: PageGeometry): number {
    // Text wraps differently in sections of other widths, and floating pictures
    // move with the page's width and margins.
    const frame = anchorFrameOf(g);
    const key = `${part}@${frame.contentWidthPt.toFixed(1)}:${frame.marginLeftPt.toFixed(1)}:${frame.pageWidthPt.toFixed(1)}`;
    const cached = this.partHeights.get(key);
    if (cached !== undefined) return cached;
    const box = this.surface.ownerDocument.createElement("div");
    box.className = `essman-hf essman-${kind}`;
    Object.assign(box.style, { left: `${g.marginLeftPt}pt`, right: `${g.marginRightPt}pt`, top: "0", visibility: "hidden" });
    // Field results change little in width; any page number will do.
    box.appendChild(this.renderPart(part, { page: "1", numPages: "1" }, ctx, g));
    this.el.appendChild(box);
    // The bottom of the last block in flow (floats and absolute pictures excluded).
    let h = 0;
    for (const c of box.children) {
      const el = c as HTMLElement;
      const mb = parseFloat(getComputedStyle(el).marginBottom) || 0;
      h = Math.max(h, el.offsetTop + el.offsetHeight + mb);
    }
    box.remove();
    this.partHeights.set(key, h);
    return h;
  }

  private renderPart(part: string, fields: { page: string; numPages: string }, ctx: DocumentContext, g: PageGeometry): Node {
    let blocks = this.partCache.get(part);
    if (!blocks) {
      blocks = [];
      readStory(this.host.document().pkg, part).forEach((b) => blocks!.push(b));
      this.partCache.set(part, blocks);
    }
    return this.renderBlocks(blocks, part, fields, ctx, g);
  }

  /** Render blocks of a story part (header, footer, note) drawn on a page of geometry `g`. `noteLabel` fills w:footnoteRef / w:endnoteRef. */
  private renderBlocks(blocks: PMNode[], part: string, fields: { page: string; numPages: string }, ctx: DocumentContext, g: PageGeometry, noteLabel = ""): Node {
    const filled = blocks.map((b) => fillFields(b, fields));
    const serializer = new DOMSerializer(
      {
        ...DOMSerializer.nodesFromSchema(schema),
        opaque_inline: (node: PMNode) => this.renderInline(node, part, g, noteLabel),
      },
      DOMSerializer.marksFromSchema(schema),
    );
    const frag = serializer.serializeFragment(Fragment.fromArray(filled), { document: this.surface.ownerDocument });
    // Tabs: wrap "\t" and attach each paragraph's stops, as in the body.
    const paras = [...frag.querySelectorAll("p")];
    const allParas: PMNode[] = [];
    for (const b of filled) {
      if (b.type.name === "paragraph") allParas.push(b);
      else b.descendants((n) => (n.type.name === "paragraph" ? (allParas.push(n), false) : true));
    }
    paras.forEach((p, i) => {
      const node = allParas[i];
      if (!node) return;
      const strut = node.childCount ? strutSizePt(node) : undefined;
      if (strut !== undefined) p.style.fontSize = `${strut}pt`;
      if (!p.textContent?.includes("\t")) return;
      wrapTabs(p);
      const ind = getProp(effectivePPr(ctx, node), "w:ind");
      const data: TabData = {
        stops: paragraphTabStops(ctx, node),
        defaultStop: ctx.defaultTabStopPt,
        hangingStop: attr(ind, "w:hanging") ? twipsToPt(attr(ind, "w:left") ?? "0") : undefined,
      };
      p.setAttribute(TAB_DATA_ATTR, JSON.stringify(data));
    });
    // Vertically merged table cells: headers, footers and notes do not run layoutPlugin.
    const tableDoms = [...frag.querySelectorAll("table")];
    const tableNodes: PMNode[] = [];
    for (const b of filled) {
      if (b.type.name === "table") tableNodes.push(b);
      b.descendants((n) => { if (n.type.name === "table") tableNodes.push(n); return true; });
    }
    tableDoms.forEach((tbl, i) => {
      const node = tableNodes[i];
      if (!node) return;
      const rows = tbl.querySelectorAll(":scope > tbody > tr");
      for (const m of tableVerticalMerges(node)) {
        const td = rows[m.row]?.children[m.cell] as HTMLElement | undefined;
        if (!td) continue;
        if (m.cont) td.classList.add("essman-vmerge-cont");
        else if (m.span) td.setAttribute("rowspan", String(m.span));
      }
    });
    return frag;
  }

  private renderInline(node: PMNode, part: string, g: PageGeometry, noteLabel = ""): HTMLElement {
    const x = node.attrs.x as XElement;
    const doc = this.surface.ownerDocument;
    if (!isElement(x)) {
      const { dom } = DOMSerializer.renderSpec(doc, node.type.spec.toDOM!(node));
      return dom as HTMLElement;
    }
    if (x.n === "w:footnoteRef" || x.n === "w:endnoteRef") {
      const span = doc.createElement("span");
      span.className = "essman-opaque essman-note-ref";
      span.dataset.note = noteLabel;
      return span;
    }
    if (x.n === "w:separator" || x.n === "w:continuationSeparator") {
      const span = doc.createElement("span");
      span.className = x.n === "w:separator" ? "essman-note-sep" : "essman-note-sep essman-note-sep-cont";
      return span;
    }
    const ref = findImageRef(x);
    if (ref) {
      const key = `${part}#${ref.rId}`;
      let url = this.mediaUrls.get(key);
      if (!url) {
        const media = displayableMedia(this.host.document(), ref.rId, part);
        if (media) {
          url = pictureUrl(media);
          this.mediaUrls.set(key, url);
        }
      }
      const img = doc.createElement("img");
      if (url) img.src = url;
      if (ref.widthPt) img.style.width = `${ref.widthPt}pt`;
      if (ref.heightPt) img.style.height = `${ref.heightPt}pt`;
      const span = doc.createElement("span");
      span.className = "essman-opaque essman-picture";
      span.appendChild(img);
      applyAnchor(span, x, anchorFrameOf(g));
      return span;
    }
    const { dom } = DOMSerializer.renderSpec(doc, node.type.spec.toDOM!(node));
    return dom as HTMLElement;
  }

  destroy() {
    this.invalidate();
    this.el.remove();
  }
}

let headerTabIds = 0;

function wrapTabs(root: HTMLElement) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) if ((n.textContent ?? "").includes("\t")) texts.push(n as Text);
  for (const t of texts) {
    const parts = t.data.split(/(\t)/);
    const frag = root.ownerDocument.createDocumentFragment();
    for (const part of parts) {
      if (!part) continue;
      if (part === "\t") {
        const s = root.ownerDocument.createElement("span");
        s.className = "essman-tab";
        s.dataset.tab = `hf${++headerTabIds}`;
        s.textContent = "\t";
        frag.appendChild(s);
      } else frag.appendChild(root.ownerDocument.createTextNode(part));
    }
    t.replaceWith(frag);
  }
}

function distance(sectPr: XElement | undefined, kind: "header" | "footer"): number {
  const mar = (sectPr?.c ?? []).find((c): c is XElement => typeof c !== "string" && c.n === "w:pgMar");
  const v = attr(mar, kind === "header" ? "w:header" : "w:footer");
  return v ? twipsToPt(v) : 36;
}

/** What of a page's geometry changes how a note is laid out. */
function frameKey(g: PageGeometry): string {
  const frame = anchorFrameOf(g);
  return `${frame.contentWidthPt.toFixed(1)}:${frame.marginLeftPt.toFixed(1)}:${frame.pageWidthPt.toFixed(1)}`;
}

function textNodes(el: HTMLElement): Text[] {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) out.push(n as Text);
  return out;
}

/** Text offsets in a laid-out paragraph at which its second and later lines start. */
function lineStarts(p: HTMLElement): number[] {
  const out: number[] = [];
  const range = p.ownerDocument.createRange();
  let before = 0;
  let line: { top: number; bottom: number } | undefined;
  for (const t of textNodes(p)) {
    for (let i = 0; i < t.length; i++) {
      range.setStart(t, i);
      range.setEnd(t, i + 1);
      const r = range.getClientRects()[0];
      if (!r || !r.height) continue;
      // A new line barely overlaps the one before. Superscripts and subscripts
      // overlap it mostly, whichever of them or the text comes first.
      if (line && Math.min(r.bottom, line.bottom) - Math.max(r.top, line.top) < Math.min(r.height, line.bottom - line.top) / 2) {
        out.push(before + i);
        line = undefined;
      }
      line = { top: Math.min(r.top, line?.top ?? r.top), bottom: Math.max(r.bottom, line?.bottom ?? r.bottom) };
    }
    before += t.length;
  }
  return out;
}

/**
 * Keep only [from, to) of a rendered note. The rest is removed, not
 * clipped: clipped text would still be in the PDF.
 */
function sliceNoteDom(note: HTMLElement, from?: NoteCursor, to?: NoteCursor) {
  const blocks = [...note.children] as HTMLElement[];
  const point = (el: HTMLElement, offset: number): [Node, number] => {
    for (const t of textNodes(el)) {
      if (offset < t.length) return [t, offset];
      offset -= t.length;
    }
    return [el, el.childNodes.length];
  };
  const remove = (start: [Node, number], end: [Node, number]) => {
    const range = note.ownerDocument.createRange();
    range.setStart(...start);
    range.setEnd(...end);
    range.deleteContents();
  };
  // The end first: the offsets of `from` count from the start of the block.
  if (to) {
    const el = blocks[to.block];
    if (el && to.offset > 0) {
      remove(point(el, to.offset), [el, el.childNodes.length]);
      el.style.paddingBottom = "0";
      // The last line kept is not the paragraph's last.
      // Computed: the alignment can come from the paragraph's style.
      if (getComputedStyle(el).textAlign === "justify") el.style.textAlignLast = "justify";
    }
    for (const b of blocks.slice(to.block + (to.offset > 0 ? 1 : 0))) b.remove();
  }
  if (from) {
    const el = blocks[from.block];
    if (el && from.offset > 0) {
      remove([el, 0], point(el, from.offset));
      el.style.paddingTop = "0";
      el.style.textIndent = "0";
    }
    for (const b of blocks.slice(0, from.block)) b.remove();
  }
}

function lastMarginBottom(el: HTMLElement): number {
  const last = el.lastElementChild as HTMLElement | null;
  return last ? parseFloat(getComputedStyle(last).marginBottom) || 0 : 0;
}

/** The header/footer reference type a page uses. */
function slotType(info: SectionInfo | undefined, firstOfSection: boolean, evenOdd: boolean, pageNumber: number): HeaderFooterType {
  if (info?.titlePg && firstOfSection) return "first";
  if (evenOdd && pageNumber % 2 === 0) return "even";
  return "default";
}

/** Choose the header/footer part for a page, with Word's inheritance between sections. */
function pickPart(infos: SectionInfo[], section: number, kind: "header" | "footer", firstOfSection: boolean, evenOdd: boolean, pageNumber: number): string | undefined {
  const info = infos[section];
  if (!info) return undefined;
  const type = slotType(info, firstOfSection, evenOdd, pageNumber);
  for (let s = section; s >= 0; s--) {
    const refs = kind === "header" ? infos[s].headers : infos[s].footers;
    if (refs[type]) return refs[type];
  }
  return undefined;
}

/**
 * Page numbers, honouring w:pgNumType start and format per section: the number
 * itself (which decides odd or even, as in Word) and the text shown.
 */
function pageNumbers(layout: LayoutResult, infos: SectionInfo[]): { value: number; text: string }[] {
  const out: { value: number; text: string }[] = [];
  let n = 0;
  layout.pages.forEach((p, i) => {
    // Sections that started in the middle of the page before count from their
    // start value there (as in Word), so this page gets the number after it.
    for (let s = (layout.pages[i - 1]?.section ?? p.section) + 1; s <= p.section; s++) {
      if (s === p.section && p.sectionStart) break;
      n = infos[s]?.pageNumberStart ?? n;
    }
    const info = infos[p.section];
    if (p.sectionStart && info?.pageNumberStart !== undefined) n = info.pageNumberStart;
    else n++;
    out.push({ value: n, text: formatNumber(n, info?.pageNumberFormat ?? "decimal") });
  });
  return out;
}

/** Replace the results of PAGE / NUMPAGES fields in a block. */
export function fillFields(block: PMNode, fields: { page: string; numPages: string }): PMNode {
  if (block.type.name !== "paragraph") {
    if (block.isLeaf) return block;
    const kids: PMNode[] = [];
    block.forEach((c) => kids.push(fillFields(c, fields)));
    return block.copy(Fragment.fromArray(kids));
  }
  const valueFor = (instr: string): string | undefined => {
    const name = instr.trim().split(/\s+/)[0]?.toUpperCase();
    if (name === "PAGE") return fields.page;
    if (name === "NUMPAGES" || name === "SECTIONPAGES") return fields.numPages;
    return undefined;
  };
  const out: PMNode[] = [];
  // Complex fields: begin → instrText... → separate → result → end.
  let state: "none" | "instr" | "result" = "none";
  let instr = "";
  let replaced = false;
  let depth = 0;
  block.forEach((child) => {
    if (child.type.name === "opaque_inline") {
      const x = child.attrs.x as XElement;
      if (!isElement(x)) {
        out.push(child);
        return;
      }
      if (x.n === "w:fldChar") {
        const t = attr(x, "w:fldCharType");
        if (t === "begin") {
          depth++;
          if (depth === 1) {
            state = "instr";
            instr = "";
            replaced = false;
          }
        } else if (t === "separate" && depth === 1) state = "result";
        else if (t === "end") {
          depth = Math.max(0, depth - 1);
          if (depth === 0) {
            if (state !== "none" && !replaced) {
              // A field with no result yet: insert one.
              const v = valueFor(instr);
              if (v !== undefined) out.push(schema.text(v, child.marks));
            }
            state = "none";
          }
        }
      } else if (x.n === "w:instrText" && state === "instr" && depth === 1) {
        instr += textContent(x);
      }
      out.push(child);
      return;
    }
    if (child.isText && state === "result" && depth === 1) {
      const v = valueFor(instr);
      if (v !== undefined) {
        if (!replaced) out.push(schema.text(v, child.marks));
        replaced = true;
        return;
      }
    }
    if (child.isText) {
      const simple = child.marks.find((m) => m.type.name === "field");
      const rawA = simple?.attrs.a;
      const instr = rawA && typeof rawA === "object" && !Array.isArray(rawA) && Object.hasOwn(rawA, "w:instr") && typeof (rawA as Record<string, unknown>)["w:instr"] === "string"
        ? ((rawA as Record<string, unknown>)["w:instr"] as string)
        : "";
      const v = simple ? valueFor(instr) : undefined;
      if (v !== undefined) {
        // Only the first text node of a simple field carries the value.
        const prev = out[out.length - 1];
        if (prev && prev.isText && simple!.isInSet(prev.marks)) return;
        out.push(schema.text(v, child.marks));
        return;
      }
    }
    out.push(child);
  });
  return block.copy(Fragment.fromArray(out));
}
