/**
 * EssmanEditor: a framework-agnostic, Word-compatible editor.
 *
 *   const editor = new EssmanEditor(element, { document: importDocx(bytes) });
 *   editor.commands.bold();
 *   const docx = editor.exportDocx();
 */
import { EditorState, type Command, type Plugin, TextSelection, Selection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { DOMSerializer, type Node as PMNode, Fragment } from "prosemirror-model";
import { keymap } from "prosemirror-keymap";
import { history, undo as pmUndo, redo as pmRedo, undoDepth, redoDepth } from "prosemirror-history";
import { baseKeymap, chainCommands } from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import * as Y from "yjs";
import { ySyncPlugin, yCursorPlugin, yUndoPlugin, undo as yUndo, redo as yRedo, yUndoPluginKey, prosemirrorToYXmlFragment } from "y-prosemirror";
import type { Awareness } from "y-protocols/awareness";
import {
  OpcPackage, REL_TYPES, CT, ROOT_NS_ATTRS, addList as addListXml, parseXml, child, elements, getPropVal, getProp, attr, onOff, themeFont, halfPtToPt,
  type ListKind, type ParsedXml,
} from "@essman/ooxml";
import { schema, withClipboardData, restoreAtomMarks } from "@essman/model";
import {
  type EssmanDocument, type DocumentContext, importDocx, exportDocx, loadContext, getMedia, addMedia, createDocument, fromPackage,
} from "@essman/docx";
import { BASE_CSS, documentCss, pageGeometry, type PageGeometry } from "./stylesheet.js";
import { layoutPlugin, REFRESH_LAYOUT } from "./layout.js";
import { paginationPlugin, whenLayoutSettled, type PaginationHost, type LayoutResult } from "./pagination.js";
import { PageFrames } from "./pages.js";
import { printDocumentHtml, printCss, inlineBlobUrls } from "./print.js";
import { noteLabels, type NoteLabels } from "./notes.js";
import { atomMarksPlugin } from "./atom-marks.js";
import { opaqueInlineView, BROWSER_IMAGE } from "./nodeviews.js";
import { effectiveRPr, effectivePPr } from "./format.js";
import * as C from "./commands.js";
import { goToCell } from "./tables.js";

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
  private mediaUrls = new Map<string, string>();
  private readonly opts: EditorOptions;
  private yparts?: Y.Map<Uint8Array>;
  private applyingRemoteParts = false;
  /** False while the view is being constructed (plugins may dispatch then). */
  private ready = false;
  private readonly paged: boolean;
  private gap: number;
  private frames?: PageFrames;
  private lastLayout?: LayoutResult;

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
        tabSheet: () => this.tabSheet(),
        tabScope: `${this.scopeClass}-frames`,
      });
    }

    this.documentState = this.setupDocument(opts);
    this.ctx = loadContext(this.documentState);
    this.geometry = pageGeometry(this.ctx);
    this.renderDocumentChrome();

    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    this.view = new EditorView(this.page, {
      state: this.createState(this.documentState.doc),
      editable: () => opts.editable !== false,
      nodeViews: { opaque_inline: opaqueInlineView(this) },
      clipboardSerializer: clipboardSerializer(),
      dispatchTransaction(this: EditorView, tr) {
        // `this` is the view: plugins may dispatch while it is being constructed.
        this.updateState(this.state.apply(tr));
        if (!self.ready) return;
        if (tr.docChanged) self.opts.onChange?.(self);
        self.opts.onUpdate?.(self);
      },
      attributes: { spellcheck: "true", lang: "en", "data-tab-scope": `${this.scopeClass}-body` },
    });
    this.ready = true;
  }

  // -------------------------------------------------------------------------
  // Setup
  // -------------------------------------------------------------------------

  private setupDocument(opts: EditorOptions): EssmanDocument {
    const seed = opts.document ?? createDocument();
    if (!opts.collab) {
      this.watchPackage(seed.pkg);
      return seed;
    }
    const { ydoc } = opts.collab;
    const fragment = ydoc.getXmlFragment(opts.collab.fragment ?? "body");
    const parts = ydoc.getMap<Uint8Array>(opts.collab.parts ?? "parts");
    this.yparts = parts;
    if (parts.size === 0) {
      ydoc.transact(() => {
        // Share every part; the body lives in the fragment, so strip it from document.xml.
        for (const [name, bytes] of seed.pkg.parts) {
          parts.set(name, toYBytes(name === seed.mainPart ? shellOnly(seed.pkg, name) : bytes));
        }
        if (fragment.length === 0) prosemirrorToYXmlFragment(seed.doc, fragment);
      });
    }
    const pkg = new OpcPackage();
    parts.forEach((bytes, name) => pkg.parts.set(name, bytes));
    const d = fromPackage(pkg);
    this.watchPackage(pkg);
    parts.observe((ev) => {
      if (ev.transaction.local) return;
      this.applyingRemoteParts = true;
      try {
        for (const key of ev.keysChanged) {
          const v = parts.get(key);
          if (v) pkg.parts.set(key, v);
          else pkg.parts.delete(key);
        }
      } finally {
        this.applyingRemoteParts = false;
      }
      this.refreshContext();
    });
    return d;
  }

  private watchPackage(pkg: OpcPackage) {
    pkg.onChange = (name, data) => {
      if (this.applyingRemoteParts || !this.yparts) return;
      if (data) this.yparts.set(name, toYBytes(data));
      else this.yparts.delete(name);
    };
  }

  private createState(doc: PMNode): EditorState {
    const collab = this.opts.collab;
    const undo = collab ? yUndo : pmUndo;
    const redo = collab ? yRedo : pmRedo;
    const plugins: Plugin[] = [];
    if (collab) {
      const fragment = collab.ydoc.getXmlFragment(collab.fragment ?? "body");
      plugins.push(ySyncPlugin(fragment));
      if (collab.awareness) plugins.push(yCursorPlugin(collab.awareness));
      plugins.push(yUndoPlugin());
    } else {
      plugins.push(history());
    }
    plugins.push(
      keymap({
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
        Enter: C.splitParagraph(this),
        "Shift-Enter": C.insertLineBreak,
        "Mod-Enter": C.insertPageBreak,
        Tab: chainCommands(C.changeListLevel(this, 1), goToCell(1), C.insertTab),
        "Shift-Tab": chainCommands(C.changeListLevel(this, -1), goToCell(-1)),
        Backspace: C.backspaceList,
      }),
      keymap(baseKeymap),
      dropCursor(),
      gapCursor(),
      layoutPlugin(() => this.ctx),
      paginationPlugin(this.paginationHost()),
      atomMarksPlugin(),
      ...(this.opts.plugins ?? []),
    );
    return EditorState.create({ schema, doc: collab ? undefined : doc, plugins });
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
    const g = this.geometry;
    Object.assign(this.page.style, {
      width: `${g.widthPt}pt`,
      minHeight: `${g.heightPt}pt`,
      padding: `${g.marginTopPt}pt ${g.marginRightPt}pt ${g.marginBottomPt}pt ${g.marginLeftPt}pt`,
    });
    this.frames?.invalidate();
  }

  private paginationHost(): PaginationHost {
    return {
      context: () => this.ctx,
      finalSectPr: () => this.ctx.sectPr,
      metrics: () => {
        if (!this.paged) return null;
        const g = this.geometry;
        const px = 96 / 72;
        return { pageHeight: g.heightPt * px, marginTop: g.marginTopPt * px, marginBottom: g.marginBottomPt * px, gap: this.gap };
      },
      tabSheet: () => this.tabSheet(),
      pageExtents: (pages, k, sections) => this.frames?.extents(pages, k, sections) ?? { top: 0, bottom: 0 },
      notes: {
        height: (id) => this.frames?.noteHeight(id) ?? 0,
        separator: () => this.frames?.separatorHeight() ?? 0,
      },
      onLayout: (result) => {
        this.lastLayout = result;
        this.frames?.render(result);
        this.opts.onLayout?.(this);
      },
    };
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
   * convert to PDF (each page is exactly one printed page).
   */
  async printableHtml(): Promise<string> {
    if (!this.paged) throw new Error("printableHtml() needs the print layout");
    const prevGap = this.gap;
    this.gap = 0;
    this.root.classList.add("essman-printing");
    try {
      this.relayout();
      await this.layoutSettled();
      const tabRules = [...this.tabSheet().cssRules].map((r) => r.cssText).join("\n");
      return printDocumentHtml(await inlineBlobUrls(this.page.outerHTML), `${BASE_CSS}\n${this.styleEl.textContent ?? ""}\n${tabRules}`, this.scopeClass, this.geometry, this.pageCount);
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
    if (!this.paged) throw new Error("printLayout() needs the print layout");
    const prevGap = this.gap;
    this.gap = 0;
    this.root.classList.add("essman-printing");
    this.relayout();
    await this.layoutSettled();
    const doc = this.root.ownerDocument;
    const style = doc.createElement("style");
    style.textContent = printCss(this.geometry, this.pageCount);
    doc.head.appendChild(style);
    return () => {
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
    for (const url of this.mediaUrls.values()) URL.revokeObjectURL(url);
    this.mediaUrls.clear();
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

  contentWidthPt(): number {
    return this.geometry.widthPt - this.geometry.marginLeftPt - this.geometry.marginRightPt;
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
    const numId = addListXml(xml.root, kind);
    d.pkg.setXml(part, xml);
    this.ctx = loadContext(d);
    return numId;
  }

  addImage(bytes: Uint8Array, ext: string): string {
    return addMedia(this.documentState, bytes, ext);
  }

  private labelsFor?: { doc: PMNode; ctx: DocumentContext; labels: NoteLabels };
  /** Footnote/endnote numbers for the current document. */
  private noteLabels(): NoteLabels {
    const doc = this.view.state.doc;
    if (this.labelsFor?.doc !== doc || this.labelsFor.ctx !== this.ctx) this.labelsFor = { doc, ctx: this.ctx, labels: noteLabels(doc, this.ctx) };
    return this.labelsFor.labels;
  }

  /** @internal Used by the picture node view. */
  anchorFrame() {
    const g = this.geometry;
    return { contentWidthPt: g.widthPt - g.marginLeftPt - g.marginRightPt, marginLeftPt: g.marginLeftPt, pageWidthPt: g.widthPt };
  }

  mediaUrl(rId: string): string | undefined {
    const cached = this.mediaUrls.get(rId);
    if (cached) return cached;
    const media = getMedia(this.documentState, rId);
    if (!media || !BROWSER_IMAGE.test(media.contentType)) return undefined;
    const url = URL.createObjectURL(new Blob([media.bytes as BlobPart], { type: media.contentType }));
    this.mediaUrls.set(rId, url);
    return url;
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
    const d = document instanceof Uint8Array || document instanceof ArrayBuffer ? importDocx(document) : document;
    if (this.opts.collab && this.yparts) {
      const ydoc = this.opts.collab.ydoc;
      ydoc.transact(() => {
        this.yparts!.clear();
        for (const [name, bytes] of d.pkg.parts) this.yparts!.set(name, toYBytes(name === d.mainPart ? shellOnly(d.pkg, name) : bytes));
      });
      this.applyingRemoteParts = true;
      this.documentState.pkg.parts.clear();
      for (const [k, v] of d.pkg.parts) this.documentState.pkg.parts.set(k, v);
      this.applyingRemoteParts = false;
      this.refreshContext();
      const tr = this.view.state.tr.replaceWith(0, this.view.state.doc.content.size, d.doc.content);
      this.view.dispatch(tr);
      return;
    }
    this.watchPackage(d.pkg);
    this.documentState = d;
    this.refreshContext();
    this.view.updateState(this.createState(d.doc));
    this.opts.onChange?.(this);
    this.opts.onUpdate?.(this);
  }

  /** Run a ProseMirror command against the editor. */
  exec(command: Command): boolean {
    const ok = command(this.view.state, this.view.dispatch, this.view);
    this.view.focus();
    return ok;
  }

  /** Convenience wrappers for toolbar buttons. */
  readonly commands = {
    undo: () => this.exec(this.opts.collab ? yUndo : pmUndo),
    redo: () => this.exec(this.opts.collab ? yRedo : pmRedo),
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
    table: (rows: number, cols: number) => this.exec(C.insertTable(this, rows, cols)),
    image: (bytes: Uint8Array, ext: string, widthPx: number, heightPx: number) => this.exec(C.insertImage(this, bytes, ext, widthPx, heightPx)),
    link: (href: string | null) => this.exec(C.setLink(this, href)),
  };

  /** Formatting at the cursor, for toolbars. */
  formatState(): FormatState {
    const state = this.view.state;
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
      link: (link?.attrs.href as string | null) ?? null,
      canUndo: undoManager ? undoManager.undoStack.length > 0 : undoDepth(state) > 0,
      canRedo: undoManager ? undoManager.redoStack.length > 0 : redoDepth(state) > 0,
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
    this.view.focus();
  }

  destroy() {
    for (const url of this.mediaUrls.values()) URL.revokeObjectURL(url);
    this.frames?.destroy();
    this.view.destroy();
    this.root.remove();
  }
}

/** Yjs type-checks binary content against this realm's Uint8Array. */
function toYBytes(b: Uint8Array): Uint8Array {
  return b.constructor === Uint8Array ? b : new Uint8Array(b);
}

/** document.xml with an empty body (keeping the final w:sectPr). */
function shellOnly(pkg: OpcPackage, part: string): Uint8Array {
  const xml = pkg.getXml(part)!;
  const body = child(xml.root, "w:body");
  if (body) {
    const kids = elements(body);
    const last = kids[kids.length - 1];
    body.c = last?.n === "w:sectPr" ? [last] : [];
  }
  const p = new OpcPackage();
  p.setXml(part, xml);
  return p.getBytes(part)!;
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

function clipboardSerializer(): DOMSerializer {
  const base = DOMSerializer.fromSchema(schema);
  return new (class extends DOMSerializer {
    override serializeFragment(fragment: Fragment, options?: { document?: Document }, target?: HTMLElement | DocumentFragment) {
      return withClipboardData(() => super.serializeFragment(fragment, options, target));
    }
  })(base.nodes, base.marks);
}

export { Selection, TextSelection };
