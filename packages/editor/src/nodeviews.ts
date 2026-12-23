/** Node views for content that needs the package to render (pictures). */
import { DOMSerializer, type Node as PMNode } from "prosemirror-model";
import type { Decoration, NodeView } from "prosemirror-view";
import { findImageRef, anchorPlacement, anchorCss, anchorPageTopPt, type AnchorFrame, type AnchorPage } from "@essman/model";
import type { XElement } from "@essman/ooxml";

export interface MediaSource {
  /** An object URL for an image relationship of the main part, if displayable. */
  mediaUrl(rId: string): string | undefined;
  /** The text column and page, for positioning the floating picture with these decorations. */
  anchorFrame(decorations: readonly Decoration[]): AnchorFrame;
}

/** Positions a picture box per its wp:anchor, if it has one (see @essman/model anchor). */
export function applyAnchor(box: HTMLElement, x: XElement, frame: AnchorFrame): void {
  const placement = anchorPlacement(x);
  if (!placement) return;
  const { className, css } = anchorCss(placement, frame);
  box.classList.add("essman-anchor", className);
  for (const [k, v] of Object.entries(css)) box.style.setProperty(k, v);
  if (className === "essman-anchor-abs" && placement.v.relativeFrom !== "paragraph" && placement.v.relativeFrom !== "line") {
    box.dataset.anchorPage = JSON.stringify(placement);
  }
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
    const url = media.mediaUrl(ref.rId);
    if (url) {
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.draggable = false;
      if (ref.widthPt) img.style.width = `${ref.widthPt}pt`;
      if (ref.heightPt) img.style.height = `${ref.heightPt}pt`;
      span.appendChild(img);
    } else {
      // EMF/WMF/TIFF and missing images: a sized placeholder.
      const box = document.createElement("span");
      box.style.cssText = `display:inline-block;vertical-align:baseline;background:#f1f3f4;border:1px dashed #9aa3ad;width:${ref.widthPt ?? 72}pt;height:${ref.heightPt ?? 72}pt`;
      box.title = "Picture (format not displayable in the browser; preserved on export)";
      span.appendChild(box);
    }
    // A picture without wrapping is moved anywhere on its page, but pagination
    // measures the node's own element to find the text around it. So that stays
    // empty, in its line, and a box inside it is positioned.
    let box = span;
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
