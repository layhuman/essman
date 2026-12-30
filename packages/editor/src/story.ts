/**
 * Editing a header or footer in place, as in Word: a second ProseMirror view
 * over the part's content (readStory), placed above the body at the
 * header's position on one page. Every change is written back to the part
 * (writeStory), so the other pages, pagination and export see it at once.
 */
import { EditorState, type Plugin, type Transaction } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { schema, restoreAtomMarks } from "@essman/model";
import type * as Y from "yjs";
import { type EssmanDocument, readStory, writeStory, getMedia } from "@essman/docx";
import type { PageGeometry } from "./stylesheet.js";
import { opaqueInlineView, placePageAnchors, BROWSER_IMAGE } from "./nodeviews.js";
import { clipboardSerializer, clipboardParser } from "./clipboard.js";
import { fillFields } from "./pages.js";
import { fitTabs } from "./tabs.js";
import { anchorFrameOf } from "./sections.js";

export type StoryKind = "header" | "footer";

export interface StoryTarget {
  kind: StoryKind;
  /** Page index (0-based) whose header/footer is edited. */
  page: number;
  /** The part, e.g. word/header1.xml. */
  part: string;
}

export interface StoryHost {
  document(): EssmanDocument;
  /** The edited page's size and margins. */
  geometry(): PageGeometry;
  /** Distance of the page's header/footer from the paper edge, in points. */
  distancePt(): number;
  /** Top of the edited page's paper, in px from the first page's top. */
  pageTopPx(): number;
  /** Field values on the edited page. */
  fields(): { page: string; numPages: string };
  /** The part's content in a shared document, which is then edited directly. */
  fragment?: Y.XmlFragment;
  plugins(fragment?: Y.XmlFragment): Plugin[];
  tabSheet(): CSSStyleSheet;
  /** Scope for this editor's tab width rules (see tabs.ts). */
  tabScope: string;
  /** Optional transaction hook (e.g. Track Changes). */
  transformTransaction?: (state: EditorState, tr: Transaction) => Transaction;
  /** Called after the part was rewritten. */
  changed(): void;
  /** Called after every transaction. */
  updated(): void;
}

export class StoryEditor {
  readonly view: EditorView;
  readonly box: HTMLElement;
  private urls = new Map<string, string>();

  constructor(layer: HTMLElement, readonly target: StoryTarget, private host: StoryHost) {
    const doc = layer.ownerDocument;
    this.box = doc.createElement("div");
    this.box.className = `essman-hf essman-${target.kind} essman-hf-editing`;
    this.box.dataset.label = target.kind === "header" ? "Header" : "Footer";
    layer.appendChild(this.box);
    this.place();

    // Shared content cannot show this page's number: it is the same for everybody.
    const blocks: PMNode[] = [];
    if (!host.fragment) readStory(host.document().pkg, target.part).forEach((b) => blocks.push(fillFields(b, host.fields())));
    let ready = false;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    const media = {
      mediaUrl: (rId: string) => this.mediaUrl(rId),
      // The edited page's, whatever the story document's own (single) section says.
      anchorFrame: () => anchorFrameOf(host.geometry()),
    };
    this.view = new EditorView(this.box, {
      state: EditorState.create({ schema, doc: host.fragment ? undefined : schema.nodes.doc.create(null, blocks), plugins: host.plugins(host.fragment) }),
      nodeViews: { opaque_inline: opaqueInlineView(media) },
      clipboardSerializer: clipboardSerializer({ document: () => host.document(), part: () => target.part }),
      clipboardParser: clipboardParser({ document: () => host.document(), part: () => target.part }),
      attributes: { spellcheck: "true", lang: "en", "aria-label": target.kind === "header" ? "Header" : "Footer", "data-tab-scope": host.tabScope },
      dispatchTransaction(this: EditorView, tr) {
        // The plugin for shared cursors dispatches with a delay, when the header may be closed.
        if (this.isDestroyed) return;
        // Plugins may dispatch while the view is being constructed.
        const nextTr = ready && host.transformTransaction ? host.transformTransaction(this.state, tr) : tr;
        this.updateState(this.state.apply(nextTr));
        if (!ready) return;
        if (nextTr.docChanged) self.save();
        self.afterUpdate();
        host.updated();
      },
    });
    ready = true;
    this.afterUpdate();
  }

  /** The shared content being edited, if the document is shared. */
  get fragment(): Y.XmlFragment | undefined {
    return this.host.fragment;
  }

  /** Position the box over page `target.page`'s header or footer area. */
  place() {
    const g = this.host.geometry();
    const top = this.host.pageTopPx();
    const dist = this.host.distancePt();
    // Pages are centred over the layer (see sections.ts).
    Object.assign(this.box.style, { left: `calc(50% - ${g.widthPt / 2}pt + ${g.marginLeftPt}pt)`, width: `${g.widthPt - g.marginLeftPt - g.marginRightPt}pt`, right: "auto" });
    if (this.target.kind === "header") Object.assign(this.box.style, { top: `calc(${top}px + ${dist}pt)`, transform: "" });
    else Object.assign(this.box.style, { top: `calc(${top}px + ${g.heightPt - dist}pt)`, transform: "translateY(-100%)" });
  }

  /** The edited content as the part will store it. */
  content(): PMNode {
    return restoreAtomMarks(this.view.state.doc);
  }

  private save() {
    // The part of a shared document is written from its fragment (shared.ts).
    if (this.host.fragment) return this.host.changed();
    const d = this.host.document();
    d.pkg.setXml(this.target.part, writeStory(this.content(), d.pkg, this.target.part));
    this.host.changed();
  }

  private afterUpdate() {
    fitTabs(this.view.dom as HTMLElement, this.host.tabSheet());
    const g = this.host.geometry();
    const layer = this.box.parentElement;
    if (!layer) return;
    // The layer covers every page, so its rounded height is at most half a pixel off at any depth.
    const rect = layer.getBoundingClientRect();
    const scale = layer.offsetHeight ? rect.height / layer.offsetHeight || 1 : 1;
    placePageAnchors(this.box, () => ({ page: g, paperTop: rect.top + this.host.pageTopPx() * scale, scale }));
  }

  private mediaUrl(rId: string): string | undefined {
    const cached = this.urls.get(rId);
    if (cached) return cached;
    const media = getMedia(this.host.document(), rId, this.target.part);
    if (!media || !BROWSER_IMAGE.test(media.contentType)) return undefined;
    const url = URL.createObjectURL(new Blob([media.bytes as BlobPart], { type: media.contentType }));
    this.urls.set(rId, url);
    return url;
  }

  destroy() {
    // Drop this editor's tab rules.
    const empty = this.box.ownerDocument.createElement("div");
    empty.dataset.tabScope = this.host.tabScope;
    fitTabs(empty, this.host.tabSheet());
    this.view.destroy();
    this.box.remove();
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
  }
}
