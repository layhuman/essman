/** Node views for content that needs the package to render (pictures). */
import { DOMSerializer, type Node as PMNode } from "prosemirror-model";
import type { Decoration, NodeView } from "prosemirror-view";
import { findImageRef, anchorPlacement, anchorCss, anchorPageTopPt, type AnchorFrame, type AnchorPage } from "@essman/model";
import type { XElement } from "@essman/ooxml";
import { getMedia, type EssmanDocument } from "@essman/docx";

export interface MediaSource {
  /** An object URL for an image relationship of the main part, if displayable. */
  mediaUrl(rId: string): string | undefined;
  /**
   * Call `onChange` when the URL of `rId` changes, until the returned function
   * is called. Without it, a mounted picture keeps the URL it was drawn with.
   */
  watchMedia?(rId: string, onChange: () => void): () => void;
  /** The text column and page, for positioning the floating picture with these decorations. */
  anchorFrame(decorations: readonly Decoration[]): AnchorFrame;
}

interface CachedUrl {
  url: string;
  part: string;
  bytes: Uint8Array;
}

/**
 * The object URLs of one part's pictures. A URL lives while a mounted picture
 * shows it: printing reads the pictures on the page through these URLs.
 */
export class MediaUrlCache {
  private urls = new Map<string, CachedUrl>();
  private watchers = new Map<string, Set<() => void>>();

  constructor(private document: () => EssmanDocument, private part: () => string) {}

  mediaUrl(rId: string): string | undefined {
    const cached = this.urls.get(rId);
    if (cached) return cached.url;
    const media = this.media(rId);
    return media && this.create(rId, media);
  }

  /** Watch `rId`; its URL is revoked when the last watcher leaves. */
  watch(rId: string, onChange: () => void): () => void {
    let set = this.watchers.get(rId);
    if (!set) this.watchers.set(rId, (set = new Set()));
    set.add(onChange);
    return () => {
      const current = this.watchers.get(rId);
      if (!current?.delete(onChange) || current.size) return;
      this.watchers.delete(rId);
      const cached = this.urls.get(rId);
      if (cached) URL.revokeObjectURL(cached.url);
      this.urls.delete(rId);
    };
  }

  /** After the package changed: replace the URLs of changed images, drop the unwatched ones. */
  refresh(): void {
    for (const rId of new Set([...this.urls.keys(), ...this.watchers.keys()])) {
      const media = this.media(rId);
      const prev = this.urls.get(rId);
      const active = !!this.watchers.get(rId)?.size;
      if (active && prev && media && prev.part === media.part && bytesEqual(prev.bytes, media.bytes)) continue;
      if (active && media) this.create(rId, media);
      else this.urls.delete(rId);
      // The mounted pictures switch first, so none is left on a dead URL.
      for (const onChange of this.watchers.get(rId) ?? []) onChange();
      if (prev) URL.revokeObjectURL(prev.url);
    }
  }

  destroy(): void {
    for (const { url } of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.watchers.clear();
  }

  private media(rId: string) {
    const media = getMedia(this.document(), rId, this.part());
    return media && BROWSER_IMAGE.test(media.contentType) ? media : undefined;
  }

  private create(rId: string, media: { part: string; bytes: Uint8Array; contentType: string }): string {
    const url = URL.createObjectURL(new Blob([media.bytes as BlobPart], { type: media.contentType }));
    this.urls.set(rId, { url, part: media.part, bytes: media.bytes });
    return url;
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  return a.every((v, i) => v === b[i]);
}

/** Positions a picture box per its wp:anchor, if it has one (see @essman/model anchor). */
export function applyAnchor(box: HTMLElement, x: XElement, frame: AnchorFrame): void {
  const placement = anchorPlacement(x);
  if (!placement) return;
  const { className, css } = anchorCss(placement, frame);
  box.classList.add("essman-anchor", className);
  for (const [k, v] of Object.entries(css)) box.style.setProperty(k, v);
  if (className !== "essman-anchor-abs") return;
  if (placement.v.relativeFrom !== "paragraph" && placement.v.relativeFrom !== "line") box.dataset.anchorPage = JSON.stringify(placement);
  // `top` counts from inside the paragraph's top border, which does not move the picture in Word.
  else box.style.marginTop = "calc(-1*var(--pb-top-w,0pt))";
}

/** The page a picture is drawn on. */
export interface PictureSheet {
  /** Its size and margins. */
  page: AnchorPage;
  /** The top of its paper, in client px. */
  paperTop: number;
  /**
   * Client px per CSS px (the editor may be inside a scaled element). Take it
   * from something at least as tall as the page: `offsetHeight` is a whole
   * number, and its error grows with the picture's distance from the paper's
   * top divided by the measured height.
   */
  scale: number;
}

/**
 * Move absolutely positioned pictures whose vertical position is relative to
 * the page or its margins, now that their paragraphs are laid out.
 * `sheetOf` gives each picture's page.
 */
export function placePageAnchors(root: ParentNode, sheetOf: (el: HTMLElement) => PictureSheet | undefined): void {
  for (const el of root.querySelectorAll<HTMLElement>("[data-anchor-page]")) {
    const placement = JSON.parse(el.dataset.anchorPage!);
    const sheet = sheetOf(el);
    if (!sheet) continue;
    const want = anchorPageTopPt(placement, sheet.page);
    if (want === null) continue;
    // The picture's containing block is its paragraph.
    const para = el.offsetParent as HTMLElement | null;
    if (!para) continue;
    // `top` counts from inside its border (computed in unscaled px; clientTop is a whole number).
    const border = parseFloat(getComputedStyle(para).borderTopWidth) || 0;
    const paraTopPt = ((para.getBoundingClientRect().top - sheet.paperTop) / sheet.scale + border) * 0.75;
    el.style.top = `${+(want - paraTopPt).toFixed(2)}pt`;
  }
}

const BROWSER_IMAGE = /^image\/(png|jpeg|gif|bmp|svg\+xml|webp)$/;
export { BROWSER_IMAGE };

export function opaqueInlineView(media: MediaSource) {
  return (node: PMNode, _view: unknown, _getPos: unknown, decorations: readonly Decoration[]): NodeView => {
    const x = node.attrs.x as XElement;
    const ref = findImageRef(x);
    if (!ref) {
      const { dom } = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node));
      return { dom: dom as HTMLElement };
    }
    const span = document.createElement("span");
    span.className = "essman-opaque essman-picture";
    span.dataset.kind = x.n.replace(/^\w+:/, "");
    span.contentEditable = "false";
    let box = span;
    /** Draws the picture in `box`, again when its URL changes. */
    const renderMedia = () => {
      const url = media.mediaUrl(ref.rId);
      if (url) {
        if (box.firstElementChild instanceof HTMLImageElement && box.firstElementChild.src === url) return;
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        img.draggable = false;
        if (ref.widthPt) img.style.width = `${ref.widthPt}pt`;
        if (ref.heightPt) img.style.height = `${ref.heightPt}pt`;
        box.replaceChildren(img);
      } else {
        // EMF/WMF/TIFF and missing images: a sized placeholder.
        const placeholder = document.createElement("span");
        placeholder.style.cssText = `display:inline-block;vertical-align:baseline;background:#f1f3f4;border:1px dashed #9aa3ad;width:${ref.widthPt ?? 72}pt;height:${ref.heightPt ?? 72}pt`;
        placeholder.title = "Picture (format not displayable in the browser; preserved on export)";
        box.replaceChildren(placeholder);
      }
    };
    renderMedia();
    const unwatch = media.watchMedia?.(ref.rId, renderMedia);
    // A picture without wrapping is moved anywhere on its page, but pagination
    // measures the node's own element to find the text around it. So that stays
    // empty, in its line, and a box inside it is positioned.
    if (anchorPlacement(x)?.wrap === "none") {
      box = document.createElement("span");
      box.append(...span.childNodes);
      span.appendChild(box);
    }
    let frame = media.anchorFrame(decorations);
    applyAnchor(box, x, frame);
    // With a box inside, the outline belongs on the box. These replace
    // ProseMirror's own, so they also make the node's element draggable as it
    // does. The box lies away from that element, so ProseMirror does not see a
    // press on it as one on the selected node, and would prevent the drag: the
    // press is left to the browser.
    const boxSelection: Pick<NodeView, "selectNode" | "deselectNode" | "stopEvent"> = box === span ? {} : {
      selectNode: () => {
        box.classList.add("ProseMirror-selectednode");
        span.draggable = true;
      },
      deselectNode: () => {
        box.classList.remove("ProseMirror-selectednode");
        span.removeAttribute("draggable");
      },
      stopEvent: (e) => e.type === "mousedown" && span.draggable && (e as MouseEvent).button === 0,
    };
    return {
      dom: span,
      ignoreMutation: () => true,
      destroy: () => unwatch?.(),
      ...boxSelection,
      update(next: PMNode, decos: readonly Decoration[]) {
        if (!next.sameMarkup(node)) return false;
        const now = media.anchorFrame(decos);
        if (now.contentWidthPt !== frame.contentWidthPt || now.marginLeftPt !== frame.marginLeftPt || now.pageWidthPt !== frame.pageWidthPt) {
          frame = now;
          // Drop every old style (a float can change sides); the next layout pass places `top` again.
          box.removeAttribute("style");
          applyAnchor(box, x, frame);
        }
        return true;
      },
    };
  };
}
