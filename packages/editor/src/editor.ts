/**
 * EssmanEditor: a framework-agnostic, Word-compatible editor.
 *
 *   const editor = new EssmanEditor(element, { document: importDocx(bytes) });
 *   editor.commands.bold();
 *   const docx = editor.exportDocx();
 */
import { EditorState, type Command, type Plugin, TextSelection, NodeSelection, Selection } from "prosemirror-state";
import { EditorView, type Decoration } from "prosemirror-view";
import { type Node as PMNode } from "prosemirror-model";
import { keymap } from "prosemirror-keymap";
import { history, undo as pmUndo, redo as pmRedo, undoDepth, redoDepth } from "prosemirror-history";
import { baseKeymap, chainCommands } from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import type * as Y from "yjs";
import { ySyncPlugin, yUndoPlugin, undo as yUndo, redo as yRedo, yUndoPluginKey } from "y-prosemirror";
import type { Awareness } from "y-protocols/awareness";
import {
  OpcPackage, REL_TYPES, CT, ROOT_NS_ATTRS, addList as addListXml, parseXml, child, elements, getPropVal, getProp, attr, onOff, themeFont, halfPtToPt,
  type ListKind, type ParsedXml, type PropList, type XElement,
} from "@essman/ooxml";
import { schema, restoreAtomMarks, pictureLayout, type AnchorFrame, type PictureLayout, type PictureLayoutChange } from "@essman/model";
import {
  type EssmanDocument, type DocumentContext, type HeaderFooterType, type DocxComment, importDocx, exportDocx, loadContext, addMedia, createDocument, fromPackage,
  addHeaderFooterPart, withStoryReference, setFinalSectPr, sectionInfo, withTitlePg, withPageSetup, setEvenAndOddHeaders, setTrackRevisions,
  type PageSetup,
  readComments, addCommentPart, setCommentResolved, deleteCommentPart,
} from "@essman/docx";
import { BASE_CSS, documentCss, pageGeometry, sectionGeometry, type PageGeometry } from "./stylesheet.js";
import { readPageSetup, isValidChange, hasRoomForText } from "./page-setup.js";
import { documentSections, columnFrame, bodyBlocks, anchorFrameOf } from "./sections.js";
import { layoutPlugin, REFRESH_LAYOUT } from "./layout.js";
import { paginationPlugin, whenLayoutSettled, type PaginationHost, type LayoutResult, type NoteMetrics } from "./pagination.js";
import type { NoteKind } from "./pages.js";
import { PageFrames } from "./pages.js";
import { printDocumentHtml, printCss, printRuns, stampRuns, printSnapshot } from "./print.js";
import { cursorsPlugin } from "./cursors.js";
import { noteLabels, type NoteLabels } from "./notes.js";
import { atomMarksPlugin } from "./atom-marks.js";
import { sdtPlugin, stopAtControlStart, stopAtControlEnd, allowLockedContent, allowUndoRedo, isContentLockedAt } from "./sdt.js";
import {
  trackTransaction, bypassTrackChanges, listTrackedChanges, trackedChangeAtSelection,
  navigateTrackedChange, resolveTrackedChange, resolveAllTrackedChanges, trackChangesPlugin,
  type TrackedChange,
} from "./track-changes.js";
import {
  buildCommentThreads, canAnchorComment, allCommentAnchorIds, hasLockedCommentAnchor,
  insertCommentAnchors, insertReplyReference, removeCommentAnchors, commentsPlugin, REFRESH_COMMENTS,
  type CommentItem, type CommentThread,
} from "./comments.js";
import {
  listClauses, listCrossReferences, listDefinedTerms,
  insertCrossReference, updateCrossReferences, moveClause, insertSubClause, brokenRefPlugin,
  type ClauseInfo, type CrossReference, type DefinedTerm,
} from "./clauses.js";
import { opaqueInlineView, placePageAnchors, MediaUrlCache } from "./nodeviews.js";
import { behindPicturesPlugin, pictureBehindAt } from "./behind-pictures.js";
import { pointerScrollPlugin } from "./pointer-scroll.js";
import { effectiveRPr, effectivePPr } from "./format.js";
import { clipboardSerializer, clipboardParser } from "./clipboard.js";
import * as C from "./commands.js";
import { goToCell } from "./tables.js";
import { SharedPackage, seedSharedDocument } from "./shared.js";
import { StoryEditor, type StoryKind, type StoryTarget } from "./story.js";

/** Undo and redo are not edits: they may remove or restore controls that were accepted when they were made (sdt.ts), and are never recorded as tracked changes. */
const pmUndoFree: Command = (state, dispatch, view) => pmUndo(state, dispatch && ((tr) => dispatch(bypassTrackChanges(allowUndoRedo(tr)))), view);
const pmRedoFree: Command = (state, dispatch, view) => pmRedo(state, dispatch && ((tr) => dispatch(bypassTrackChanges(allowUndoRedo(tr)))), view);

export interface CollabOptions {
  ydoc: Y.Doc;
  /** Name of the Y.XmlFragment holding the body. Default "body". */
  fragment?: string;
  /** Name of the Y.Map holding package parts. Default "parts". */
  parts?: string;
  /** Awareness for remote cursors (from y-websocket, Hocuspocus, ...). */
  awareness?: Awareness;
}

export interface EditorOptions {
  /** The document to edit. Defaults to a blank document. In collaborative
   * mode it seeds the shared document only if that is still empty. */
  document?: EssmanDocument;
  collab?: CollabOptions;
  editable?: boolean;
  /** Called after every transaction that changes the document. */
  onChange?: (editor: EssmanEditor) => void;
  /** Called after every transaction (selection, formatting state...). */
  onUpdate?: (editor: EssmanEditor) => void;
  /** Called after each pagination pass (page count may have changed). */
  onLayout?: (editor: EssmanEditor) => void;
  /** Extra ProseMirror plugins. */
  plugins?: Plugin[];
  /**
   * "print" (default): real pages with headers and footers, as in Word's
   * Print Layout. "web": one continuous page, cheaper for very large documents.
   */
  layout?: "print" | "web";
  /** Gap between pages in CSS pixels (print layout). Default 24. */
  pageGap?: number;
  /** Record edits as OOXML tracked changes. Defaults to `w:trackRevisions` in settings.xml. */
  trackChanges?: boolean;
  /** Author name written to tracked changes (`w:author`) and comments. Default `"Author"`. */
  author?: string;
}

export interface FormatState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  superscript: boolean;
  subscript: boolean;
  fontFamily?: string;
  fontSizePt?: number;
  /** RRGGBB, without '#'. */
  color?: string;
  highlight?: string;
  align: "left" | "center" | "right" | "both";
  styleId?: string;
  list: "bullet" | "number" | null;
  link: string | null;
  canUndo: boolean;
  canRedo: boolean;
  /** True while Track Changes recording is active. */
  trackChanges: boolean;
  /** True when the active document contains at least one tracked change. */
  hasTrackedChanges: boolean;
  /** True when the current selection touches a tracked change. */
  onTrackedChange: boolean;
  /** Number of comment threads in the document. */
  commentCount: number;
  /** Layout of the selected plain picture, or null when none is selected. */
  picture: PictureLayout | null;
}

export interface StyleOption {
  id: string;
  name: string;
}

let instances = 0;
let baseCssInjected = false;

export class EssmanEditor implements C.CommandHost {
  readonly root: HTMLElement;
  readonly page: HTMLElement;
  readonly view: EditorView;
  private documentState: EssmanDocument;
  private ctx: DocumentContext;
  private geometry: PageGeometry;
  private readonly styleEl: HTMLStyleElement;
  private readonly scopeClass: string;
  private readonly media = new MediaUrlCache(() => this.documentState, () => this.documentState.mainPart);
  private readonly opts: EditorOptions;
  /** The package of a shared document. */
  private shared?: SharedPackage;
  /** False while the view is being constructed (plugins may dispatch then). */
  private ready = false;
  private readonly paged: boolean;
  private gap: number;
  private frames?: PageFrames;
  private lastLayout?: LayoutResult;
  /** Above the body: holds the header/footer being edited. */
  private storyLayer?: HTMLElement;
  private story?: StoryEditor;
  private tracking: boolean;
  private authorName: string;
  private selectedCommentId: string | null = null;
  private commentCache?: { pkg: OpcPackage; cBytes?: Uint8Array; extBytes?: Uint8Array; raw: DocxComment[] };

  constructor(mount: HTMLElement, opts: EditorOptions = {}) {
    this.opts = opts;
    this.scopeClass = `essman-doc-${++instances}`;
    injectBaseCss(mount.ownerDocument);

    this.root = mount.ownerDocument.createElement("div");
    this.root.className = `essman-root ${this.scopeClass}`;
    this.styleEl = mount.ownerDocument.createElement("style");
    this.page = mount.ownerDocument.createElement("div");
    this.page.className = "essman-page";
    this.root.append(this.styleEl, this.page);
    mount.appendChild(this.root);
    this.paged = (opts.layout ?? "print") === "print";
    this.gap = opts.pageGap ?? 24;
    if (this.paged) {
      this.root.classList.add("essman-paged");
      this.frames = new PageFrames(this.page, {
        document: () => this.documentState,
        context: () => this.ctx,
        geometry: () => this.geometry,
        gapPx: () => this.gap,
        footnoteLabel: (id) => this.noteLabels().footnotes.get(id) ?? "",
        endnoteLabel: (id) => this.noteLabels().endnotes.get(id) ?? "",
        tabSheet: () => this.tabSheet(),
        tabScope: `${this.scopeClass}-frames`,
      });
    }

    this.documentState = this.setupDocument(opts);
    this.ctx = loadContext(this.documentState);
    this.tracking = opts.trackChanges ?? this.ctx.trackRevisions;
    this.authorName = opts.author ?? "Author";
    this.geometry = pageGeometry(this.ctx);
    this.renderDocumentChrome();

    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    this.view = new EditorView(this.page, {
      state: this.createState(this.documentState.doc),
      // Not while a header or footer is being edited.
      editable: () => opts.editable !== false && !this.story,
      nodeViews: { opaque_inline: opaqueInlineView(this) },
      clipboardSerializer: clipboardSerializer({ document: () => this.documentState, part: () => this.documentState.mainPart }),
      clipboardParser: clipboardParser({ document: () => this.documentState, part: () => this.documentState.mainPart }),
      dispatchTransaction(this: EditorView, tr) {
        // The plugin for shared cursors dispatches with a delay, when the editor may be destroyed.
        if (this.isDestroyed) return;
        // `this` is the view: plugins may dispatch while it is being constructed.
        const nextTr = self.ready && self.tracking ? trackTransaction(this.state, tr, { author: self.authorName }) : tr;
        this.updateState(this.state.apply(nextTr));
        if (!self.ready) return;
        if (nextTr.docChanged) self.opts.onChange?.(self);
        self.opts.onUpdate?.(self);
      },
      attributes: { spellcheck: "true", lang: "en", "data-tab-scope": `${this.scopeClass}-body` },
    });
    if (this.paged) {
      this.storyLayer = mount.ownerDocument.createElement("div");
      this.storyLayer.className = "essman-story-layer";
      this.page.appendChild(this.storyLayer);
      this.page.addEventListener("dblclick", this.onDoubleClick, true);
      this.page.addEventListener("mousedown", this.onMouseDown, true);
    }
    this.ready = true;
  }

  // -------------------------------------------------------------------------
  // Setup
  // -------------------------------------------------------------------------

  private setupDocument(opts: EditorOptions): EssmanDocument {
    const seed = opts.document ?? createDocument();
    if (!opts.collab) return seed;
    const { ydoc } = opts.collab;
    seedSharedDocument(ydoc, seed, opts.collab);
    const shared = new SharedPackage(ydoc, opts.collab.parts);
    this.shared = shared;
    shared.onChange = (parts) => this.partsChanged(parts);
    return fromPackage(shared.pkg);
  }

  /** Parts were changed by a collaborator, or by an edit of a shared header or footer here. */
  private partsChanged(parts: string[]) {
    if (!this.ready) return;
    const story = this.story;
    if (story && !this.shared!.isCurrent(story.target.part, story.fragment)) this.closeHeaderFooter(false);
    if (parts.every((p) => this.shared!.isStory(p))) {
      for (const p of parts) this.frames?.invalidatePart(p);
      this.relayout();
    } else {
      this.refreshContext();
      if (this.opts.trackChanges === undefined) this.tracking = this.ctx.trackRevisions;
    }
    this.opts.onUpdate?.(this);
  }

  private createState(doc: PMNode): EditorState {
    const collab = this.opts.collab;
    const undo = collab ? yUndo : pmUndoFree;
    const redo = collab ? yRedo : pmRedoFree;
    const plugins: Plugin[] = [];
    if (collab) {
      const fragment = collab.ydoc.getXmlFragment(collab.fragment ?? "body");
      plugins.push(...this.sharingPlugins(fragment));
    } else {
      plugins.push(history());
    }
    plugins.push(
      this.editingKeymap(undo, redo),
      keymap(baseKeymap),
      sdtPlugin(),
      trackChangesPlugin(),
      commentsPlugin((doc) => buildCommentThreads(doc, this.readCachedComments()), () => this.selectedCommentId),
      brokenRefPlugin(() => this.ctx),
      dropCursor(),
      gapCursor(),
      layoutPlugin(() => this.ctx),
      paginationPlugin(this.paginationHost()),
      atomMarksPlugin(),
      behindPicturesPlugin(),
      pointerScrollPlugin(),
      ...(this.opts.plugins ?? []),
    );
    return EditorState.create({ schema, doc: collab ? undefined : doc, plugins });
  }

  /** Editing `fragment` together: its content, everybody's cursors, and undo of one's own changes. */
  private sharingPlugins(fragment: Y.XmlFragment): Plugin[] {
    const awareness = this.opts.collab?.awareness;
    return [ySyncPlugin(fragment), ...(awareness ? [cursorsPlugin(awareness, this.opts.collab!.ydoc)] : []), yUndoPlugin()];
  }

  /** Word's editing shortcuts (shared by the body and header/footer editors). */
  private editingKeymap(undo: Command, redo: Command): Plugin {
    const backspace = chainCommands(C.backspaceList, stopAtControlStart);
    return keymap({
        "Mod-z": undo,
        "Mod-y": redo,
        "Mod-Shift-z": redo,
        "Mod-b": C.toggleRunFlag(this, "w:b"),
        "Mod-i": C.toggleRunFlag(this, "w:i"),
        "Mod-u": C.toggleUnderline(this),
        "Mod-=": C.toggleVertAlign(this, "subscript"),
        "Mod-+": C.toggleVertAlign(this, "superscript"),
        "Mod-e": C.setAlignment("center"),
        "Mod-l": C.setAlignment("left"),
        "Mod-r": C.setAlignment("right"),
        "Mod-j": C.setAlignment("both"),
        "Mod-Alt-1": this.styleShortcut(1),
        "Mod-Alt-2": this.styleShortcut(2),
        "Mod-Alt-3": this.styleShortcut(3),
        "Mod-Shift-n": (s, d) => C.setParagraphStyle(this, this.ctx.styles.defaultParagraphStyle ?? "Normal")(s, d),
        "Mod-Shift-e": () => this.setTrackChanges(),
        Enter: C.splitParagraph(this),
        "Shift-Enter": C.insertLineBreak,
        "Mod-Enter": C.insertPageBreak,
        Tab: chainCommands(C.changeListLevel(this, 1), goToCell(1), C.insertTab),
        "Shift-Tab": chainCommands(C.changeListLevel(this, -1), goToCell(-1)),
        Backspace: backspace,
        "Mod-Backspace": backspace,
        "Shift-Backspace": backspace,
        "Ctrl-h": backspace,
        "Alt-Backspace": backspace,
        "Ctrl-Alt-Backspace": backspace,
        Delete: stopAtControlEnd,
        "Mod-Delete": stopAtControlEnd,
        "Ctrl-d": stopAtControlEnd,
        "Alt-Delete": stopAtControlEnd,
        "Alt-d": stopAtControlEnd,
      });
  }

  private styleShortcut(level: number): Command {
    return (state, dispatch) => {
      const id = `Heading${level}`;
      if (!this.ctx.styles.styles.has(id)) return false;
      return C.setParagraphStyle(this, id)(state, dispatch);
    };
  }

  private renderDocumentChrome() {
    this.styleEl.textContent = documentCss(this.ctx, `.${this.scopeClass}`);
    this.columnKey = "";
    this.placeColumn();
    this.frames?.invalidate();
  }

  private columnKey = "";

  /**
   * Size the page element for the document's sections: as wide as the widest
   * page, the body column inset by the smallest margins (sections.ts).
   */
  private placeColumn() {
    const doc = this.view?.state.doc ?? this.documentState.doc;
    const sections = documentSections(doc, this.ctx.sectPr);
    const key = JSON.stringify(sections);
    if (key === this.columnKey) return;
    this.columnKey = key;
    const f = columnFrame(sections);
    const g = this.geometry;
    Object.assign(this.page.style, {
      width: `${f.widthPt}pt`,
      minHeight: `${g.heightPt}pt`,
      padding: `${f.topPt}pt ${f.rightPt}pt ${g.marginBottomPt}pt ${f.leftPt}pt`,
    });
  }

  private paginationHost(): PaginationHost {
    const metrics = (kind: NoteKind): NoteMetrics => ({
      height: (id, g) => this.frames?.noteHeight(id, g, kind) ?? 0,
      separator: (g) => this.frames?.separatorHeight(g, kind) ?? 0,
      continuationSeparator: (g) => this.frames?.continuationSeparatorHeight(g, kind) ?? 0,
      fit: (id, g, from, maxPx, atLeastOne) => this.frames?.fitNote(id, g, from, maxPx, atLeastOne, kind) ?? { height: 0, next: null },
    });
    const endnotes = metrics("endnote");
    // Without the part there is nothing to show (and no separator to reserve).
    const endnotesOf = () => (this.ctx.endnotesPart ? endnotes : undefined);
    return {
      context: () => this.ctx,
      finalSectPr: () => this.ctx.sectPr,
      metrics: () => {
        if (!this.paged) return null;
        this.placeColumn(); // sections may have changed
        return { gap: this.gap, geometry: (sectPr) => sectionGeometry(sectPr ?? this.ctx.sectPr) };
      },
      tabSheet: () => this.tabSheet(),
      pageExtents: (pages, k, sections) => this.frames?.extents(pages, k, sections) ?? { top: 0, bottom: 0 },
      notes: metrics("footnote"),
      get endnotes() {
        return endnotesOf();
      },
      onLayout: (result) => {
        this.lastLayout = result;
        if (this.story && this.story.target.page >= result.pages.length) this.closeHeaderFooter(false);
        this.story?.place();
        this.frames?.render(result);
        this.placeBodyPictures(result);
        this.opts.onLayout?.(this);
      },
    };
  }

  /**
   * Move the body's pictures positioned on the page or its margins to their
   * page: the one their paragraph starts on, plus the page breaks inside the
   * paragraph before them. Pictures in table cells, and in the copies of
   * repeated header rows, stay at their paragraph's top.
   */
  private placeBodyPictures(layout: LayoutResult) {
    const sheet = this.page.getBoundingClientRect();
    const scale = this.page.offsetHeight ? sheet.height / this.page.offsetHeight || 1 : 1;
    placePageAnchors(this.view.dom, (el) => {
      const para = el.closest("p");
      const cell = para?.closest("td, th");
      // A cell outside the view belongs to the host's page.
      if (!para || (cell && this.view.dom.contains(cell))) return undefined;
      const top = (para.getBoundingClientRect().top - sheet.top) / scale;
      let k = layout.pages.length - 1;
      while (k > 0 && layout.pages[k].top > top + 1) k--;
      // A spacer can cross several pages (those holding only footnotes): take
      // the page its end is on. The tail, if any, is where it ends.
      for (const spacer of para.querySelectorAll(".essman-spacer-inline, .essman-spacer-tail")) {
        if (!(spacer.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        const end = (spacer.getBoundingClientRect().bottom - sheet.top) / scale;
        while (k < layout.pages.length - 1 && layout.pages[k + 1].top <= end + 1) k++;
      }
      const page = layout.pages[Math.min(k, layout.pages.length - 1)];
      return { page: page.geometry, paperTop: sheet.top + page.top * scale, scale };
    });
  }

  private tabStyleEl?: HTMLStyleElement;

  /** The stylesheet holding measured tab widths (see tabs.ts). */
  private tabSheet(): CSSStyleSheet {
    if (!this.tabStyleEl) {
      this.tabStyleEl = this.root.ownerDocument.createElement("style");
      this.tabStyleEl.dataset.essmanTabs = "";
      this.root.appendChild(this.tabStyleEl);
    }
    return this.tabStyleEl.sheet!;
  }

  /** Each page's size and margins (its section's), in points. */
  pageGeometries(): PageGeometry[] {
    return (this.lastLayout?.pages ?? []).map((p) => ({ ...p.geometry }));
  }

  /** Page size and margins (from the body's final section), in points. */
  pageGeometry(): PageGeometry {
    return { ...this.geometry };
  }

  /** Gap between pages in CSS pixels (0 while printing). */
  get pageGap(): number {
    return this.gap;
  }

  /** Number of pages in print layout (1 in web layout). */
  get pageCount(): number {
    return this.lastLayout?.pages.length ?? 1;
  }

  /** Resolves when pagination has settled (immediately in web layout). */
  layoutSettled(): Promise<void> {
    return whenLayoutSettled(this.view);
  }

  private relayout() {
    this.frames?.refresh();
    this.view.dispatch(this.view.state.tr.setMeta(REFRESH_LAYOUT, true).setMeta("addToHistory", false));
  }

  /**
   * A standalone HTML document of the paginated pages, ready to print or to
   * convert to PDF (each page is exactly one printed page). Its Content
   * Security Policy allows inline styles and data: pictures, nothing else.
   */
  async printableHtml(): Promise<string> {
    this.closeHeaderFooter(false);
    if (!this.paged) throw new Error("printableHtml() needs the print layout");
    const prevGap = this.gap;
    this.gap = 0;
    this.root.classList.add("essman-printing");
    try {
      this.relayout();
      await this.layoutSettled();
      const tabRules = [...this.tabSheet().cssRules].map((r) => r.cssText).join("\n");
      const runs = printRuns(this.lastLayout?.pages ?? []);
      const undo = stampRuns(this.page, this.view.dom as HTMLElement, runs);
      let html: string;
      try {
        html = await printSnapshot(this.page);
      } finally {
        undo();
      }
      return printDocumentHtml(html, `${BASE_CSS}\n${this.styleEl.textContent ?? ""}\n${tabRules}`, this.scopeClass, runs);
    } finally {
      this.gap = prevGap;
      this.root.classList.remove("essman-printing");
      this.relayout();
    }
  }

  /**
   * Lay the editor out in this document exactly as it prints: no page gaps,
   * no editing chrome, and an @page rule for the page size. Meant for a page
   * dedicated to rendering (it styles html/body), such as the @essman/pdf
   * renderer. Resolves to a function that restores the screen layout.
   */
  async printLayout(): Promise<() => void> {
    this.closeHeaderFooter(false);
    if (!this.paged) throw new Error("printLayout() needs the print layout");
    const prevGap = this.gap;
    this.gap = 0;
    this.root.classList.add("essman-printing");
    this.relayout();
    await this.layoutSettled();
    const doc = this.root.ownerDocument;
    const runs = printRuns(this.lastLayout?.pages ?? []);
    const flow = this.view.dom as HTMLElement;
    const undoStamps = stampRuns(this.page, flow, runs);
    const style = doc.createElement("style");
    style.textContent = printCss(runs);
    doc.head.appendChild(style);
    return () => {
      undoStamps();
      style.remove();
      this.gap = prevGap;
      this.root.classList.remove("essman-printing");
      this.relayout();
    };
  }

  /** Open the browser's print dialog for the document (use "Save as PDF" for a PDF). */
  async print(): Promise<void> {
    const html = await this.printableHtml();
    const doc = this.root.ownerDocument;
    const iframe = doc.createElement("iframe");
    Object.assign(iframe.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0" });
    doc.body.appendChild(iframe);
    const w = iframe.contentWindow!;
    w.document.open();
    w.document.write(html);
    w.document.close();
    await new Promise<void>((r) => (w.document.readyState === "complete" ? r() : w.addEventListener("load", () => r(), { once: true })));
    await (w.document as Document & { fonts?: FontFaceSet }).fonts?.ready;
    // Pictures must be decoded before the print snapshot is taken.
    await Promise.all([...w.document.images].map((img) => img.decode().catch(() => undefined)));
    w.addEventListener("afterprint", () => setTimeout(() => iframe.remove(), 0), { once: true });
    w.focus();
    w.print();
  }

  /** Re-read styles, numbering, theme and page setup (after they change). */
  refreshContext() {
    this.media.refresh();
    this.ctx = loadContext(this.documentState);
    this.geometry = pageGeometry(this.ctx);
    this.renderDocumentChrome();
    if (this.view) this.view.dispatch(this.view.state.tr.setMeta(REFRESH_LAYOUT, true).setMeta("addToHistory", false));
  }

  // -------------------------------------------------------------------------
  // CommandHost
  // -------------------------------------------------------------------------

  context(): DocumentContext {
    return this.ctx;
  }

  /** The width of the text column at the cursor, or of the page whose header or footer is being edited. */
  contentWidthPt(): number {
    return anchorFrameOf(this.cursorGeometry()).contentWidthPt;
  }

  private cursorGeometry(): PageGeometry {
    if (this.story) return this.lastLayout?.pages[this.story.target.page]?.geometry ?? this.geometry;
    const { doc, selection } = this.view.state;
    const block = bodyBlocks(doc).filter((b) => b.pos <= selection.from).pop();
    return block ? sectionGeometry(documentSections(doc, this.ctx.sectPr)[block.section]) : this.geometry;
  }

  addList(kind: ListKind): string {
    const d = this.documentState;
    let part = this.ctx.numberingPart;
    let xml: ParsedXml | undefined = part ? d.pkg.getXml(part) : undefined;
    if (!part || !xml) {
      part = "word/numbering.xml";
      const nsAttrs = Object.entries(ROOT_NS_ATTRS).map(([k, v]) => `${k}="${v}"`).join(" ");
      xml = parseXml(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${nsAttrs}/>`);
      d.pkg.ensureContentType(part, CT.numbering);
      d.pkg.addRelationship(d.mainPart, REL_TYPES.numbering, "numbering.xml");
    }
    const numId = addListXml(xml.root, kind, 1, d.pkg.ids);
    d.pkg.setXml(part, xml);
    this.ctx = loadContext(d);
    return numId;
  }

  addImage(bytes: Uint8Array, ext: string): string {
    return addMedia(this.documentState, bytes, ext, this.story?.target.part);
  }

  private labelsFor?: { doc: PMNode; ctx: DocumentContext; labels: NoteLabels };
  /** Footnote/endnote numbers for the current document. */
  private noteLabels(): NoteLabels {
    const doc = this.view.state.doc;
    if (this.labelsFor?.doc !== doc || this.labelsFor.ctx !== this.ctx) this.labelsFor = { doc, ctx: this.ctx, labels: noteLabels(doc, this.ctx) };
    return this.labelsFor.labels;
  }

  /** @internal Used by the picture node view. */
  anchorFrame(decorations: readonly Decoration[]): AnchorFrame {
    // The layout plugin gives each floating picture its section's frame (layout.ts).
    const own = decorations.find((d) => d.spec.pageWidthPt !== undefined);
    return own ? (own.spec as AnchorFrame) : anchorFrameOf(this.geometry);
  }

  mediaUrl(rId: string): string | undefined {
    return this.media.mediaUrl(rId);
  }

  /** @internal Used by the picture node view. */
  watchMedia(rId: string, onChange: () => void): () => void {
    return this.media.watch(rId, onChange);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /** The current document (content + package). */
  getDocument(): EssmanDocument {
    return { ...this.documentState, doc: restoreAtomMarks(this.view.state.doc) };
  }

  exportDocx(): Uint8Array {
    return exportDocx(this.getDocument());
  }

  /** Replace the document being edited. */
  load(document: EssmanDocument | Uint8Array | ArrayBuffer) {
    this.closeHeaderFooter(false);
    const d = document instanceof Uint8Array || document instanceof ArrayBuffer ? importDocx(document) : document;
    if (this.shared) {
      this.shared.replace(d);
      this.refreshContext();
      // Loading replaces the document; it is not an edit of the controls already in it.
      this.selectedCommentId = null;
      this.tracking = this.ctx.trackRevisions;
      this.view.dispatch(bypassTrackChanges(allowLockedContent(this.view.state.tr.replaceWith(0, this.view.state.doc.content.size, d.doc.content))));
      return;
    }
    this.documentState = d;
    this.selectedCommentId = null;
    this.refreshContext();
    this.tracking = this.ctx.trackRevisions;
    this.view.updateState(this.createState(d.doc));
    this.opts.onChange?.(this);
    this.opts.onUpdate?.(this);
  }

  /** Run a ProseMirror command against the editor. */
  exec(command: Command): boolean {
    const view = this.activeView;
    const ok = command(view.state, view.dispatch, view);
    view.focus();
    return ok;
  }

  /** The view being edited: the body, or the header/footer being edited. */
  get activeView(): EditorView {
    return this.story?.view ?? this.view;
  }

  // -------------------------------------------------------------------------
  // Headers and footers
  // -------------------------------------------------------------------------

  /** The header or footer being edited, if any. */
  get headerFooter(): StoryTarget | null {
    return this.story?.target ?? null;
  }

  /**
   * Edit page `page`'s header or footer in place (print layout only), as a
   * double-click on it does. A page without one gets a new, empty one.
   * Changes apply to every page showing the same part.
   */
  editHeaderFooter(kind: StoryKind, page = 0): boolean {
    const layout = this.lastLayout;
    if (!this.frames || !layout || !this.storyLayer || this.opts.editable === false) return false;
    const slot = this.frames.slotAt(layout, page, kind);
    if (!slot) return false;
    if (this.story?.target.page === page && this.story.target.kind === kind) {
      this.story.view.focus();
      return true;
    }
    this.closeHeaderFooter(false);
    const part = slot.part ?? this.createHeaderFooter(kind, slot.type, slot.section, layout);
    const fragment = this.shared?.story(part);
    // Shared content that this version cannot read stays as it is.
    if (this.shared && !fragment) return false;
    const frames = this.frames;
    frames.hold({ page, kind });
    this.story = new StoryEditor(this.storyLayer, { kind, page, part }, {
      document: () => this.documentState,
      geometry: () => this.lastLayout?.pages[page]?.geometry ?? this.geometry,
      distancePt: () => (this.lastLayout ? frames.distanceAt(this.lastLayout, page, kind) : 36),
      pageTopPx: () => this.lastLayout?.pages[page]?.top ?? 0,
      fields: () => ({ page: slot.number, numPages: String(layout.pages.length) }),
      fragment,
      plugins: (fragment) => this.storyPlugins(fragment),
      tabSheet: () => this.tabSheet(),
      tabScope: `${this.scopeClass}-story`,
      transformTransaction: (state, tr) => (this.tracking ? trackTransaction(state, tr, { author: this.authorName }) : tr),
      changed: () => {
        frames.invalidatePart(part);
        this.relayout();
        this.opts.onChange?.(this);
      },
      updated: () => this.opts.onUpdate?.(this),
    });
    this.root.classList.add("essman-story-mode");
    this.view.setProps({});
    this.relayout();
    this.story.view.focus();
    this.opts.onUpdate?.(this);
    return true;
  }

  /** Stop editing the header or footer and return to the body. */
  closeHeaderFooter(focusBody = true) {
    const story = this.story;
    if (!story) return;
    this.story = undefined;
    story.destroy();
    this.frames?.hold(undefined);
    this.frames?.invalidatePart(story.target.part);
    this.root.classList.remove("essman-story-mode");
    this.view.setProps({});
    this.relayout();
    if (focusBody) this.view.focus();
    this.opts.onUpdate?.(this);
  }

  private storyPlugins(fragment?: Y.XmlFragment): Plugin[] {
    return [
      ...(fragment ? this.sharingPlugins(fragment) : [history()]),
      keymap({ Escape: () => (this.closeHeaderFooter(), true) }),
      fragment ? this.editingKeymap(yUndo, yRedo) : this.editingKeymap(pmUndoFree, pmRedoFree),
      keymap(baseKeymap),
      sdtPlugin(),
      trackChangesPlugin(),
      dropCursor(),
      gapCursor(),
      layoutPlugin(() => this.ctx),
      atomMarksPlugin(),
      behindPicturesPlugin(),
      pointerScrollPlugin(),
    ];
  }

  /**
   * Add a header/footer part and reference it. A default one goes on the
   * first section, so every later section without its own inherits it (as
   * Word links sections to the previous one); first-page and even-page ones
   * go on the page's own section.
   */
  private createHeaderFooter(kind: StoryKind, type: HeaderFooterType, section: number, layout: LayoutResult): string {
    const d = this.documentState;
    const { part, rId } = addHeaderFooterPart(d, kind);
    const target = type === "default" ? 0 : section;
    this.updateSectionProps(target, layout.sections.length, (sectPr) => withStoryReference(sectPr, kind, type, rId));
    this.refreshContext();
    return part;
  }

  /**
   * Rewrite the w:sectPr of section `target` of `count`, or of all of them:
   * the body's final one, and those in the paragraphs that end a section. The
   * caller refreshes the context afterwards.
   */
  private updateSectionProps(target: number | "all", count: number, update: (sectPr: XElement | undefined) => XElement) {
    if (target === "all" || target >= count - 1) {
      const next = update(this.ctx.sectPr);
      // A body without section properties gets them only if there is something in them.
      if (next !== this.ctx.sectPr && (this.ctx.sectPr || elements(next).length)) setFinalSectPr(this.documentState, next);
    }
    // A section ending at a paragraph: its w:sectPr is in that paragraph's
    // properties — inside a content control too (the shared walk, sections.ts).
    const tr = this.view.state.tr;
    for (const b of bodyBlocks(this.view.state.doc)) {
      if (target !== "all" && b.section !== target) continue;
      const pPr = b.node.type.name === "paragraph" ? (b.node.attrs.pPr as PropList | null) : null;
      const sectPr = getProp(pPr, "w:sectPr");
      if (!sectPr) continue;
      const next = update(sectPr);
      if (next !== sectPr && Array.isArray(pPr)) tr.setNodeMarkup(b.pos, undefined, { ...b.node.attrs, pPr: pPr.map((e) => (e === sectPr ? next : e)) });
    }
    // Word stores section properties in the paragraph's own properties,
    // inside the control: bookkeeping a content lock would refuse (sdt.ts).
    if (tr.docChanged) this.view.dispatch(bypassTrackChanges(allowLockedContent(tr.setMeta("addToHistory", false))));
  }

  // -------------------------------------------------------------------------
  // Tracked changes
  // -------------------------------------------------------------------------

  /** Whether Track Changes recording is currently active. */
  get trackChanges(): boolean {
    return this.tracking;
  }

  /**
   * Turn Track Changes on or off (omit `on` to toggle) and persist
   * `w:trackRevisions` in `word/settings.xml`. Returns false in a read-only editor.
   */
  setTrackChanges(on?: boolean): boolean {
    if (this.opts.editable === false) return false;
    const next = on ?? !this.tracking;
    if (next !== this.tracking || next !== this.ctx.trackRevisions) {
      this.tracking = next;
      setTrackRevisions(this.documentState, next);
      this.ctx = loadContext(this.documentState);
      this.opts.onChange?.(this);
      this.opts.onUpdate?.(this);
    }
    return true;
  }

  /** Author name written to newly recorded tracked changes and comments (`w:author`). */
  get author(): string {
    return this.authorName;
  }

  /** Set the author name written to newly recorded tracked changes and comments. */
  setAuthor(name: string) {
    this.authorName = name || "Author";
  }

  /** All tracked changes in the active view, in document order. */
  trackedChanges(): TrackedChange[] {
    return listTrackedChanges(this.activeView.state.doc);
  }

  /** The tracked change touching the current selection in the active view, if any. */
  trackedChangeAtSelection(): TrackedChange | null {
    return trackedChangeAtSelection(this.activeView.state);
  }

  // -------------------------------------------------------------------------
  // Comments
  // -------------------------------------------------------------------------

  private readCachedComments(): DocxComment[] {
    const pkg = this.documentState.pkg;
    const cPart = pkg.relatedPart(this.documentState.mainPart, REL_TYPES.comments);
    const extPart = pkg.relatedPart(this.documentState.mainPart, REL_TYPES.commentsExtended);
    const cBytes = cPart ? pkg.getBytes(cPart) : undefined;
    const extBytes = extPart ? pkg.getBytes(extPart) : undefined;
    if (this.commentCache && this.commentCache.pkg === pkg && this.commentCache.cBytes === cBytes && this.commentCache.extBytes === extBytes) {
      return this.commentCache.raw;
    }
    const raw = readComments(this.documentState);
    this.commentCache = { pkg, cBytes, extBytes, raw };
    return raw;
  }

  /** All comment threads in the document, ordered by anchor position. */
  comments(): CommentThread[] {
    return buildCommentThreads(this.view.state.doc, this.readCachedComments());
  }

  /** Currently selected/highlighted comment thread id, if any. */
  get activeCommentId(): string | null {
    return this.selectedCommentId;
  }

  /**
   * Highlight a comment thread and optionally select & scroll its anchored range into view.
   * Pass `{ selectRange: false }` when highlighting from an in-body click so the caret is not overwritten.
   */
  selectComment(id: string | null, opts: { selectRange?: boolean } = {}): boolean {
    if (id === null) {
      if (this.selectedCommentId === null) return true;
      this.selectedCommentId = null;
      this.view.dispatch(this.view.state.tr.setMeta(REFRESH_COMMENTS, true).setMeta("addToHistory", false));
      return true;
    }
    const thread = this.comments().find((c) => c.id === id);
    if (!thread) return false;
    this.selectedCommentId = id;
    const tr = this.view.state.tr.setMeta(REFRESH_COMMENTS, true).setMeta("addToHistory", false);
    if (opts.selectRange !== false && thread.from !== undefined && thread.to !== undefined) {
      const f = Math.min(Math.max(0, thread.from), this.view.state.doc.content.size);
      const t = Math.min(Math.max(f, thread.to), this.view.state.doc.content.size);
      tr.setSelection(TextSelection.near(this.view.state.doc.resolve(f))).scrollIntoView();
      if (t > f) {
        try {
          tr.setSelection(TextSelection.create(this.view.state.doc, f, t)).scrollIntoView();
        } catch {
          // Keep TextSelection.near fallback when a comment range spans non-text positions.
        }
      }
    }
    this.view.dispatch(tr);
    return true;
  }

  /** Add a new comment anchored to the current selection (or caret). */
  addComment(text: string): CommentThread | null {
    if (this.opts.editable === false || this.story) return null;
    const trimmed = text.trim();
    if (!trimmed) return null;
    const { doc, selection } = this.view.state;
    const { from, to } = selection;
    if (!canAnchorComment(doc, from, to)) return null;
    const created = addCommentPart(this.documentState, {
      text: trimmed,
      author: this.authorName,
      existingIds: allCommentAnchorIds(doc),
    });
    if (!created) return null;
    this.ctx = loadContext(this.documentState);
    this.selectedCommentId = created.id;
    const tr = insertCommentAnchors(this.view.state.tr, from, to, created.id).setMeta(REFRESH_COMMENTS, true);
    this.view.dispatch(tr);
    return this.comments().find((c) => c.id === created.id) ?? null;
  }

  /** Add a reply to an existing comment thread. */
  replyToComment(parentId: string, text: string): CommentItem | null {
    if (this.opts.editable === false) return null;
    const created = addCommentPart(this.documentState, {
      text,
      author: this.authorName,
      parentId,
      existingIds: allCommentAnchorIds(this.view.state.doc),
    });
    if (!created) return null;
    this.ctx = loadContext(this.documentState);
    const tr = insertReplyReference(this.view.state.tr, parentId, created.id).setMeta(REFRESH_COMMENTS, true);
    this.view.dispatch(tr);
    if (!tr.docChanged) this.opts.onChange?.(this);
    return { id: created.id, author: created.author, date: created.date, initials: created.initials, text: created.text };
  }

  /** Mark a comment thread resolved or open (omit `resolved` to toggle). */
  resolveComment(id: string, resolved?: boolean): boolean {
    if (this.opts.editable === false) return false;
    const thread = this.comments().find((c) => c.id === id);
    if (!thread) return false;
    const next = resolved ?? !thread.resolved;
    if (!setCommentResolved(this.documentState, id, next)) return false;
    this.view.dispatch(this.view.state.tr.setMeta(REFRESH_COMMENTS, true).setMeta("addToHistory", false));
    this.opts.onChange?.(this);
    return true;
  }

  /** Delete a comment thread (and its replies) along with its body anchor markers. */
  deleteComment(id: string): boolean {
    if (this.opts.editable === false) return false;
    const raw = this.readCachedComments();
    if (!raw.some((c) => c.id === id)) return false;
    const toDelete = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const c of raw) {
        if (c.parentId && toDelete.has(c.parentId) && !toDelete.has(c.id)) {
          toDelete.add(c.id);
          grew = true;
        }
      }
    }
    if (hasLockedCommentAnchor(this.view.state.doc, toDelete)) return false;
    const deleted = deleteCommentPart(this.documentState, id);
    if (!deleted.length) return false;
    if (this.selectedCommentId && deleted.includes(this.selectedCommentId)) this.selectedCommentId = null;
    this.ctx = loadContext(this.documentState);
    const tr = removeCommentAnchors(this.view.state.tr, new Set(deleted)).setMeta(REFRESH_COMMENTS, true);
    this.view.dispatch(tr);
    if (!tr.docChanged) this.opts.onChange?.(this);
    return true;
  }

  // -------------------------------------------------------------------------
  // Clauses, cross-references and defined terms
  // -------------------------------------------------------------------------

  /** Numbered clauses and headings in the body, with live rendered numbers. */
  clauses(): ClauseInfo[] {
    return listClauses(this.view.state.doc, this.ctx);
  }

  /** All simple (`w:fldSimple`) and complex (`w:fldChar`) `REF` cross-references in the body. */
  crossReferences(): CrossReference[] {
    return listCrossReferences(this.view.state.doc, this.ctx);
  }

  /** Defined terms detected in the body together with every usage range. */
  definedTerms(): DefinedTerm[] {
    return listDefinedTerms(this.view.state.doc);
  }

  /** Move the body selection to `[from, to]` and scroll it into view. */
  goToRange(from: number, to = from): boolean {
    this.closeHeaderFooter(false);
    const doc = this.view.state.doc;
    const f = Math.min(Math.max(0, from), doc.content.size);
    const t = Math.min(Math.max(f, to), doc.content.size);
    let sel: Selection;
    try {
      sel = TextSelection.create(doc, f, t);
    } catch {
      sel = TextSelection.near(doc.resolve(f));
    }
    this.view.dispatch(this.view.state.tr.setSelection(sel).scrollIntoView());
    this.view.focus();
    return true;
  }

  // -------------------------------------------------------------------------
  // Different first page, odd and even pages
  // -------------------------------------------------------------------------

  /**
   * Whether section `section` (0-based) has a different first page. Defaults to
   * the section of the open header/footer, or else of the cursor.
   */
  differentFirstPage(section = this.currentSection()): boolean {
    const sectPr = documentSections(this.view.state.doc, this.ctx.sectPr)[section];
    return sectionInfo(this.documentState, sectPr).titlePg;
  }

  /**
   * Switch "Different first page" for a section (omit `on` to toggle).
   * Switching it off keeps the first-page header and footer for later. Returns
   * false in a read-only editor or if there is no such section.
   */
  setDifferentFirstPage(on?: boolean, section = this.currentSection()): boolean {
    if (this.opts.editable === false) return false;
    const count = documentSections(this.view.state.doc, this.ctx.sectPr).length;
    if (!Number.isInteger(section) || section < 0 || section >= count) return false;
    const current = this.differentFirstPage(section);
    const next = on ?? !current;
    if (next !== current) this.changePageSetting(() => this.updateSectionProps(section, count, (sectPr) => withTitlePg(sectPr, next)));
    return true;
  }

  /** Whether odd and even pages have different headers and footers. */
  get evenAndOddHeaders(): boolean {
    return this.ctx.evenAndOddHeaders;
  }

  /**
   * Switch "Different odd and even pages" for the document (omit `on` to
   * toggle). Switching it off keeps the even-page headers and footers for
   * later. Returns false in a read-only editor.
   */
  setEvenAndOddHeaders(on?: boolean): boolean {
    if (this.opts.editable === false) return false;
    const next = on ?? !this.evenAndOddHeaders;
    if (next !== this.evenAndOddHeaders) this.changePageSetting(() => setEvenAndOddHeaders(this.documentState, next));
    return true;
  }

  /**
   * Page size, orientation and margins of section `section` (0-based). Defaults
   * to the section of the open header/footer, or else of the cursor.
   */
  pageSetup(section = this.currentSection()): PageSetup {
    return readPageSetup(documentSections(this.view.state.doc, this.ctx.sectPr)[section]);
  }

  /**
   * Change the page size, orientation or margins of one section, or of all of
   * them; `"current"` is the one that `pageSetup()` reads: that of the open
   * header or footer, or else of the cursor. What `change` leaves out stays as it
   * is in each section, except that a page turned by `orientation` turns its
   * margins too, as in Word. A new width and height for all sections, without
   * an `orientation`, leaves landscape sections landscape. Not undone by Undo.
   *
   * Returns false, and changes nothing, in a read-only editor, if there is no
   * such section, if a side of the page is not between 36 and 1584 pt (Word's
   * limits), or if a section would have less than 72 pt for text either way.
   */
  setPageSetup(change: Partial<PageSetup>, section: number | "all" | "current" = "all"): boolean {
    if (this.opts.editable === false || !isValidChange(change)) return false;
    if (section === "current") section = this.currentSection();
    const target = section;
    const sections = documentSections(this.view.state.doc, this.ctx.sectPr);
    if (section !== "all" && !(Number.isInteger(section) && section >= 0 && section < sections.length)) return false;
    const targets = section === "all" ? sections : [sections[section]];
    // New paper for the whole document: each section keeps its own orientation.
    const paperOnly = section === "all" && change.orientation === undefined && change.widthPt !== undefined && change.heightPt !== undefined;
    const update = (sectPr: XElement | undefined) =>
      withPageSetup(sectPr, paperOnly ? { ...change, orientation: readPageSetup(sectPr).orientation } : change);
    const results = targets.map(update);
    if (!results.every(hasRoomForText)) return false;
    // For a section without properties, unchanged ones are empty.
    const changed = results.some((next, i) => next !== targets[i] && (targets[i] || elements(next).length > 0));
    if (changed) this.changePageSetting(() => this.updateSectionProps(target, sections.length, update));
    return true;
  }

  /** The section of the open header/footer, or else of the body cursor. */
  private currentSection(): number {
    if (this.story && this.lastLayout) {
      const slot = this.frames?.slotAt(this.lastLayout, this.story.target.page, this.story.target.kind);
      if (slot) return slot.section;
    }
    const { doc, selection } = this.view.state;
    const blocks = bodyBlocks(doc);
    const at = blocks.find((b) => selection.$from.pos < b.pos + b.node.nodeSize) ?? blocks[blocks.length - 1];
    return at?.section ?? 0;
  }

  /** The reference type (default, first, even) of the header/footer being edited. */
  private storySlotType(): HeaderFooterType | undefined {
    if (!this.story || !this.lastLayout) return undefined;
    // The last layout's section properties are stale until pagination runs again.
    const layout = { ...this.lastLayout, sections: documentSections(this.view.state.doc, this.ctx.sectPr) };
    return this.frames?.slotAt(layout, this.story.target.page, this.story.target.kind)?.type;
  }

  /** Apply a change to which headers and footers pages show, and redraw. */
  private changePageSetting(change: () => void) {
    const before = this.storySlotType();
    change();
    this.refreshContext();
    // The edited page now shows another header/footer.
    if (this.storySlotType() !== before) this.closeHeaderFooter(false);
    this.opts.onChange?.(this);
    this.opts.onUpdate?.(this);
  }

  /**
   * The page and the area (header area, footer area or body) at a viewport
   * point, or null in the web layout. Only the vertical position counts: a
   * point beside the pages names the area at its height. Hosts use it to
   * offer actions where they were clicked, such as editing that header.
   */
  zoneAt(point: { clientY: number }): { page: number; zone: StoryKind | "body" } | null {
    const layout = this.lastLayout;
    if (!this.frames || !layout) return null;
    const rect = this.page.getBoundingClientRect();
    const scale = this.page.offsetHeight ? rect.height / this.page.offsetHeight || 1 : 1;
    const y = (point.clientY - rect.top) / scale;
    const px = 96 / 72;
    let k = layout.pages.length - 1;
    while (k > 0 && layout.pages[k].top > y) k--;
    const g = layout.pages[k].geometry;
    const pageH = g.heightPt * px;
    const yIn = y - layout.pages[k].top;
    if (yIn < 0 || yIn > pageH) return null;
    const ext = this.frames.extents(layout.pages, k, layout.sections);
    const zone = yIn < g.marginTopPt * px + ext.top ? "header" : yIn > pageH - g.marginBottomPt * px - ext.bottom ? "footer" : "body";
    return { page: k, zone };
  }

  /**
   * Put the cursor at a viewport point, as a click does, in the view being
   * edited (the body, or the header or footer), or select a picture behind
   * the text there when no text lies on it. A point inside the current
   * selection leaves the selection as it is, so that a command can act on
   * it. Returns false when the point is not over that view: beside its text,
   * or in a header or footer area that is not being edited (unless on a body
   * picture behind the text).
   */
  placeCursor(clientX: number, clientY: number): boolean {
    const view = this.activeView;
    const behind = pictureBehindAt(view, clientX, clientY);
    if (behind !== null) {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, behind)).setMeta("pointer", true));
      view.focus();
      return true;
    }
    const rect = view.dom.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return false;
    if (!this.story) {
      // A press in a header or footer area is not a click in the body (as onMouseDown).
      const at = this.zoneAt({ clientY });
      if (at && at.zone !== "body") return false;
    }
    const pos = view.posAtCoords({ left: clientX, top: clientY });
    if (!pos) return false;
    const { doc, selection } = view.state;
    const inSelection = !selection.empty && selection.ranges.some((r) => pos.pos >= r.$from.pos && pos.pos <= r.$to.pos);
    if (!inSelection) {
      const target = pos.inside > -1 ? doc.nodeAt(pos.inside) : null;
      const $pos = doc.resolve(pos.pos);
      const next = target?.isAtom && NodeSelection.isSelectable(target)
        ? NodeSelection.create(doc, pos.inside)
        : TextSelection.between($pos, $pos, pos.affinity);
      view.dispatch(view.state.tr.setSelection(next).setMeta("pointer", true));
    }
    view.focus();
    return true;
  }

  /**
   * A press in a header or footer area is not a click in the body (which
   * would move the cursor to the nearest text, possibly scrolling away from
   * the double-click that follows). Word ignores a single click there too,
   * except on a body picture behind the text.
   */
  private onMouseDown = (e: MouseEvent) => {
    if (this.opts.editable === false || this.story?.box.contains(e.target as Node)) return;
    const at = this.zoneAt(e);
    if (at && at.zone !== "body") {
      if (!this.story && pictureBehindAt(this.view, e.clientX, e.clientY) !== null) return;
      e.preventDefault();
      e.stopPropagation();
    }
  };

  /** Double-click on a header or footer area edits it; on the body, returns to the body. */
  private onDoubleClick = (e: MouseEvent) => {
    if (this.opts.editable === false || this.story?.box.contains(e.target as Node)) return;
    const at = this.zoneAt(e);
    if (!at) return;
    if (at.zone === "body") {
      if (this.story) {
        e.preventDefault();
        this.closeHeaderFooter();
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.editHeaderFooter(at.zone, at.page);
  };


  /** Convenience wrappers for toolbar buttons. */
  readonly commands = {
    undo: () => this.exec(this.opts.collab ? yUndo : pmUndoFree),
    redo: () => this.exec(this.opts.collab ? yRedo : pmRedoFree),
    bold: () => this.exec(C.toggleRunFlag(this, "w:b")),
    italic: () => this.exec(C.toggleRunFlag(this, "w:i")),
    underline: () => this.exec(C.toggleUnderline(this)),
    strike: () => this.exec(C.toggleRunFlag(this, "w:strike")),
    superscript: () => this.exec(C.toggleVertAlign(this, "superscript")),
    subscript: () => this.exec(C.toggleVertAlign(this, "subscript")),
    fontFamily: (font: string | null) => this.exec(C.setFontFamily(font)),
    fontSize: (pt: number | null) => this.exec(C.setFontSize(pt)),
    color: (hex: string | null) => this.exec(C.setColor(hex)),
    highlight: (name: string | null) => this.exec(C.setHighlight(name)),
    clearFormatting: () => this.exec(C.clearRunFormatting),
    align: (jc: "left" | "center" | "right" | "both") => this.exec(C.setAlignment(jc)),
    paragraphStyle: (styleId: string) => this.exec(C.setParagraphStyle(this, styleId)),
    lineSpacing: (multiple: number) => this.exec(C.setLineSpacing(multiple)),
    indent: () => this.exec(chainCommands(C.changeListLevel(this, 1), C.shiftIndent(this, 1))),
    outdent: () => this.exec(chainCommands(C.changeListLevel(this, -1), C.shiftIndent(this, -1))),
    bulletList: () => this.exec(C.toggleList(this, "bullet")),
    numberedList: () => this.exec(C.toggleList(this, "decimal")),
    legalList: () => this.exec(C.toggleList(this, "legal")),
    pageBreak: () => this.exec(C.insertPageBreak),
    /** A field such as "PAGE" or "NUMPAGES" (page numbers in headers and footers). */
    field: (instr: string) => this.exec(C.insertField(instr)),
    editHeader: (page = 0) => this.editHeaderFooter("header", page),
    editFooter: (page = 0) => this.editHeaderFooter("footer", page),
    closeHeaderFooter: () => this.closeHeaderFooter(),
    differentFirstPage: (on?: boolean, section?: number) => this.setDifferentFirstPage(on, section),
    evenAndOddHeaders: (on?: boolean) => this.setEvenAndOddHeaders(on),
    table: (rows: number, cols: number) => this.exec(C.insertTable(this, rows, cols)),
    image: (bytes: Uint8Array, ext: string, widthPx: number, heightPx: number) => this.exec(C.insertImage(this, bytes, ext, widthPx, heightPx)),
    pictureLayout: (change: PictureLayoutChange) => {
      if (this.opts.editable === false) return false;
      const undoManager = this.opts.collab
        ? (yUndoPluginKey.getState(this.activeView.state) as { undoManager?: { stopCapturing(): void } } | undefined)?.undoManager
        : undefined;
      undoManager?.stopCapturing();
      const ok = this.exec(C.setPictureLayout(change, anchorFrameOf(this.cursorGeometry())));
      undoManager?.stopCapturing();
      return ok;
    },
    link: (href: string | null) => this.exec(C.setLink(this, href)),
    trackChanges: (on?: boolean) => this.setTrackChanges(on),
    acceptChange: (id?: string) => this.exec(resolveTrackedChange("accept", id)),
    rejectChange: (id?: string) => this.exec(resolveTrackedChange("reject", id)),
    acceptAllChanges: () => this.exec(resolveAllTrackedChanges("accept")),
    rejectAllChanges: () => this.exec(resolveAllTrackedChanges("reject")),
    nextChange: () => this.exec(navigateTrackedChange(1)),
    previousChange: () => this.exec(navigateTrackedChange(-1)),
    addComment: (text: string) => this.addComment(text) !== null,
    replyToComment: (parentId: string, text: string) => this.replyToComment(parentId, text) !== null,
    resolveComment: (id: string, resolved?: boolean) => this.resolveComment(id, resolved),
    deleteComment: (id: string) => this.deleteComment(id),
    selectComment: (id: string | null) => this.selectComment(id),
    insertCrossReference: (targetPos: number, mode: "number" | "text" = "number") => {
      if (this.opts.editable === false || this.story) return false;
      return this.exec(insertCrossReference(this.ctx, targetPos, mode));
    },
    updateCrossReferences: () => {
      if (this.opts.editable === false || this.story) return false;
      return this.exec(updateCrossReferences(this.ctx));
    },
    moveClause: (clausePos: number, direction: "up" | "down") => {
      if (this.opts.editable === false || this.story) return false;
      return this.exec(moveClause(this.ctx, clausePos, direction));
    },
    insertSubClause: () => {
      if (this.opts.editable === false || this.story) return false;
      return this.exec(insertSubClause(this.ctx));
    },
    goToRange: (from: number, to?: number) => this.goToRange(from, to),
  };

  /** Formatting at the cursor, for toolbars. */
  formatState(): FormatState {
    const state = this.activeView.state;
    const { $from, empty } = state.selection;
    const para = $from.parent.type.name === "paragraph" ? $from.parent : null;
    let marks = state.storedMarks ?? $from.marks();
    if (!empty) {
      const after = $from.nodeAfter;
      if (after) marks = after.marks;
    }
    const rPr = effectiveRPr(this.ctx, para, marks);
    const pPr = para ? effectivePPr(this.ctx, para) : [];
    const rFonts = getProp(rPr, "w:rFonts");
    const fontFamily = attr(rFonts, "w:ascii") ?? attr(rFonts, "w:hAnsi") ?? themeFont(this.ctx.theme, attr(rFonts, "w:asciiTheme") ?? attr(rFonts, "w:hAnsiTheme"));
    const sz = getPropVal(rPr, "w:sz");
    const u = getProp(rPr, "w:u");
    const jc = getPropVal(pPr, "w:jc");
    const link = marks.find((m) => m.type.name === "link");
    const color = getPropVal(rPr, "w:color");
    const undoManager = this.opts.collab ? (yUndoPluginKey.getState(state) as { undoManager?: { undoStack: unknown[]; redoStack: unknown[] } } | undefined)?.undoManager : undefined;
    const sel = state.selection;
    const picNode = sel instanceof NodeSelection && sel.node.type.name === "opaque_inline" && sel.node.attrs.para === false ? sel.node : null;
    const picture = picNode ? pictureLayout(picNode.attrs.x as XElement, anchorFrameOf(this.cursorGeometry())) : null;
    return {
      bold: onOff(rPr, "w:b") === true,
      italic: onOff(rPr, "w:i") === true,
      underline: !!u && attr(u, "w:val") !== "none",
      strike: onOff(rPr, "w:strike") === true,
      superscript: getPropVal(rPr, "w:vertAlign") === "superscript",
      subscript: getPropVal(rPr, "w:vertAlign") === "subscript",
      fontFamily,
      fontSizePt: sz ? halfPtToPt(sz) : 10,
      color: color && color !== "auto" ? color : undefined,
      highlight: getPropVal(rPr, "w:highlight"),
      align: jc === "center" ? "center" : jc === "right" || jc === "end" ? "right" : jc === "both" || jc === "distribute" ? "both" : "left",
      styleId: (para && getPropVal(para.attrs.pPr, "w:pStyle")) ?? this.ctx.styles.defaultParagraphStyle,
      list: C.activeList(state, this.ctx),
      link: typeof link?.attrs.href === "string" ? link.attrs.href : null,
      canUndo: undoManager ? undoManager.undoStack.length > 0 : undoDepth(state) > 0,
      canRedo: undoManager ? undoManager.redoStack.length > 0 : redoDepth(state) > 0,
      trackChanges: this.tracking,
      hasTrackedChanges: listTrackedChanges(state.doc).length > 0,
      onTrackedChange: trackedChangeAtSelection(state) !== null,
      commentCount: this.comments().length,
      picture,
    };
  }

  /** Paragraph styles for a style picker, in Word's gallery order. */
  paragraphStyles(): StyleOption[] {
    const used = new Set<string>();
    this.view.state.doc.descendants((n) => {
      const s = n.type.name === "paragraph" ? getPropVal(n.attrs.pPr, "w:pStyle") : undefined;
      if (s) used.add(s);
      return true;
    });
    return [...this.ctx.styles.styles.values()]
      .filter((s) => s.type === "paragraph" && (s.quickFormat || used.has(s.id) || s.isDefault))
      .sort((a, b) => (a.uiPriority ?? 99) - (b.uiPriority ?? 99) || a.name.localeCompare(b.name))
      .map((s) => ({ id: s.id, name: displayStyleName(s.name) }));
  }

  focus() {
    this.activeView.focus();
  }

  destroy() {
    this.shared?.destroy();
    this.story?.destroy();
    this.story = undefined;
    this.page.removeEventListener("dblclick", this.onDoubleClick, true);
    this.page.removeEventListener("mousedown", this.onMouseDown, true);
    this.frames?.destroy();
    this.view.destroy();
    // After the view, whose pictures stop watching; this revokes the rest.
    this.media.destroy();
    this.root.remove();
  }
}

function displayStyleName(name: string): string {
  // Built-in style names are stored lower-case ("heading 1"); Word displays them capitalised.
  return name.replace(/^\w/, (c) => c.toUpperCase());
}

function injectBaseCss(doc: Document) {
  if (baseCssInjected && doc.getElementById("essman-base-css")) return;
  const style = doc.createElement("style");
  style.id = "essman-base-css";
  style.textContent = BASE_CSS;
  doc.head.appendChild(style);
  baseCssInjected = true;
}

export { Selection, TextSelection };
