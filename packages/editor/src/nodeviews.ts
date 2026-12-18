/** Node views for content that needs the package to render (pictures). */
import { DOMSerializer, type Node as PMNode } from "prosemirror-model";
import type { NodeView } from "prosemirror-view";
import { findImageRef } from "@essman/model";
import type { XElement } from "@essman/ooxml";

export interface MediaSource {
  /** An object URL for an image relationship of the main part, if displayable. */
  mediaUrl(rId: string): string | undefined;
}

const BROWSER_IMAGE = /^image\/(png|jpeg|gif|bmp|svg\+xml|webp)$/;
export { BROWSER_IMAGE };

export function opaqueInlineView(media: MediaSource) {
  return (node: PMNode): NodeView => {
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
    return { dom: span, ignoreMutation: () => true };
  };
}
